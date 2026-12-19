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
  RecordedOperatorbenchInput,
  OperatorbenchOutput,
} from '../../contracts/plugin-types/operatorbench.js';
import { digest, object, string } from '../../shared/json.js';
import { compareFilePaths } from '../../shared/paths.js';
import { sourceIdentity } from '../shared/evaluator-adapter/identity.js';
import { archiveItemExecution } from '../shared/evaluator-adapter/measurement.js';
import {
  readAssessment,
  readOperatorCandidate,
  readOperatorSource,
  operatorScalar,
  readOperatorArtifact,
} from '../shared/operator-attempt/service.js';
import { prepareOperatorCase } from './kernel-input.js';
import { loadOperatorTask } from '../shared/operator-task.js';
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
import {
  assertPairedConditions,
  type PairedIdentity,
  profileConditions,
  readProfileAssessment,
  timingRequest,
} from './conditions.js';
import { recordSdkMeasurement } from './measurement.js';
import { checkRecordedTask, type OperatorbenchConfig } from './schema.js';
import { cleanupEvaluatorBinding } from '../shared/evaluator-adapter/cleanup.js';
import { operatorbenchDoctor } from './doctor.js';

export async function createOperatorbench(
  config: OperatorbenchConfig,
  ctx: RuntimeContext,
  runner: EvaluatorRunner = sdkRunner,
): Promise<Operation<RecordedOperatorbenchInput, OperatorbenchOutput>> {
  ctx.event?.on('rsi/doctor', operatorbenchDoctor);
  ctx.event?.on('rsi/cleanup', (request) =>
    cleanupEvaluatorBinding(request, 'kernel'),
  );
  const taskDirectory = config.task.directory;
  const { cases, taskDigest, replay } = await loadOperatorTask(
    taskDirectory,
    config.task.requireReplay,
  );
  checkRecordedTask(config.task, !!replay);
  const adapterDigest = await sourceIdentity(import.meta.url, [
    './service',
    './schema',
    './kernel-input',
    './conditions',
    './result',
    './measurement',
    './measurement-schema',
    '../shared/operator-task',
    ...(config.task.recordedRanking
      ? [
          '../shared/operator-attempt/service',
          '../shared/metric-decision/paired',
        ]
      : []),
    '../shared/evaluator-adapter/configuration',
    '../shared/evaluator-adapter/data',
    '../shared/kernel-execution',
    '../../shared/paths',
  ]);
  const sdkBuildDigest = await sdkBuildIdentity();
  return {
    async execute(input, context): Promise<OperatorbenchOutput> {
      if (input.caseIds.length !== 1)
        throw new Error('M1 SDK supports exactly one case per call');
      const selected = cases.find((c) => c.id === input.caseIds[0]);
      if (!selected) throw new Error('Unknown SDK operator case');
      const manifest = join(context.directory, 'sdk-input', 'manifest.json');
      const evaluationConfig = prepareEvaluationConfig(config, {
        selected,
        operation: input.action,
        directory: context.directory,
        manifest,
      });
      if ((await sdkBuildIdentity()) !== sdkBuildDigest)
        throw new Error(
          'Operator SDK build changed after loading; start a new experiment',
        );
      const identity = {
        taskDigest,
        sdkBuildDigest,
        adapterDigest,
        caseId: selected.id,
        seed: selected.seed,
      };
      const assessment =
        input.action === 'profile'
          ? await readProfileAssessment(
              input.assessmentMeasurementRef,
              input.candidateRef,
              identity,
              context,
            )
          : null;
      context.signal.throwIfAborted();
      const task = await loadOperatorTask(taskDirectory);
      if (task.taskDigest !== taskDigest)
        throw new Error('Operator task changed after loading');
      const timing = config.task.recordedRanking
        ? timingRequest(evaluationConfig.benchmark)
        : undefined;
      const profileLayouts =
        input.action === 'evaluate' && config.task.profileLayouts === true;
      const recorded =
        timing && input.action !== 'profile'
          ? {
              timingRequest: timing,
              profileLayouts,
              ...(input.pairedIncumbentMeasurementRef && {
                incumbent: await loadIncumbent(
                  input.pairedIncumbentMeasurementRef,
                  context,
                  {
                    ...identity,
                    action: input.action,
                    timingRequest: timing,
                    profileLayouts,
                  },
                ),
              }),
            }
          : undefined;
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
            assessment &&
            assessment.sourceBundleDigest !== sourceBundleDigest
          )
            throw new Error(
              'Diagnostic source differs from its precision assessment',
            );
          const target = parseTarget(
            (await context.applicationMetadata()).target,
          );
          const assessedHotspots =
            assessment && execution.format === 'ascendc'
              ? object(assessment.hotspots, 'assessment hotspots')
              : undefined;
          const prepared = await prepareOperatorCase({
            ...(assessedHotspots && { assessedHotspots }),
            ...(recorded && { recorded }),
            task,
            selected,
            execution,
            manifest,
            operation: input.action,
            editablePaths: execution.sourceFiles
              .map((file) => file.path)
              .filter((path) => canModifyTargetFile(target, path)),
          });
          const configPath = join(context.directory, 'sdk-config.json');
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
              if (key.taskId === selected.id && key.runId === native.runId)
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
            if (recorded && result.conditions)
              result.conditions.timingRequest = recorded.timingRequest;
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
          const conditions = {
            mode: 'sdk',
            taskDigest,
            adapterDigest,
            sdkBuildDigest,
            evaluation: result.conditions,
          };
          const measurementRef = await recordSdkMeasurement(
            result,
            input.candidateRef,
            selected.id,
            {
              artifactRef: execution.artifactRef,
              sourceDigest: prepared.candidateSha256,
              sourceBundleDigest,
            },
            conditions,
            entries,
            context,
            input.action,
          );
          if (result.status !== 'completed' || result.cleanup !== 'confirmed')
            throw Object.assign(
              new Error(
                input.action === 'full-call'
                  ? `Full-call infrastructure ${result.status}: ${result.diagnostics[0]?.message ?? 'No confirmed SDK verdict'}`
                  : `Operator SDK assessment ${result.status}`,
              ),
              { measurementRef, status: result.status },
            );
          return input.action === 'profile'
            ? {
                action: 'profile',
                measurementRef,
                collectionStatus:
                  result.profile?.status === 'completed'
                    ? 'completed'
                    : 'unavailable',
              }
            : input.action === 'full-call'
              ? {
                  action: 'full-call',
                  measurementRef,
                  precisionPassed: result.valid === true,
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

async function loadIncumbent(
  ref: string,
  context: RuntimeContext,
  identity: PairedIdentity,
) {
  const existing = await context.readMeasurement(ref);
  const candidate = await readOperatorCandidate(
    string(existing.candidateRef),
    context,
  );
  const measurement = await readAssessment(ref, candidate.ref, context);
  const conditions = await readOperatorArtifact(
    measurement,
    'conditions',
    context,
  );
  assertPairedConditions(conditions, identity);
  if (
    measurement.coverage !== 'complete' ||
    operatorScalar(measurement, 'candidateValid') !== 1
  )
    throw new Error(
      'Paired incumbent requires a valid measured version of the same task',
    );
  const source = await readOperatorSource(candidate, measurement, context);
  if (Object.keys(source.files).length !== 1)
    throw new Error('Paired timing requires one source file');
  return {
    measurementRef: ref,
    candidateRef: candidate.ref,
    source: source.source,
    sha256: source.identity.sourceDigest,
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
    mode: 'operator',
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
    run: { ...run, taskIds: [selected.id], maxTasks: null },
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
