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

import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  JsonObject,
  JsonValue,
  Operation,
  RuntimeContext,
} from '../../contracts/index.js';
import {
  kernelBundleDigest,
  parseKernelExecution,
} from '../shared/kernel-execution.js';
import type {
  OperatorbenchInput,
  OperatorbenchOutput,
} from '../../contracts/plugin-types/operatorbench.js';
import { digest, object, string } from '../../shared/json.js';
import { compareFilePaths } from '../../shared/paths.js';
import { sourceIdentity } from '../shared/evaluator-adapter/identity.js';
import { archiveItemExecution } from '../shared/evaluator-adapter/measurement.js';
import { prepareOperatorCase } from './kernel-input.js';
import {
  loadOperatorTask,
  selectOperatorCases,
} from '../shared/operator-task.js';
import {
  canModifyTargetFile,
  parseTarget,
} from '../shared/file-application/target.js';
import { EvaluatorRunError } from 'arsi-evaluator';
import {
  sdkRunner,
  type EvaluatorRunner,
} from '../shared/evaluator-adapter/sdk.js';
import {
  parseEvaluatorConfig,
  type SdkEvaluatorConfig,
} from '../shared/evaluator-adapter/configuration.js';
import { plain } from '../shared/evaluator-adapter/data.js';
import { adaptSdkResult, type SdkOperatorResult } from './result.js';
import { profileConditions, readProfileAssessment } from './conditions.js';
import type { CaseRun } from './case-summary.js';
import { recordSdkMeasurement } from './measurement.js';
import type { OperatorbenchConfig } from './schema.js';
import { cleanupEvaluatorBinding } from '../shared/evaluator-adapter/cleanup.js';
import { operatorbenchDoctor } from './doctor.js';

