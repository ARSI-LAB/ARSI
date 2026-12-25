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

import { projectSnapshot } from './snapshot.js';
import { measurementDirectory } from 'arsi-evaluator';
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
  const root = join(result.runDirectory, 'metrics');
  const index = await optionalJson(join(root, 'index.json'));
  if (index) {
    if (index.snapshotDigest !== snapshot.digest)
      throw new Error('Native index snapshotDigest mismatch');
    const metrics: JsonObject = {};
    for (const value of Object.values(object(index.files))) {
      const item = object(value);
      if (item.status !== 'complete') continue;
      const doc = await optionalJson(inside(root, string(item.path)));
      if (
        !doc ||
        doc.snapshotDigest !== snapshot.digest ||
        doc.revision !== index.revision
      )
        throw new Error('Native metric revision mismatch');
      metrics[string(item.provider)] = doc.data ?? null;
    }
    return { ...index, metrics };
  }
  const metrics = await optionalJson(join(result.runDirectory, 'metrics.json'));
  if (metrics && metrics.snapshotDigest !== snapshot.digest)
    throw new Error('Native metrics snapshotDigest mismatch');
  return metrics;
}
export async function snapshotOf(
  result: JsonObject,
): Promise<JsonObject | null> {
  if (result.snapshot !== undefined)
    return projectSnapshot(object(result.snapshot));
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
  indexPerformance: boolean,
): Promise<boolean> {
  if (typeof result.runDirectory !== 'string') return false;
  const run = plain(plain(result.snapshot).run);
  const root = plain(run.protocol).root;
  if (
    Array.isArray(run.units) &&
    (root === 'measurements' || root === 'kernels' || root === 'tasks')
  ) {
    const unit = run.units.map((v) => object(v)).find((u) => u.id === itemId);
    if (!unit?.directory) return false;
    let directory = result.runDirectory;
    for (const component of [
      root,
      string(unit.directory),
      'attempts',
      attemptId,
    ]) {
      if (
        !/^[\w.-]+$/u.test(component) ||
        component === '.' ||
        component === '..'
      )
        throw new Error('Invalid SDK evidence directory');
      directory = inside(directory, component);
      const info = await lstat(directory).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        },
      );
      if (!info) return false;
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new Error('Symbolic SDK evidence rejected');
    }
    const saved = await optionalJson(join(directory, 'result.json'));
    if (!saved) return false;
    const key = plain(saved.key);
    if (
      key.unitId !== itemId ||
      key.runId !== run.runId ||
      key.attemptId !== attemptId
    )
      throw new Error('SDK attempt identity mismatch');
    await captureAttemptDirectories(
      services,
      directory,
      itemId,
      attemptId,
      entries,
      root === 'measurements',
      indexPerformance,
      root,
    );
    return true;
  }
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
        return false;
      throw error;
    }
    const saved = await optionalJson(join(directory, 'measurement.json'));
    if (!saved) return false;
    const key = plain(saved.key);
    if (
      key.taskId !== itemId ||
      key.attemptId !== attemptId ||
      key.runId !== run.runId
    )
      throw new Error('SDK measurement identity mismatch');
    await captureAttemptDirectories(
      services,
      directory,
      itemId,
      attemptId,
      entries,
      true,
      indexPerformance,
    );
    return true;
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
      return false;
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
      if (
        !record ||
        (plain(record.key).unitId ?? plain(record.key).taskId) !== itemId
      )
        continue;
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
  return false;
}
async function captureAttemptDirectories(
  services: RuntimeContext,
  directory: string,
  itemId: string,
  attemptId: string,
  entries: JsonValue[],
  point: boolean,
  indexPerformance = false,
  root = 'tasks',
): Promise<void> {
  const directories =
    root === 'kernels'
      ? ([
          ['logs', 'native-result', 'private'],
          ['outputs', 'delivery', 'delivery'],
          ['profiling', 'native-result', 'private'],
        ] as const)
      : ([
          ...(root === 'measurements'
            ? ([
                ['driver', 'native-result', 'private'],
                ['validation', 'verifier', 'private'],
              ] as const)
            : []),
          ['agent', 'trajectory', 'execution'],
          ['artifacts', 'delivery', 'delivery'],
          ['verifier', 'verifier', 'private'],
          ...(point
            ? ([
                ['performance', 'native-result', 'private'],
                ['profiling', 'native-result', 'private'],
              ] as const)
            : []),
        ] as const);
  for (const [sub, kind, access] of directories) {
    const target = inside(directory, sub);
    try {
      const stat = await lstat(target);
      if (stat.isSymbolicLink())
        throw new Error('Symbolic evidence directory rejected');
      if (!stat.isDirectory()) continue;
      const indexed =
        indexPerformance &&
        sub === 'performance' &&
        services.artifacts.captureIndexed
          ? await services.artifacts.captureIndexed(target)
          : undefined;
      const artifactRef =
        indexed?.treeRef ?? (await services.artifacts.capture(target));
      if (indexed)
        entries.push({
          id: `${itemId}/${attemptId}/performance-index`,
          kind,
          artifactRef: indexed.indexRef,
          mediaType: 'application/vnd.rsi.file-tree-index+json',
          sizeBytes: null,
          itemId,
          attemptId,
          access,
          integrity: 'complete',
        });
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
  indexPerformance = false,
): Promise<{ entries: JsonValue[]; pointManifestVerified: boolean }> {
  const entries: JsonValue[] = [];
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
  const pointManifestVerified =
    attemptId !== null &&
    (await archiveAttemptFiles(
      context,
      result,
      id,
      attemptId,
      entries,
      indexPerformance,
    ));
  return { entries, pointManifestVerified };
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
    solverProvenance: run.runtimeProvenance ?? run.solverProvenance ?? null,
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
