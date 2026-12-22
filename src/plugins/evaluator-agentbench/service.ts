import { prepareEvaluationConfig } from '../shared/evaluator-adapter/harness-config.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AgentbenchInput,
  AgentbenchOutput,
  Operation,
  RuntimeContext,
} from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { redact } from '../shared/evaluator-adapter/data.js';
import {
  sdkRunner,
  type EvaluatorRunner,
} from '../shared/evaluator-adapter/sdk.js';
import { evaluationStatus } from '../shared/evaluator-adapter/measurement.js';
import { normalizeEvaluation } from './measurement.js';
import type { AgentbenchConfig } from './schema.js';
import { isFinalizedVerifierTimeout } from './finalized-timeout.js';
import { cleanupEvaluatorBinding } from '../shared/evaluator-adapter/cleanup.js';
import { agentbenchDoctor } from './doctor.js';
export async function createAgentbench(
  config: AgentbenchConfig,
  ctx: RuntimeContext,
  runner: EvaluatorRunner = sdkRunner,
): Promise<Operation<AgentbenchInput, AgentbenchOutput>> {
  ctx.event?.on('rsi/doctor', agentbenchDoctor);
  ctx.event?.on('rsi/cleanup', (request) =>
    cleanupEvaluatorBinding(request, 'harness'),
  );
  return {
    async execute(input, context): Promise<AgentbenchOutput> {
      const { candidateRef, taskIds } = input;
      context.signal.throwIfAborted();
      return context.withInstance(
        candidateRef,
        'harness',
        async (execution) => {
          context.signal.throwIfAborted();
          await mkdir(context.directory, { recursive: true });
          const evaluationConfig = prepareEvaluationConfig(config, {
            taskIds,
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
              {
                configPath,
                signal: context.signal,
                env: process.env,
              },
              {
                context,
                ...(execution.resourceDigest ||
                execution.root === 'source' ||
                execution.root === 'project'
                  ? {
                      cleanup: {
                        kind: 'harness',
                        workspaceRef: execution.workspaceRef,
                      },
                    }
                  : {}),
              },
            );
          } catch (error) {
            const partial =
              error && typeof error === 'object' && 'result' in error
                ? error.result
                : null;
            const diagnostic = object(
              redact({
                name: error instanceof Error ? error.name : 'Error',
                message: error instanceof Error ? error.message : String(error),
                phase:
                  error && typeof error === 'object' && 'phase' in error
                    ? error.phase
                    : null,
              }),
            );
            const measurementRef = await normalizeEvaluation(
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
                status: evaluationStatus(partial, context, true),
              },
            );
          }
          const measurementRef = await normalizeEvaluation(
            evaluationConfig,
            input,
            execution,
            result,
            context,
          );
          const raw = object(result);
          if (raw.snapshot === undefined)
            throw Object.assign(
              new Error('Evaluator result has no confirmed collected snapshot'),
              { measurementRef, status: 'unknown' },
            );
          context.signal.throwIfAborted();
          if (raw.exitCode !== 0 && !isFinalizedVerifierTimeout(raw, taskIds))
            throw Object.assign(
              new Error('Evaluator completed with nonzero exitCode'),
              {
                measurementRef,
                status: evaluationStatus(raw, context),
                exitCode: raw.exitCode,
              },
            );
          return { measurementRef };
        },
      );
    },
    async dispose() {},
  };
}
