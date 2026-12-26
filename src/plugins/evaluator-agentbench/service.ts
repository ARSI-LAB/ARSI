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

import { prepareEvaluationConfig } from '../shared/evaluator-adapter/harness-config.js';
import { savedRuntime } from '../shared/evaluator-adapter/runtime-sdk.js';
import { writeReplay } from '../shared/evaluator-adapter/harness-replay.js';
import { dockerAuthConsent } from '../../shared/docker-auth.js';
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
          // The SDK uses the original locked dataset and workspace identities for
          // comparisons and Docker cleanup. Persist an independent, relocatable
          // view of exactly this input before releasing the instance.
          const runtimeLock =
            context.facts && context.experimentId
              ? savedRuntime(
                  await context.facts.read('definitions', context.experimentId),
                )
              : undefined;
          await writeReplay(evaluationConfig, context.directory, {
            ...(runtimeLock && { runtimeLock }),
            source: execution.root === 'source' || execution.root === 'project',
            candidateRef,
            execution,
            signal: context.signal,
          });
          // Activation may select files from a shared SDK cache. The replay
          // already contains an exclusive copy owned by this evaluation call.
          if (execution.activeResources && execution.resourceDigest) {
            const solver = object(
              object(object(evaluationConfig).evaluation).solver,
            );
            object(object(solver.config).resources).path = join(
              context.directory,
              'resources',
            );
          }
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
                ...(dockerAuthConsent.getStore() === true
                  ? { allowNativeAuthInDocker: true }
                  : {}),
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
