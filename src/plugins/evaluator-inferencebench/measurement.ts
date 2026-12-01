import type { SdkEvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';
import { measurementDirectory } from 'arsi-evaluator';
import { lstat, readFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import type {
  RuntimeContext,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import {
  measurementEvidenceSchema,
  environmentSummarySchema,
  measurementItemsSchema,
  typedArtifact,
} from '../../contracts/models/measurement.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import {
  nullableObject,
  plain,
  redact,
} from '../shared/evaluator-adapter/data.js';
import {
  nativeStatus,
  typed,
  readMetrics,
  snapshotOf,
  validateSnapshot,
  archiveItemDetails,
  archiveItemExecution,
  archiveProvenance,
  type ProfilingArchiveStats,
} from '../shared/evaluator-adapter/measurement.js';
import {
  agentxWorkloadSchema,
  conditionsSchema,
} from '../shared/evaluator-adapter/schemas/index.js';
import { conditions, environmentSummary } from './conditions.js';
import { agentxMetrics, performancePoint } from './metrics.js';
import { inferenceProfileSchema } from './measurement-schema.js';
import { profilingEvidenceSchema } from './measurement-schema.js';

function observationForStep(
  record: JsonObject | null,
  name: 'performance' | 'profiling',
): JsonObject | null {
  if (!Array.isArray(record?.steps)) return null;
  const step = record.steps
    .map((value) => object(value))
    .find((value) => value.name === name);
  const solve = nullableObject(step?.solve);
  return solve ? nullableObject(solve.observations) : null;
}

function inside(root: string, path: string): string {
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (rel.startsWith(`..${sep}`) || rel === '..') return '';
  return target;
}

function objectOrEmpty(value: JsonValue | undefined): {
  value: JsonObject;
  valid: boolean;
} {
  if (value === undefined) return { value: {}, valid: true };
  try {
    return { value: plain(object(value)), valid: true };
  } catch {
    return { value: {}, valid: false };
  }
}

async function readJsonEvidence(path: string): Promise<JsonObject | null> {
  try {
    if ((await lstat(path)).isSymbolicLink()) return null;
    return object(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return null;
  }
}

async function profilingSummaryFor(
  result: JsonObject,
  run: JsonObject,
  record: JsonObject | null,
  taskId: string,
): Promise<JsonObject | null> {
  const observations = observationForStep(record, 'profiling');
  if (
    !observations ||
    typeof result.runDirectory !== 'string' ||
    typeof observations.artifactDirectory !== 'string'
  )
    return null;
  const concurrency = plain(object(run.resultLayout).points)[taskId];
  if (typeof concurrency !== 'number') return null;
  const pointRoot = inside(
    result.runDirectory,
    measurementDirectory(concurrency),
  );
  if (!pointRoot) return null;
  const archive = inside(pointRoot, observations.artifactDirectory);
  if (!archive) return null;
  for (const name of [
    'agentx-summary.json',
    'profiling-summary.json',
    'result.json',
  ]) {
    const value = await readJsonEvidence(join(archive, name));
    if (
      value &&
      [
        'deviceProfile',
        'profilingSummary',
        'status',
        'availability',
        'backend',
        'aggregate',
        'workload',
        'resolvedDevices',
        'devices',
        'msprofAttempt',
      ].some((field) => Object.hasOwn(value, field))
    )
      return value;
  }
  return null;
}

function configuredDevices(native: SdkEvaluatorConfig | null): JsonValue {
  if (!native) return [];
  const target = plain(object(native.target));
  const service =
    target.service === undefined ? {} : plain(object(target.service));
  if (service.devices !== undefined)
    return structuredClone(service.devices) as JsonValue;
  const telemetry =
    service.telemetry === undefined ? {} : plain(object(service.telemetry));
  const ascend =
    telemetry.ascend === undefined ? {} : plain(object(telemetry.ascend));
  return ascend.devices === undefined
    ? []
    : (structuredClone(ascend.devices) as JsonValue);
}

async function profilingExtensions(
  native: SdkEvaluatorConfig | null,
  result: JsonObject,
  run: JsonObject,
  taskIds: string[],
  records: JsonObject[],
  entriesByTask: Map<string, JsonValue[]>,
  profilingByTask: Map<string, ProfilingArchiveStats>,
  snapshot: JsonObject | null,
  context: RuntimeContext,
): Promise<JsonObject[]> {
  if (!native) return [];
  const benchmark =
    typeof native.benchmark === 'string'
      ? { name: native.benchmark }
      : plain(object(native.benchmark));
  const profiling = plain(benchmark.profiling);
  const configured =
    Object.keys(profiling).length > 0 ||
    benchmark.collect === 'all' ||
    benchmark.collect === 'profiling';
  if (!configured) return [];
  const extensions: JsonObject[] = [];
  for (const taskId of taskIds) {
    const record = records.find((value) => plain(value.key).taskId === taskId);
    const observations = observationForStep(record ?? null, 'profiling');
    if (!observations && !configured) continue;
    const summary = await profilingSummaryFor(
      result,
      run,
      record ?? null,
      taskId,
    );
    const profileValue = summary
      ? (summary.deviceProfile ?? summary.profilingSummary ?? summary)
      : undefined;
    const profileShape = objectOrEmpty(profileValue);
    const profile = profileShape.value;
    const entries = entriesByTask.get(taskId) ?? [];
    const archiveStats = profilingByTask.get(taskId);
    const evidence = entries
      .map((value) => object(value))
      .find((value) => String(value.id).endsWith('/profiling'));
    const workloadShape = objectOrEmpty(summary?.workload);
    const aggregateShape = objectOrEmpty(
      profile.aggregate ?? summary?.aggregate,
    );
    const normalized =
      profileShape.valid && workloadShape.valid && aggregateShape.valid;
    const availability = !normalized
      ? {
          status: 'partial',
          reason:
            'Profiling evidence was preserved, but its window or aggregate was not an object',
        }
      : (profile.availability ??
        summary?.availability ??
        (summary
          ? { status: summary.status ?? 'available' }
          : {
              status: 'missing',
              reason: 'Evaluator did not emit a profiling summary',
            }));
    extensions.push(
      await typed(
        context,
        'measurement.profiling/v1',
        profilingEvidenceSchema,
        {
          pointId: taskId,
          backend:
            summary && typeof profile.backend === 'string'
              ? profile.backend
              : null,
          preset:
            typeof profile.preset === 'string'
              ? profile.preset
              : typeof profiling.preset === 'string'
                ? profiling.preset
                : null,
          window: workloadShape.value,
          requestedDevices: configuredDevices(native),
          resolvedDevices:
            profile.resolvedDevices ??
            profile.devices ??
            summary?.resolvedDevices ??
            [],
          aggregate: aggregateShape.value,
          availability: plain(availability),
          msprofAttempt:
            summary?.msprofAttempt ?? profile.msprofAttempt ?? null,
          artifactRef:
            typeof evidence?.artifactRef === 'string'
              ? evidence.artifactRef
              : null,
          snapshotDigest:
            typeof snapshot?.digest === 'string' ? snapshot.digest : null,
          archive: {
            status:
              archiveStats?.status ??
              (evidence?.integrity === 'complete'
                ? 'complete'
                : evidence
                  ? 'partial'
                  : 'missing'),
            files: archiveStats?.fileCount ?? 0,
            bytes: archiveStats?.sizeBytes ?? 0,
            elapsedMs: archiveStats?.elapsedMs ?? 0,
            reason:
              archiveStats?.reason ??
              (evidence?.integrity === 'complete'
                ? null
                : 'Profiling evidence was not archived'),
          },
        },
      ),
    );
  }
  return extensions;
}

export async function normalizeEvaluation(
  native: SdkEvaluatorConfig | null,
  input: JsonObject,
  execution: JsonObject,
  resultValue: unknown,
  context: RuntimeContext,
  failure: JsonObject | null = null,
): Promise<{ measurementRef: string; status: string }> {
  const aisbench = object(native?.benchmark ?? {}).name === 'aisbench';
  const result = object(redact(resultValue ?? {}));
  const snapshot = await snapshotOf(result);
  const run = snapshot ? plain(snapshot.run) : {};
  const metricsEnvelope = await readMetrics(result, snapshot);
  // Preserve SDK envelope validation even though no run-level quality metrics are emitted.
  if (metricsEnvelope)
    nullableObject(plain(metricsEnvelope.metrics)['success-rate']);
  if (snapshot) validateSnapshot(snapshot);
  const nativeResultRef = await context.artifacts.putJson({
    result,
    snapshot,
    metrics: metricsEnvelope,
  });
  const snapshotRef = snapshot
    ? await context.artifacts.putJson(snapshot)
    : null;
  const condition = conditions(native, snapshot, execution);
  const conditionsKey =
    condition.known === true ? digest(condition.fixed) : null;
  const records = Array.isArray(snapshot?.records)
    ? snapshot.records.map((v) => object(v))
    : [];
  const taskIds = Array.isArray(run.taskIds) ? strings(run.taskIds) : [];
  const actualTaskIds = Array.isArray(run.taskIds) ? strings(run.taskIds) : [];
  const attempts = Array.isArray(snapshot?.attemptHistory)
    ? snapshot.attemptHistory
    : [];
  const items: JsonValue[] = [];
  const allEvidence: JsonValue[] = [];
  const entriesByTask = new Map<string, JsonValue[]>();
  const profilingByTask = new Map<string, ProfilingArchiveStats>();
  let completedPoints = 0;
  let comparisonKey: string | null = null;
  let metrics: JsonObject = {};
  for (const id of taskIds) {
    const record = records.find((v) => plain(v.key).taskId === id) ?? null;
    const key = record ? plain(record.key) : {};
    const attemptId = typeof key.attemptId === 'string' ? key.attemptId : null;
    const solve = record ? nullableObject(record.solve) : null;
    const performance = Array.isArray(record?.steps)
      ? nullableObject(
          record.steps
            .map((step) => object(step))
            .find((step) => step.name === 'performance')?.solve,
        )
      : solve;
    const observations = nullableObject(performance?.observations);
    const pointSummary =
      aisbench ||
      (observations?.kind === 'agentx' &&
        observations.artifactDirectory !== 'profiling')
        ? observations
        : null;
    const profilingOnly =
      observationForStep(record, 'profiling') !== null && !pointSummary;
    const details = await archiveItemDetails(
      context,
      id,
      record,
      attempts,
      aisbench ? null : pointSummary,
    );
    const { entries, pointManifestVerified, profilingArchive } =
      await archiveItemExecution(
        context,
        result,
        id,
        attemptId,
        solve,
        record ? nullableObject(record.task) : null,
      );
    entries.push({
      id: `${id}/native-result`,
      kind: 'native-result',
      artifactRef: details.artifactRef,
      mediaType: 'application/json',
      sizeBytes: null,
      itemId: id,
      attemptId,
      access: 'private',
      integrity: record ? 'complete' : 'missing',
    });
    entriesByTask.set(id, entries);
    if (profilingArchive) profilingByTask.set(id, profilingArchive);
    const evidence = { schemaVersion: 'rsi.measurement-evidence/v1', entries };
    validate(measurementEvidenceSchema, evidence, 'item evidence');
    const evidenceIndexRef = await context.artifacts.putJson(evidence);
    allEvidence.push(...entries);
    let pointMetrics: JsonObject = {};
    const missingManifest = run.resultLayout && !pointManifestVerified;
    if (missingManifest) comparisonKey = null;
    let pointKey =
      aisbench || missingManifest || profilingOnly ? null : conditionsKey;
    const pointStatus = nativeStatus(record?.executionStatus, context.signal);
    let pointCoverage = record
      ? aisbench
        ? pointManifestVerified
          ? 'complete'
          : 'partial'
        : missingManifest || profilingOnly
          ? 'partial'
          : 'complete'
      : 'none';
    let parameters: JsonObject | null = null;
    if (
      aisbench &&
      pointManifestVerified &&
      pointStatus === 'succeeded' &&
      record?.evaluationKind === 'performance' &&
      nullableObject(record.verdict)?.passed === null &&
      nullableObject(record.collection)?.artifacts === 'complete'
    ) {
      const point = await performancePoint(
        context.artifacts,
        metricsEnvelope,
        id,
      );
      if (point) {
        pointMetrics = point.metrics;
        parameters = await typed(
          context,
          'measurement.aisbench-workload/v1',
          { type: 'object' },
          point.workload,
        );
        pointCoverage = 'complete';
        pointKey = conditionsKey
          ? digest({ conditionsKey, workload: point.workload })
          : null;
        // AISBench's one point is the run result. Never average multiple points.
        if (taskIds.length === 1) {
          comparisonKey = pointKey;
          metrics = pointMetrics;
        }
      }
    } else if (!aisbench && pointSummary && !missingManifest) {
      const source = nullableObject(run.source);
      const workload = object(pointSummary.workload, 'AgentX workload');
      if (source && workload.revision !== source.revision)
        throw new Error('AgentX summary source revision mismatch');
      if (source && Array.isArray(source.files)) {
        const trace = source.files
          .map((v) => object(v))
          .find((v) => v.path === 'traces.jsonl');
        if (trace && workload.sha256 !== trace.sha256)
          throw new Error('AgentX summary trace digest mismatch');
      }
      const pointRef = await context.artifacts.putJson(pointSummary);
      pointMetrics = await agentxMetrics(
        context.artifacts,
        pointSummary,
        pointRef,
      );
      parameters = typedArtifact(
        'measurement.agentx-workload/v1',
        agentxWorkloadSchema,
        await context.artifacts.putJson(pointSummary.workload ?? {}),
      );
      pointKey = conditionsKey
        ? digest({
            comparisonKey: conditionsKey,
            workload: pointSummary.workload,
            lexicon: pointSummary.lexicon,
          })
        : null;
    }
    if (pointCoverage === 'complete') completedPoints++;
    items.push({
      id,
      subject: {
        kind: 'workload-point',
        id,
        parameters,
      },
      status: pointStatus,
      coverage: pointCoverage,
      comparisonKey: pointKey,
      metrics: pointMetrics,
      evaluation: null,
      evidenceIndexRef,
      details,
    });
  }
  if (aisbench) {
    comparisonKey = taskIds.length === 1 ? comparisonKey : null;
  } else if (items.length === 1) {
    const only = object(items[0]!);
    metrics = plain(only.metrics);
    comparisonKey =
      only.coverage === 'complete' && typeof only.comparisonKey === 'string'
        ? only.comparisonKey
        : null;
  } else {
    comparisonKey = null;
  }
  const itemList = { schemaVersion: 'rsi.measurement-items/v1', items };
  validate(measurementItemsSchema, itemList, 'measurement items');
  const itemsRef = await context.artifacts.putJson(itemList);
  allEvidence.push({
    id: 'native-result',
    kind: 'native-result',
    artifactRef: nativeResultRef,
    mediaType: 'application/json',
    sizeBytes: null,
    itemId: null,
    attemptId: null,
    access: 'private',
    integrity: snapshot ? 'complete' : 'missing',
  });
  const evidenceList = {
    schemaVersion: 'rsi.measurement-evidence/v1',
    entries: allEvidence,
  };
  validate(measurementEvidenceSchema, evidenceList, 'measurement evidence');
  const evidenceIndexRef = await context.artifacts.putJson(evidenceList);
  const nativeRun = snapshot
    ? {
        runId: run.runId ?? null,
        status: run.status ?? 'error',
        evaluationKind: run.evaluationKind ?? 'performance',
        taskIds: actualTaskIds,
        startedAt: run.startedAt ?? null,
        finishedAt: run.finishedAt ?? null,
      }
    : null;
  const profile = await typed(
    context,
    native === null
      ? 'measurement.inference/v1'
      : aisbench
        ? 'measurement.aisbench/v1'
        : 'measurement.agentx/v1',
    inferenceProfileSchema,
    {
      run: nativeRun,
      source: run.source ?? null,
      pointIds: taskIds,
      snapshotRef,
      reason: snapshot ? null : 'No collected native snapshot',
    },
  );
  const provenance = await archiveProvenance(
    context,
    native,
    result,
    snapshot,
    nativeResultRef,
    metricsEnvelope,
  );
  const profilingEvidence = await profilingExtensions(
    native,
    result,
    run,
    taskIds,
    records,
    entriesByTask,
    profilingByTask,
    snapshot,
    context,
  );
  let status = nativeStatus(run.status, context.signal);
  if (status !== 'cancelled') {
    if (native === null && failure?.phase === 'startup') status = 'failed';
    else if (failure || (status === 'succeeded' && result.exitCode !== 0))
      status = 'unknown';
  }
  const measurement: JsonObject = {
    schemaVersion: 'rsi.measurement/v1',
    ref: `measurement-${context.callId}`,
    experimentId: context.experimentId,
    callId: context.callId,
    candidateRef: string(input.candidateRef),
    evaluator: { pluginId: 'evaluator.inferencebench' },
    startedAt:
      typeof run.startedAt === 'string'
        ? run.startedAt
        : new Date().toISOString(),
    finishedAt:
      typeof run.finishedAt === 'string'
        ? run.finishedAt
        : native === null && failure
          ? new Date().toISOString()
          : null,
    status,
    coverage:
      taskIds.length && completedPoints === taskIds.length
        ? 'complete'
        : records.length
          ? 'partial'
          : snapshot
            ? 'none'
            : 'unknown',
    comparisonKey,
    conditions: await typed(
      context,
      'measurement.conditions/v1',
      conditionsSchema,
      condition,
    ),
    provenance,
    metrics,
    itemsRef,
    evidenceIndexRef,
    profile,
    diagnosticsRef: failure ? await context.artifacts.putJson(failure) : null,
    extensions: [
      await typed(
        context,
        'measurement.environment-summary/v1',
        environmentSummarySchema,
        object(redact(environmentSummary(condition))),
      ),
      ...profilingEvidence,
    ],
  };
  return {
    measurementRef: await context.recordMeasurement(measurement),
    status,
  };
}
