// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { SdkEvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';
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
} from '../shared/evaluator-adapter/measurement.js';
import {
  agentxWorkloadSchema,
  conditionsSchema,
} from '../shared/evaluator-adapter/schemas/index.js';
import { conditions, environmentSummary } from './conditions.js';
import { agentxMetrics, syntheticPoint } from './metrics.js';
import { inferenceProfileSchema } from './measurement-schema.js';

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
  let completedPoints = 0;
  let comparisonKey = aisbench ? null : conditionsKey;
  let metrics: JsonObject = {};
  for (const id of taskIds) {
    const record = records.find((v) => plain(v.key).taskId === id) ?? null;
    const key = record ? plain(record.key) : {};
    const attemptId = typeof key.attemptId === 'string' ? key.attemptId : null;
    const current = plain(run.protocol).root === 'measurements';
    const solve = record ? nullableObject(record.solve) : null;
    const performance = Array.isArray(record?.steps)
      ? nullableObject(
          record.steps
            .map((step) => object(step))
            .find((step) => step.name === 'performance')?.solve,
        )
      : solve;
    const observations =
      current &&
      (record?.scoreStatus !== 'valid' ||
        record?.executionStatus !== 'completed' ||
        record.cleanupStatus !== 'cleaned')
        ? null
        : nullableObject(performance?.observations);
    const pointSummary =
      aisbench ||
      (observations?.kind === 'agentx' &&
        observations.artifactDirectory !== 'profiling')
        ? observations
        : null;
    const details = await archiveItemDetails(
      context,
      id,
      record,
      attempts,
      aisbench ? null : pointSummary,
    );
    const { entries, pointManifestVerified } = await archiveItemExecution(
      context,
      result,
      id,
      attemptId,
      solve,
      record ? nullableObject(record.task) : null,
      aisbench,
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
    const evidence = { schemaVersion: 'rsi.measurement-evidence/v1', entries };
    validate(measurementEvidenceSchema, evidence, 'item evidence');
    const evidenceIndexRef = await context.artifacts.putJson(evidence);
    allEvidence.push(...entries);
    let pointMetrics: JsonObject = {};
    const missingManifest = run.resultLayout && !pointManifestVerified;
    if (missingManifest) comparisonKey = null;
    let pointKey = aisbench || missingManifest ? null : conditionsKey;
    const pointStatus = nativeStatus(record?.executionStatus, context.signal);
    let pointCoverage = record
      ? aisbench || missingManifest || (run.resultLayout && !pointSummary)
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
      const point = await syntheticPoint(
        context.artifacts,
        pointSummary,
        plain(
          plain(object(native).evaluation).workload ??
            plain(object(native).benchmark).workload,
        ),
        plain(object(run.resultLayout).points)[id],
        current
          ? {
              unitId: id,
              bundleDigest: plain(plain(run.source).metadata).bundleDigest,
            }
          : undefined,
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
    if (
      current &&
      !Object.values(pointMetrics).some(
        (metric) => plain(metric).status === 'available',
      )
    ) {
      pointKey = null;
      comparisonKey = null;
      pointCoverage = record ? 'partial' : 'none';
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
  let status = nativeStatus(run.status, context.signal);
  if (status !== 'cancelled') {
    if (native === null && failure?.phase === 'startup') status = 'failed';
    else if (failure || (status === 'succeeded' && result.exitCode !== 0))
      status = 'unknown';
  }
  if (
    status === 'succeeded' &&
    plain(run.protocol).root === 'measurements' &&
    (!taskIds.length || completedPoints !== taskIds.length)
  ) {
    status = 'failed';
    comparisonKey = null;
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
    ],
  };
  return {
    measurementRef: await context.recordMeasurement(measurement),
    status,
  };
}
