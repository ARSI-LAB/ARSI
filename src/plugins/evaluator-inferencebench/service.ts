import { OperationRejectedError } from '../../contracts/runtime/errors.js';
import { errorText } from '../../shared/errors.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  InferencebenchInput,
  InferencebenchOutput,
  JsonObject,
  Operation,
  RuntimeContext,
} from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import { plain, redact } from '../shared/evaluator-adapter/data.js';
import {
  sdkRunner,
  type EvaluatorRunner,
} from '../shared/evaluator-adapter/sdk.js';
import {
  parseEvaluatorConfig,
  type SdkEvaluatorConfig,
} from '../shared/evaluator-adapter/configuration.js';
import { normalizeEvaluation } from './measurement.js';
import type { EvaluatorConfig } from './schema.js';
import { inferencebenchDoctor } from './doctor.js';

function select(row: JsonObject, fields: readonly string[]): JsonObject {
  return Object.fromEntries(
    fields.flatMap((field) =>
      row[field] === undefined ? [] : [[field, row[field]]],
    ),
  );
}

function omit(row: JsonObject, fields: readonly string[]): JsonObject {
  const excluded = new Set(fields);
  return Object.fromEntries(
    Object.entries(row).filter(([field]) => !excluded.has(field)),
  );
}

function concurrencyList(value: unknown): JsonObject | undefined {
  if (value === undefined) return undefined;
  return { concurrency: Array.isArray(value) ? value : [value] };
}

function agentxWorkload(config: JsonObject): {
  workload: JsonObject;
  settings: JsonObject;
} {
  const legacy = object(config.workload ?? {}, 'benchmark.config.workload');
  const mode = config.mode ?? legacy.mode;
  const traceCount = config.traceCount ?? legacy.traces ?? legacy.traceCount;
  const type =
    mode === 'replay' || traceCount !== undefined
      ? 'replay'
      : config.nativeArgs !== undefined || legacy.args !== undefined
        ? 'native'
        : 'time-window';
  const durationSeconds = config.durationSeconds ?? legacy.durationSeconds;
  const args = config.nativeArgs ?? legacy.args;
  return {
    workload: {
      type,
      ...(durationSeconds === undefined ? {} : { durationSeconds }),
      ...(type !== 'replay' || traceCount === undefined
        ? {}
        : { traces: traceCount }),
      ...(type !== 'native' || args === undefined ? {} : { args }),
    },
    settings: omit(config, [
      'collect',
      'concurrency',
      'durationSeconds',
      'mode',
      'nativeArgs',
      'profiling',
      'traceCount',
      'workload',
    ]),
  };
}

function aisbenchWorkload(config: JsonObject): {
  workload: JsonObject;
  settings: JsonObject;
} {
  const legacy = object(config.workload ?? {}, 'benchmark.config.workload');
  if (typeof legacy.type === 'string') {
    return {
      workload: legacy,
      settings: omit(config, [
        'collect',
        'concurrency',
        'profiling',
        'workload',
      ]),
    };
  }
  const dataset = legacy.dataset ?? legacy.datasets;
  const inputTokens = legacy.inputLength ?? legacy.inputTokens;
  const outputTokens = legacy.outputLength ?? legacy.outputTokens;
  const synthetic = inputTokens !== undefined || outputTokens !== undefined;
  const workload: JsonObject = synthetic
    ? {
        type: 'synthetic-text',
        ...select(legacy, [
          'prefixCache',
          'testType',
          'requestRate',
          'warmups',
        ]),
        ...(legacy.dataCount === undefined && legacy.requests === undefined
          ? {}
          : { requests: legacy.dataCount ?? legacy.requests }),
        ...(legacy.maxOutputTokens === undefined && outputTokens === undefined
          ? {}
          : { outputTokens: legacy.maxOutputTokens ?? outputTokens }),
        ...(inputTokens === undefined ? {} : { inputTokens }),
      }
    : {
        type: 'dataset',
        ...select(legacy, [
          'backend',
          'stream',
          'images',
          'textTokens',
          'sampleOutputTokens',
          'manifest',
          'action',
          'args',
          'file',
          'files',
          'remoteFile',
        ]),
        ...(dataset === undefined ? {} : { dataset }),
        ...(legacy.dataCount === undefined && legacy.requests === undefined
          ? {}
          : { requests: legacy.dataCount ?? legacy.requests }),
        ...(legacy.maxOutputTokens === undefined && outputTokens === undefined
          ? {}
          : { outputTokens: legacy.maxOutputTokens ?? outputTokens }),
      };
  const settings = omit(config, [
    'collect',
    'concurrency',
    'profiling',
    'workload',
  ]);
  if (
    settings.generationParams === undefined &&
    legacy.generationParams !== undefined
  )
    settings.generationParams = legacy.generationParams;
  if (!synthetic)
    Object.assign(
      settings,
      select(legacy, [
        'options',
        'pressureSeconds',
        'speculativeDecoding',
        'summarizer',
      ]),
    );
  return {
    workload,
    settings,
  };
}

