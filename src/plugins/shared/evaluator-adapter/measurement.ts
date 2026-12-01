import { measurementDirectory, readMetricsCategory } from 'arsi-evaluator';
import type { SdkEvaluatorConfig } from './configuration.js';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import type {
  RuntimeContext,
  JsonObject,
  JsonValue,
} from '../../../contracts/index.js';
import { typedArtifact } from '../../../contracts/models/measurement.js';
import { object, string, strings } from '../../../shared/json.js';
import { validate } from '../../../shared/schema.js';
import { clone, plain, redact } from './data.js';
import { itemDetailsSchema, provenanceSchema } from './schemas/index.js';

export type ProfilingArchiveStats = {
  status: 'complete' | 'partial';
  fileCount: number;
  sizeBytes: number;
  elapsedMs: number;
  reason: string | null;
};
export function nativeStatus(
  value: JsonValue | undefined,
  signal: AbortSignal,
): string {
  if (signal.aborted || value === 'cancelled') return 'cancelled';
  if (value === 'completed') return 'succeeded';
  if (
    [
      'error',
      'timeout',
      'unsupported',
      'invalid',
      'failed',
      'agent_timeout',
    ].includes(String(value))
  )
    return 'failed';
  return 'unknown';
}
function inside(root: string, path: string): string {
  const target = resolve(root, path);
  const rel = relative(root, target);
  if (rel.startsWith(`..${sep}`) || rel === '..' || resolve(root) === target)
    throw new Error('Evidence path escapes run directory');
  return target;
}
async function optionalJson(path: string): Promise<JsonObject | null> {
  try {
    if ((await lstat(path)).isSymbolicLink())
      throw new Error('Symbolic JSON evidence rejected');
    return object(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    )
      return null;
    throw error;
  }
}