export async function createOperatorbench(
  config: OperatorbenchConfig,
  ctx: RuntimeContext,
  runner: EvaluatorRunner = sdkRunner,
): Promise<Operation<OperatorbenchInput, OperatorbenchOutput>> {
  ctx.event?.on('rsi/doctor', operatorbenchDoctor);
  ctx.event?.on('rsi/cleanup', (request) =>
    cleanupEvaluatorBinding(request, 'kernel'),
  );
  const taskDirectory = config.task.directory;
  const { cases, taskDigest } = await loadOperatorTask(
    taskDirectory,
    config.task.requireReplay,
  );
  const adapterDigest = await sourceIdentity(import.meta.url, [
    './service',
    './schema',
    './kernel-input',
    './conditions',
    './result',
    './measurement',
    './case-summary',
    './measurement-schema',
    '../shared/operator-task',
    '../shared/evaluator-adapter/configuration',
    '../shared/evaluator-adapter/data',
    '../shared/kernel-execution',
    '../../shared/paths',
  ]);
  const sdkBuildDigest = await sdkBuildIdentity();
  return {
    async execute(input, context): Promise<OperatorbenchOutput> {
      const selection = selectOperatorCases(cases, input.caseIds);
      const grouped =
        selection.length > 1 || selection[0]!.benchmarkUs !== undefined;
      const plans = selection.map((selected, index) => {
        const directory =
          selection.length > 1
            ? join(context.directory, 'case-' + index)
            : context.directory;
        const manifest = join(directory, 'sdk-input', 'manifest.json');
        const evaluationConfig = prepareEvaluationConfig(config, {
          selected,
          operation: input.action,
          directory,
          manifest,
        });
        return { selected, directory, manifest, evaluationConfig };
      });
      if ((await sdkBuildIdentity()) !== sdkBuildDigest)
        throw new Error(
          'Operator SDK build changed after loading; start a new experiment',
        );
      const assessments =
        input.action === 'profile'
          ? await readProfileAssessment(
              input.assessmentMeasurementRef,
              input.candidateRef,
              {
                taskDigest,
                sdkBuildDigest,
                adapterDigest,
                selection,
              },
              context,
            )
          : null;
      context.signal.throwIfAborted();
      const task = await loadOperatorTask(taskDirectory);
      if (task.taskDigest !== taskDigest)
        throw new Error('Operator task changed after loading');
      return context.withInstance(
        input.candidateRef,
        'kernel-source',
        async (raw) => {
          context.signal.throwIfAborted();
          const execution = parseKernelExecution(raw);
          const sourceBundleDigest = kernelBundleDigest(
            execution.sourcePath,
            execution.sourceFiles,
          );
          if (
            assessments &&
            assessments[0]!.sourceBundleDigest !== sourceBundleDigest
          )
            throw new Error(
              'Diagnostic source differs from its precision assessment',
            );
          const target = parseTarget(
            (await context.applicationMetadata()).target,
          );
          const runs: CaseRun[] = [];
          for (const [
            index,
            { selected, directory, manifest, evaluationConfig },
          ] of plans.entries()) {
            context.signal.throwIfAborted();
            const assessment = assessments?.[index];
            const assessedHotspots =
              assessment && execution.format === 'ascendc'
                ? object(assessment.hotspots, 'assessment hotspots')
                : undefined;
            const prepared = await prepareOperatorCase({
              ...(assessedHotspots && { assessedHotspots }),
              task,
              selected,
              execution,
              manifest,
              operation: input.action,
              editablePaths: execution.sourceFiles
                .map((file) => file.path)
                .filter((path) => canModifyTargetFile(target, path)),
            });
            const configPath = join(directory, 'sdk-config.json');
            await writeFile(configPath, JSON.stringify(evaluationConfig), {
              mode: 0o600,
            });
            context.signal.throwIfAborted();
            await context.charge('evaluationRuns', 1);
            let native: JsonObject = { status: 'not-returned' };
            let result: SdkOperatorResult;
            let entries: JsonValue[] = [];
            try {
              try {
                native = object(
                  await runner(
                    {
                      configPath,
                      signal: context.signal,
                      env: process.env,
                    },
                    { context, cleanup: { kind: 'kernel' } },
                  ),
                );
              } catch (error) {
                if (
                  !(error instanceof EvaluatorRunError) ||
                  error.result === null
                )
                  throw error;
                native = {
                  ...object(error.result),
                  exitCode: error.exitCode,
                  sdkFailure: { phase: error.phase, message: error.message },
                };
              }
              if ((await sdkBuildIdentity()) !== sdkBuildDigest)
                throw new Error('Operator SDK build changed during execution');
              const snapshot = object(native.snapshot);
              if (
                Array.isArray(snapshot.records) &&
                snapshot.records.length === 1
              ) {
                const key = object(object(snapshot.records[0]).key);
                if (
                  (key.unitId ?? key.taskId) === selected.id &&
                  key.runId === native.runId
                )
                  ({ entries } = await archiveItemExecution(
                    context,
                    native,
                    selected.id,
                    string(key.attemptId),
                    null,
                    null,
                  ));
              }
              result = adaptSdkResult(native, prepared);
              if (assessment && result.status === 'completed')
                result.conditions = profileConditions(result, assessment);
            } catch (error) {
              result = {
                status: context.signal.aborted ? 'cancelled' : 'unknown',
                cleanup: 'unknown',
                valid: null,
                native,
                assessment: null,
                conditions: null,
                profile: null,
                candidateMs: null,
                referenceMs: null,
                speedup: null,
                runId: typeof native.runId === 'string' ? native.runId : null,
                attemptId: null,
                diagnostics: [
                  {
                    code: 'SDK_ASSESSMENT_UNCONFIRMED',
                    message:
                      error instanceof Error ? error.message : String(error),
                  },
                ],
              };
            }
            runs.push({ selected, result, entries });
            if (result.status !== 'completed' || result.cleanup !== 'confirmed')
              break;
          }
          const last = runs.at(-1)!;
          const measurementRef = await recordSdkMeasurement(
            runs,
            input.candidateRef,
            {
              artifactRef: execution.artifactRef,
              sourceDigest: string(
                execution.sourceFiles.find(
                  (file) => file.path === execution.sourcePath,
                )?.sha256,
              ),
              sourceBundleDigest,
            },
            { mode: 'sdk', taskDigest, adapterDigest, sdkBuildDigest },
            context,
            input.action,
            grouped,
          );
          const { result } = last;
          if (result.status !== 'completed' || result.cleanup !== 'confirmed')
            throw Object.assign(
              new Error(
                input.action === 'full-call'
                  ? `Full-call infrastructure ${result.status}: ${result.diagnostics[0]?.message ?? 'No confirmed SDK verdict'}`
                  : `Operator SDK assessment ${result.status} (${last.selected.id})`,
              ),
              { measurementRef, status: result.status },
            );
          return input.action === 'profile'
            ? {
                action: 'profile',
                measurementRef,
                collectionStatus: runs.every(
                  (run) => run.result.profile?.status === 'completed',
                )
                  ? 'completed'
                  : 'unavailable',
              }
            : input.action === 'full-call'
              ? {
                  action: 'full-call',
                  measurementRef,
                  precisionPassed: runs.every(
                    (run) => run.result.valid === true,
                  ),
                }
              : {
                  action: 'evaluate',
                  measurementRef,
                  format: execution.format,
                };
        },
      );
    },
    async dispose() {},
  };
}