function agentxTarget(service: JsonObject, solver: JsonObject): JsonObject {
  const load = select(solver, ['tokenizer']);
  const agentx = select(solver, [
    'cacheDir',
    'networkLatency',
    'pythonExecutable',
    'requestTimeoutSeconds',
    'tokenizerRevision',
    'trustRemoteCode',
  ]);
  if (Object.keys(agentx).length) load.agentx = agentx;
  const telemetry = plain(solver.telemetry);
  if (Object.keys(telemetry).length) {
    const msprof = plain(telemetry.msprof);
    delete telemetry.msprof;
    if (Object.keys(msprof).length) {
      const devices = Array.isArray(msprof.deviceIds)
        ? msprof.deviceIds.map((deviceId) => ({ deviceId }))
        : undefined;
      telemetry.ascend = {
        ...(msprof.endpoint === undefined ? {} : { endpoint: msprof.endpoint }),
        ...(devices === undefined ? {} : { mode: 'local', devices }),
      };
    }
    if (Object.keys(telemetry).length) service.telemetry = telemetry;
  }
  const devices = solver.devices;
  if (devices !== undefined) service.devices = devices;
  return { service, load };
}

function aisbenchTarget(service: JsonObject, solver: JsonObject): JsonObject {
  const remote = object(solver.remote ?? {}, 'benchmark.solver.config.remote');
  const load: JsonObject = {};
  if (solver.tokenizerPath !== undefined) load.tokenizer = solver.tokenizerPath;
  if (remote.ssh !== undefined) load.ssh = remote.ssh;
  const aisbench = select(remote, [
    'aisbenchWorkPath',
    'podInfo',
    'pollIntervalSeconds',
    'pythonExecutable',
    'workRoot',
    'workingDirectory',
  ]);
  if (remote.aisbenchVersion !== undefined)
    aisbench.version = remote.aisbenchVersion;
  if (Object.keys(aisbench).length) load.aisbench = aisbench;
  return { service, load };
}

export async function createInferencebench(
  config: EvaluatorConfig,
  ctx: RuntimeContext,
  runner: EvaluatorRunner = sdkRunner,
): Promise<Operation<InferencebenchInput, InferencebenchOutput>> {
  ctx.event?.on('rsi/doctor', inferencebenchDoctor);
  return {
    async execute(input, context): Promise<InferencebenchOutput> {
      context.signal.throwIfAborted();
      try {
        return await context.withInstance(
          input.candidateRef,
          'inference-endpoint',
          async (execution) => {
            context.signal.throwIfAborted();
            await mkdir(context.directory, { recursive: true });
            const evaluationConfig = prepareEvaluationConfig(config, {
              concurrency: input.concurrency,
              execution,
              directory: context.directory,
            });
            const configPath = join(context.directory, 'evaluator.json');
            await writeFile(configPath, JSON.stringify(evaluationConfig), {
              mode: 0o600,
            });
            await context.charge('evaluationRuns', 1);
            let result: unknown;
            try {
              result = await runner(
                { configPath, signal: context.signal, env: process.env },
                { context },
              );
            } catch (error) {
              const partial =
                error && typeof error === 'object' && 'result' in error
                  ? error.result
                  : null;
              const diagnostic = object(
                redact({
                  name: error instanceof Error ? error.name : 'Error',
                  message:
                    error instanceof Error ? error.message : String(error),
                  phase:
                    error && typeof error === 'object' && 'phase' in error
                      ? error.phase
                      : null,
                }),
              );
              const { measurementRef, status } = await normalizeEvaluation(
                evaluationConfig,
                input,
                execution,
                partial,
                context,
                diagnostic,
              );
              throw Object.assign(
                new Error(
                  error instanceof Error ? error.message : String(error),
                  { cause: error },
                ),
                {
                  measurementRef,
                  status,
                },
              );
            }
            const { measurementRef, status } = await normalizeEvaluation(
              evaluationConfig,
              input,
              execution,
              result,
              context,
            );
            if (status !== 'succeeded' && status !== 'failed')
              throw Object.assign(new Error(`Evaluator outcome: ${status}`), {
                measurementRef,
                status,
              });
            return { measurementRef };
          },
        );
      } catch (error) {
        if (
          !(error instanceof OperationRejectedError) ||
          context.signal.aborted
        )
          throw error;
        await context.charge('evaluationRuns', 1);
        const { measurementRef } = await normalizeEvaluation(
          null,
          input,
          {},
          null,
          context,
          { phase: 'startup', message: errorText(error) },
        );
        return { measurementRef };
      }
    },
    async dispose(): Promise<void> {},
  };
}