function nativeNumber(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function totalNumber(totals: JsonObject, field: string): number | null {
  const value = totals[field];
  if (value === undefined) return null;
  return nativeNumber(object(value, `SDK metric ${field}`).total);
}

function pointerPart(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1');
}

function layeredAisbenchMetrics(
  requests: JsonObject,
  snapshot: JsonObject,
): JsonObject {
  const layout = object(
    snapshot.run && object(snapshot.run).resultLayout,
    'SDK result layout',
  );
  const layoutPoints = object(layout.points, 'SDK result layout points');
  if (!Array.isArray(requests.points))
    throw new Error('SDK service/requests metrics points: expected array');
  const points = requests.points.map((raw) => {
    const point = object(raw, 'SDK service/requests point');
    const concurrency = point.concurrency;
    if (typeof concurrency !== 'number')
      throw new Error('SDK service/requests concurrency: expected number');
    const taskIds = Object.entries(layoutPoints).flatMap(([taskId, value]) =>
      value === concurrency ? [taskId] : [],
    );
    if (taskIds.length !== 1)
      throw new Error(
        'SDK service/requests point does not identify exactly one task',
      );
    const performance =
      point.performance === undefined
        ? null
        : object(point.performance, 'SDK service performance');
    const values =
      performance === null
        ? {}
        : object(performance.values, 'SDK service performance values');
    const groups = Array.isArray(values.groups)
      ? values.groups.map((value) => object(value, 'SDK performance group'))
      : [];
    if (groups.length !== 1)
      return {
        taskId: taskIds[0],
        status: 'incomplete',
        workload: {},
        metrics: {},
      };
    const group = groups[0]!;
    const totals = object(group.totals, 'SDK performance totals');
    const fields = [
      ['requestThroughput', 'qps', 'requests/sec'],
      ['inputThroughput', 'input_token_throughput', 'tokens/sec'],
      ['outputThroughput', 'output_throughput', 'tokens/sec'],
      ['totalThroughput', 'E2E_throughput', 'tokens/sec'],
      ['ttftP90', 'TTFT P90', 'ms'],
      ['tpotP90', 'TPOT SLO_P90', 'ms'],
      ['requestLatencyP90', 'E2EL P90', 'ms'],
    ] as const;
    const metrics = Object.fromEntries(
      fields.map(([id, field, unit]) => [
        id,
        {
          value: totalNumber(totals, field),
          unit,
          source: `/performance/values/groups/0/totals/${pointerPart(field)}/total`,
        },
      ]),
    );
    const workload = {
      source: snapshot.run && object(snapshot.run).source,
      dataset: group.dataset ?? null,
      model: group.model ?? null,
      concurrency,
      inputTokens: totalNumber(totals, 'input_len'),
      outputTokens: totalNumber(totals, 'output_len'),
      requests: totalNumber(totals, 'total_req'),
    };
    return {
      taskId: taskIds[0],
      status:
        point.status === 'measured' && group.status === 'measured'
          ? 'completed'
          : 'incomplete',
      workload,
      metrics,
    };
  });
  return {
    snapshotDigest: snapshot.digest,
    metrics: {
      'aisbench-native-performance': { applicable: true, points },
    },
  };
}
export async function typed(
  services: RuntimeContext,
  id: string,
  schema: JsonObject,
  value: JsonObject,
): Promise<JsonObject> {
  validate(schema, value, id);
  return typedArtifact(id, schema, await services.artifacts.putJson(value));
}
export async function readMetrics(
  result: JsonObject,
  snapshot: JsonObject | null,
): Promise<JsonObject | null> {
  if (typeof result.runDirectory !== 'string' || !snapshot) return null;
  const metrics = await optionalJson(join(result.runDirectory, 'metrics.json'));
  if (metrics) {
    if (metrics.snapshotDigest !== snapshot.digest)
      throw new Error('Native metrics snapshotDigest mismatch');
    return metrics;
  }
  const root = join(result.runDirectory, 'metrics');
  const index = await optionalJson(join(root, 'index.json'));
  if (!index) return null;
  const category = await readMetricsCategory(
    result.runDirectory,
    'service/requests',
    String(snapshot.digest),
  );
  if (category.document === null)
    throw new Error('SDK metrics index has no service/requests data');
  return layeredAisbenchMetrics(
    object(category.document, 'SDK service/requests metrics'),
    snapshot,
  );
}
export async function snapshotOf(
  result: JsonObject,
): Promise<JsonObject | null> {
  if (result.snapshot !== undefined) return object(result.snapshot);
  return null;
}
export function validateSnapshot(snapshot: JsonObject): void {
  const run = object(snapshot.run, 'SDK run');
  const runId = string(run.runId, 'SDK runId');
  const ids = strings(run.taskIds, 'SDK taskIds');
  if (new Set(ids).size !== ids.length)
    throw new Error('Duplicate native task IDs');
  if (!Array.isArray(snapshot.records))
    throw new Error('Native snapshot.records must be an array');
  const seen = new Set<string>();
  for (const value of snapshot.records) {
    const record = object(value, 'SDK record');
    const key = object(record.key, 'SDK attempt key');
    const id = string(key.taskId);
    string(key.attemptId);
    if (key.runId !== runId || !ids.includes(id) || seen.has(id))
      throw new Error('Native record identity or selected task set mismatch');
    seen.add(id);
  }
  const pending = strings(
    snapshot.pendingTaskIds ?? [],
    'SDK pending task IDs',
  );
  if (
    new Set(pending).size !== pending.length ||
    pending.some((id) => !ids.includes(id))
  )
    throw new Error('Invalid native pending task IDs');
}
async function archiveAttemptFiles(
  services: RuntimeContext,
  result: JsonObject,
  itemId: string,
  attemptId: string,
  entries: JsonValue[],
): Promise<{
  verified: boolean;
  profilingArchive: ProfilingArchiveStats | null;
}> {
  if (typeof result.runDirectory !== 'string')
    return { verified: false, profilingArchive: null };
  const run = plain(plain(result.snapshot).run);
  if (run.resultLayout) {
    const concurrency = object(object(run.resultLayout).points)[itemId];
    if (concurrency !== null && typeof concurrency !== 'number')
      throw new Error('Missing SDK measurement point');
    const directory = join(
      result.runDirectory,
      measurementDirectory(concurrency),
    );
    try {
      if ((await lstat(directory)).isSymbolicLink())
        throw new Error('Symbolic measurement directory rejected');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return { verified: false, profilingArchive: null };
      throw error;
    }
    const saved = await optionalJson(join(directory, 'measurement.json'));
    if (!saved) return { verified: false, profilingArchive: null };
    const key = plain(saved.key);
    if (
      key.taskId !== itemId ||
      key.attemptId !== attemptId ||
      key.runId !== run.runId
    )
      throw new Error('SDK measurement identity mismatch');
    const profilingArchive = await captureAttemptDirectories(
      services,
      directory,
      itemId,
      attemptId,
      entries,
      true,
    );
    return { verified: true, profilingArchive };
  }
  const tasks = join(result.runDirectory, 'tasks');
  let taskDirs: string[];
  try {
    taskDirs = await readdir(tasks);
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    )
      return { verified: false, profilingArchive: null };
    throw error;
  }
  for (const task of taskDirs) {
    const taskDirectory = inside(tasks, task);
    if ((await lstat(taskDirectory)).isSymbolicLink())
      throw new Error('Symbolic task evidence rejected');
    const attempts = inside(tasks, `${task}/attempts`);
    let attemptDirs: string[];
    try {
      if ((await lstat(attempts)).isSymbolicLink())
        throw new Error('Symbolic attempt evidence rejected');
      attemptDirs = await readdir(attempts);
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      )
        continue;
      throw error;
    }
    for (const attempt of attemptDirs) {
      if (attempt !== attemptId) continue;
      const directory = inside(attempts, attempt);
      if ((await lstat(directory)).isSymbolicLink())
        throw new Error('Symbolic attempt evidence rejected');
      const record = await optionalJson(join(directory, 'result.json'));
      if (!record || plain(record.key).taskId !== itemId) continue;
      await captureAttemptDirectories(
        services,
        directory,
        itemId,
        attemptId,
        entries,
        false,
      );
    }
  }
  return { verified: false, profilingArchive: null };
}
async function captureAttemptDirectories(
  services: RuntimeContext,
  directory: string,
  itemId: string,
  attemptId: string,
  entries: JsonValue[],
  point: boolean,
): Promise<ProfilingArchiveStats | null> {
  let profilingArchive: ProfilingArchiveStats | null = null;
  for (const [sub, kind, access] of [
    ['agent', 'trajectory', 'execution'],
    ['artifacts', 'delivery', 'delivery'],
    ['verifier', 'verifier', 'private'],
    ...(point
      ? ([
          ['performance', 'native-result', 'private'],
          ['profiling', 'native-result', 'private'],
        ] as const)
      : []),
  ] as const) {
    const target = inside(directory, sub);
    try {
      const stat = await lstat(target);
      if (stat.isSymbolicLink())
        throw new Error('Symbolic evidence directory rejected');
      if (!stat.isDirectory()) continue;
      if (sub === 'profiling') {
        const started = Date.now();
        try {
          const scan = await scanDirectory(target);
          profilingArchive = {
            status: scan.status,
            fileCount: scan.fileCount,
            sizeBytes: scan.sizeBytes,
            elapsedMs: scan.elapsedMs,
            reason: scan.reason,
          };
          if (scan.status === 'partial') {
            const artifactRef = await services.artifacts.putJson({
              schemaVersion: 'rsi.profiling-archive-manifest/v1',
              files: scan.files,
              fileCount: scan.fileCount,
              sizeBytes: scan.sizeBytes,
              elapsedMs: scan.elapsedMs,
              reason: scan.reason,
            });
            entries.push({
              id: `${itemId}/${attemptId}/${sub}`,
              kind,
              artifactRef,
              mediaType: 'application/json',
              sizeBytes: scan.sizeBytes,
              itemId,
              attemptId,
              access,
              integrity: 'partial',
            });
            continue;
          }
          const artifactRef = await services.artifacts.capture(target);
          entries.push({
            id: `${itemId}/${attemptId}/${sub}`,
            kind,
            artifactRef,
            mediaType: 'application/vnd.rsi.file-tree+json',
            sizeBytes: scan.sizeBytes,
            itemId,
            attemptId,
            access,
            integrity: 'complete',
          });
        } catch (error) {
          const reason = `Profiling evidence capture failed: ${
            error instanceof Error ? error.message : String(error)
          }`;
          profilingArchive = {
            status: 'partial',
            fileCount: 0,
            sizeBytes: 0,
            elapsedMs: Date.now() - started,
            reason,
          };
          try {
            const artifactRef = await services.artifacts.putJson({
              schemaVersion: 'rsi.profiling-archive-manifest/v1',
              fileCount: 0,
              sizeBytes: 0,
              elapsedMs: profilingArchive.elapsedMs,
              reason,
            });
            entries.push({
              id: `${itemId}/${attemptId}/${sub}`,
              kind,
              artifactRef,
              mediaType: 'application/json',
              sizeBytes: 0,
              itemId,
              attemptId,
              access,
              integrity: 'partial',
            });
          } catch {
            // Profiling evidence is advisory; failure must not reject performance.
          }
        }
        continue;
      }
      const artifactRef = await services.artifacts.capture(target);
      entries.push({
        id: `${itemId}/${attemptId}/${sub}`,
        kind,
        artifactRef,
        mediaType: 'application/vnd.rsi.file-tree+json',
        sizeBytes: null,
        itemId,
        attemptId,
        access,
        integrity: 'complete',
      });
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'ENOENT'
      )
        continue;
      throw error;
    }
  }
  return profilingArchive;
}