export function prepareEvaluationConfig(
  rawConfig: unknown,
  {
    selected,
    operation,
    directory,
    manifest,
  }: {
    selected: { id: string; seed: number };
    operation: OperatorbenchInput['action'];
    directory: string;
    manifest: string;
  },
): SdkEvaluatorConfig {
  const { task: _task, ...config } = object(rawConfig, 'operatorbench config');
  if (Object.hasOwn(config, 'services'))
    throw new Error('services is owned by RSI for kernel replay');
  const benchmark =
    typeof config.benchmark === 'string'
      ? { name: config.benchmark }
      : object(config.benchmark, 'benchmark');
  const kernel = { ...plain(benchmark.config) };
  const store =
    typeof config.store === 'string'
      ? { name: config.store }
      : plain(config.store);
  const storeConfig = plain(store.config);
  const output = plain(config.output);
  if (benchmark.name !== 'kernel')
    throw new Error('operatorbench requires benchmark.name=kernel');
  if (config.deployment !== undefined)
    throw new Error('operatorbench requires local SDK execution');
  if (store.name !== undefined && store.name !== 'local')
    throw new Error('operatorbench requires a local run store');
  for (const field of ['manifest', 'operation', 'seeds']) {
    if (field in kernel)
      throw new Error(`benchmark.config.${field} is owned by RSI`);
  }
  if (storeConfig.runIndexDirectory !== undefined)
    throw new Error('store.config.runIndexDirectory is owned by RSI');
  if (output.directory !== undefined)
    throw new Error('output.directory is owned by RSI');
  if (operation === 'full-call')
    kernel.profiling = { ...plain(kernel.profiling), enabled: false };
  if (operation === 'profile')
    kernel.profiling = {
      ...plain(kernel.profiling),
      enabled: true,
      cacheEnabled: false,
    };
  const { sampling: _sampling, offset: _offset, ...run } = plain(config.run);
  return parseEvaluatorConfig({
    ...config,
    protocol: 'operator',
    benchmark: {
      ...benchmark,
      config: { ...kernel, manifest, operation, seeds: [selected.seed] },
    },
    store: {
      ...store,
      config: {
        ...storeConfig,
        runIndexDirectory: join(directory, 'sdk-index'),
      },
    },
    run: { ...run, unitIds: [selected.id], maxUnits: null },
    output: { ...output, directory: join(directory, 'sdk-output') },
  });
}

async function sdkBuildIdentity(): Promise<string> {
  const directory = fileURLToPath(
    new URL('.', import.meta.resolve('arsi-evaluator')),
  );
  const files: { path: string; sha256: string }[] = [];
  const walk = async (relative: string): Promise<void> => {
    for (const file of await readdir(join(directory, relative), {
      withFileTypes: true,
    })) {
      const path = relative ? `${relative}/${file.name}` : file.name;
      if (file.isDirectory()) await walk(path);
      else if (file.isFile())
        files.push({
          path,
          sha256: createHash('sha256')
            .update(await readFile(join(directory, path)))
            .digest('hex'),
        });
      else throw new Error('SDK build identity requires ordinary files');
    }
  };
  await walk('');
  return digest(files.sort(compareFilePaths));
}
