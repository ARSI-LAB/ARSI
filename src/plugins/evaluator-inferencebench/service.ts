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

function concurrencyList(value: unknown): JsonObject | undefined {
  if (value === undefined) return undefined;
  return { concurrency: Array.isArray(value) ? value : [value] };
}

function rejectOwned(
  root: JsonObject,
  path: string,
  replacement: string,
): void {
  if (Object.hasOwn(root, path))
    throw new Error(
      `${path} has moved to ${replacement}; migrate the recipe instead of relying on translation`,
    );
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
  const existingTarget = object(prepared.target ?? {}, 'target');
  const service = object(existingTarget.service ?? {}, 'target.service');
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

  const configSettings = object(benchmark.config ?? {}, 'benchmark.config');
  rejectOwned(configSettings, 'workload', 'benchmark.workload');
  rejectOwned(configSettings, 'concurrency', 'benchmark.concurrency');
  rejectOwned(configSettings, 'profiling', 'benchmark.profiling');
  rejectOwned(
    solverConfig,
    'remote',
    'target.load.ssh and target.load.aisbench',
  );
  rejectOwned(solverConfig, 'tokenizerPath', 'target.load.tokenizer');
  const legacyTelemetry = plain(solverConfig.telemetry);
  rejectOwned(
    legacyTelemetry,
    'msprof',
    'target.service.telemetry.ascend and benchmark.profiling.preset',
  );
  rejectOwned(prepared, 'services', 'target.service');
  rejectOwned(prepared, 'environment', 'RSI-managed local execution');
  rejectOwned(prepared, 'deployment', 'RSI-managed local execution');
  rejectOwned(prepared, 'scheduler', 'the measurement input concurrency');
  const selectedConcurrency = concurrency ?? benchmark.concurrency ?? undefined;
  const workload = plain(benchmark.workload);
  prepared.mode = 'infer-engine';
  prepared.target = {
    ...existingTarget,
    service,
  };
  prepared.benchmark = {
    ...benchmark,
    ...(Object.keys(workload).length ? { workload } : {}),
    ...concurrencyList(selectedConcurrency),
  };
  if (Object.keys(configSettings).length === 0)
    delete prepared.benchmark.config;
  prepared.output = {
    ...plain(prepared.output),
    directory: join(directory, 'sdk'),
  };
  if (plain(config.output).directory !== undefined)
    throw new Error('output.directory is owned by RSI');
  const parsed = parseEvaluatorConfig(prepared);
  return parsed;
}