const PROFILING_ARCHIVE_LIMITS = {
  maxFiles: 4096,
  maxBytes: 256 * 1024 * 1024,
  maxElapsedMs: 30 * 60 * 1000,
  sampleFiles: 128,
} as const;

async function scanDirectory(root: string): Promise<{
  status: 'complete' | 'partial';
  files: string[];
  fileCount: number;
  sizeBytes: number;
  elapsedMs: number;
  reason: string | null;
}> {
  const started = Date.now();
  let fileCount = 0;
  let sizeBytes = 0;
  const files: string[] = [];
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop()!;
    for (const name of await readdir(directory)) {
      const path = join(directory, name);
      const stat = await lstat(path);
      if (stat.isSymbolicLink())
        throw new Error('Symbolic profiling evidence rejected');
      if (stat.isDirectory()) {
        pending.push(path);
        continue;
      }
      if (!stat.isFile()) continue;
      fileCount++;
      sizeBytes += stat.size;
      const relativePath = relative(root, path).replaceAll(sep, '/');
      if (files.length < PROFILING_ARCHIVE_LIMITS.sampleFiles)
        files.push(relativePath);
      const elapsedMs = Date.now() - started;
      if (
        fileCount > PROFILING_ARCHIVE_LIMITS.maxFiles ||
        sizeBytes > PROFILING_ARCHIVE_LIMITS.maxBytes ||
        elapsedMs > PROFILING_ARCHIVE_LIMITS.maxElapsedMs
      )
        return {
          status: 'partial',
          files,
          fileCount,
          sizeBytes,
          elapsedMs,
          reason:
            fileCount > PROFILING_ARCHIVE_LIMITS.maxFiles
              ? `profiling archive exceeds ${PROFILING_ARCHIVE_LIMITS.maxFiles} files`
              : sizeBytes > PROFILING_ARCHIVE_LIMITS.maxBytes
                ? `profiling archive exceeds ${PROFILING_ARCHIVE_LIMITS.maxBytes} bytes`
                : `profiling archive scan exceeds ${PROFILING_ARCHIVE_LIMITS.maxElapsedMs} ms`,
        };
    }
  }
  return {
    status: 'complete',
    files,
    fileCount,
    sizeBytes,
    elapsedMs: Date.now() - started,
    reason: null,
  };
}
export function evaluationStatus(
  value: unknown,
  context: RuntimeContext,
  failed = false,
): string {
  const result =
    value && typeof value === 'object' && !Array.isArray(value)
      ? object(clone(value))
      : {};
  const snapshot =
    result.snapshot === undefined ? null : object(result.snapshot);
  const run = snapshot ? plain(snapshot.run) : {};
  if (context.signal.aborted || run.status === 'cancelled') return 'cancelled';
  if (result.kind === 'ray-jobs' && !snapshot) return 'unknown';
  return failed ? 'failed' : nativeStatus(run.status, context.signal);
}