export function prepareEvaluationConfig(
  rawConfig: unknown,
  {
    execution,
    directory,
    concurrency,
  }: {
    execution: JsonObject;
    directory: string;
    concurrency?: number;
  },
): SdkEvaluatorConfig {
  const config = object(rawConfig, 'evaluator config');
  const prepared = object(structuredClone(config));
  const benchmark: JsonObject =
    typeof prepared.benchmark === 'string'
      ? { name: prepared.benchmark }
      : object(prepared.benchmark, 'benchmark');
  if (benchmark.name !== 'agentx' && benchmark.name !== 'aisbench')
    throw new Error(
      'inferencebench requires benchmark.name=agentx or aisbench',
    );
  if (prepared.mode !== undefined && prepared.mode !== 'infer-engine')
    throw new Error('inferencebench requires mode: infer-engine');

  const solver: JsonObject =
    typeof benchmark.solver === 'string'
      ? { name: benchmark.solver }
      : plain(benchmark.solver);
  const solverConfig = plain(solver.config);
  const serviceName = string(
    solver.service ?? 'default',
    'benchmark.solver.service',
  );
  const services: JsonObject =
    prepared.services === undefined
      ? {}
      : object(prepared.services, 'services');
  const existingTarget = object(prepared.target ?? {}, 'target');
  let service: JsonObject;
  if (prepared.services !== undefined) {
    if (!Object.hasOwn(services, serviceName))
      throw new Error(
        `services.${serviceName} must be declared for the selected solver service`,
      );
    service = object(services[serviceName], `services.${serviceName}`);
  } else {
    service = object(existingTarget.service ?? {}, 'target.service');
  }
  for (const field of ['model', 'base_url', 'api_key']) {
    if (Object.hasOwn(service, field))
      throw new Error(`target.service.${field} is supplied by the Application`);
  }
  service.model = string(execution.model, 'inference model');
  service.base_url = string(execution.baseUrl, 'inference baseUrl');
  if (typeof execution.credentialRef === 'string') {
    const ref = execution.credentialRef;
    service.api_key = ref.startsWith('${') ? ref : `\${${ref}}`;
    if (!/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(service.api_key))
      throw new Error(
        'target.service.api_key must be an environment reference',
      );
  }
  if (benchmark.name === 'agentx' && service.maxTokens !== undefined)
    throw new Error(
      'AgentX output limits are controlled by benchmark traces, not target.service.maxTokens',
    );

  const scheduler = plain(prepared.scheduler);
  const schedulerConcurrency = [
    scheduler.concurrency,
    plain(scheduler.config).concurrency,
  ].filter((value) => value !== undefined);
  if (schedulerConcurrency.some((value) => value !== 1))
    throw new Error(
      'inferencebench scheduler concurrency configuration is owned by the evaluation input',
    );
  if (
    prepared.scheduler !== undefined &&
    typeof prepared.scheduler === 'object' &&
    prepared.scheduler !== null &&
    !Array.isArray(prepared.scheduler)
  ) {
    const owned = object(prepared.scheduler, 'scheduler');
    delete owned.concurrency;
    if (Object.hasOwn(owned, 'config')) {
      const schedulerConfig = object(owned.config, 'scheduler.config');
      delete schedulerConfig.concurrency;
      if (Object.keys(schedulerConfig).length === 0) delete owned.config;
    }
    if (Object.keys(owned).length === 0) delete prepared.scheduler;
  }

  const environment = prepared.environment;
  const environmentName =
    typeof environment === 'string'
      ? environment
      : object(environment ?? {}, 'environment').name;
  if (
    prepared.deployment !== undefined ||
    (environmentName !== undefined && environmentName !== 'local')
  )
    throw new Error('Owned inference service requires local execution');

  const configSettings = object(benchmark.config ?? {}, 'benchmark.config');
  const legacyWorkload = object(
    configSettings.workload ?? {},
    'benchmark.config.workload',
  );
  const selectedConcurrency =
    concurrency ??
    benchmark.concurrency ??
    configSettings.concurrency ??
    legacyWorkload.concurrency;
  const translated =
    benchmark.name === 'agentx'
      ? agentxWorkload(configSettings)
      : aisbenchWorkload(configSettings);
  const configuredWorkload = plain(benchmark.workload);
  const workload =
    Object.keys(configuredWorkload).length > 0
      ? configuredWorkload
      : translated.workload;
  const translatedTarget =
    benchmark.name === 'agentx'
      ? agentxTarget(service, solverConfig)
      : aisbenchTarget(service, solverConfig);
  const existingLoad = plain(existingTarget.load);
  const translatedLoad = plain(translatedTarget.load);
  const load = { ...existingLoad, ...translatedLoad };
  prepared.mode = 'infer-engine';
  prepared.target = {
    ...existingTarget,
    ...translatedTarget,
    ...(Object.keys(load).length ? { load } : {}),
    service,
  };
  prepared.benchmark = {
    name: benchmark.name,
    workload,
    ...concurrencyList(selectedConcurrency),
    ...(Object.keys(translated.settings).length
      ? { config: translated.settings }
      : {}),
    ...(configSettings.profiling === undefined
      ? {}
      : { profiling: configSettings.profiling, collect: 'all' }),
    ...(configSettings.collect === undefined
      ? {}
      : { collect: configSettings.collect }),
  };
  prepared.output = {
    ...plain(prepared.output),
    directory: join(directory, 'sdk'),
  };
  if (plain(config.output).directory !== undefined)
    throw new Error('output.directory is owned by RSI');
  delete prepared.services;
  delete prepared.environment;
  const parsed = parseEvaluatorConfig(prepared);
  return parsed;
}