export async function archiveItemDetails(
  context: RuntimeContext,
  id: string,
  record: JsonObject | null,
  attempts: JsonValue[],
  summary: JsonObject | null,
): Promise<JsonObject> {
  const key = record ? plain(record.key) : {};
  return typed(context, 'measurement.item-details/v1', itemDetailsSchema, {
    selected: record
      ? {
          key,
          status: record.executionStatus ?? 'unknown',
          executionStatus: record.executionStatus ?? null,
          scoreStatus: record.scoreStatus ?? null,
          cleanupStatus: record.cleanupStatus ?? null,
          recordRef: await context.artifacts.putJson(record),
          solveRef: record.solve
            ? await context.artifacts.putJson(record.solve)
            : null,
          verdictRef: record.verdict
            ? await context.artifacts.putJson(record.verdict)
            : null,
        }
      : null,
    attempts: await Promise.all(
      attempts
        .filter((v) => plain(object(v).key).taskId === id)
        .map(async (value) => {
          const a = object(value);
          return {
            key: a.key ?? {},
            ordinal: a.ordinal ?? 0,
            recordRef: a.record
              ? await context.artifacts.putJson(a.record)
              : null,
          };
        }),
    ),
    summary,
  });
}

export async function archiveItemExecution(
  context: RuntimeContext,
  result: JsonObject,
  id: string,
  attemptId: string | null,
  solve: JsonObject | null,
  task: JsonObject | null,
): Promise<{
  entries: JsonValue[];
  pointManifestVerified: boolean;
  profilingArchive: ProfilingArchiveStats | null;
}> {
  const entries: JsonValue[] = [];
  let profilingArchive: ProfilingArchiveStats | null = null;
  if (task) {
    const prompt = string(task.prompt, 'SDK task.prompt');
    if (!prompt.trim())
      throw new Error('SDK task.prompt: expected non-blank string');
    const artifactRef = await context.artifacts.putJson({
      event: 'task-input',
      text: prompt,
    });
    entries.push({
      id: `${id}/task-input`,
      kind: 'trajectory',
      artifactRef,
      mediaType: 'application/json',
      sizeBytes: Buffer.byteLength(prompt),
      itemId: id,
      attemptId,
      access: 'execution',
      integrity: 'complete',
    });
  }
  if (solve && typeof solve.finalText === 'string') {
    const ref = await context.artifacts.putJson({ text: solve.finalText });
    entries.push({
      id: `${id}/final-text`,
      kind: 'final-text',
      artifactRef: ref,
      mediaType: 'application/json',
      sizeBytes: Buffer.byteLength(solve.finalText),
      itemId: id,
      attemptId,
      access: 'delivery',
      integrity: 'complete',
    });
  }
  const archived =
    attemptId === null
      ? { verified: false, profilingArchive: null }
      : await archiveAttemptFiles(context, result, id, attemptId, entries);
  const pointManifestVerified = archived.verified;
  profilingArchive = archived.profilingArchive;
  return { entries, pointManifestVerified, profilingArchive };
}

export async function archiveProvenance(
  context: RuntimeContext,
  native: SdkEvaluatorConfig | null,
  result: JsonObject,
  snapshot: JsonObject | null,
  nativeResultRef: string,
  metricsEnvelope: JsonObject | null,
): Promise<JsonObject> {
  const run = snapshot ? plain(snapshot.run) : {};
  return typed(context, 'measurement.provenance/v1', provenanceSchema, {
    nativeResult: {
      kind: typeof result.kind === 'string' ? result.kind : null,
      exitCode: typeof result.exitCode === 'number' ? result.exitCode : null,
      runId: typeof result.runId === 'string' ? result.runId : null,
      jobId: typeof result.jobId === 'string' ? result.jobId : null,
      resultRef: nativeResultRef,
    },
    snapshotDigest:
      typeof snapshot?.digest === 'string' ? snapshot.digest : null,
    runIdentity: run.identity ?? null,
    solverProvenance: run.solverProvenance ?? null,
    source: run.source ?? null,
    configuration: native === null ? null : object(redact(native)),
    collectedAt: new Date().toISOString(),
    metricsRevision:
      typeof metricsEnvelope?.revision === 'number'
        ? metricsEnvelope.revision
        : null,
    usageKnown: false,
  });
}
