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

import { gymTransport } from '../transport.js';
import { getLogger } from '@logtape/logtape';
import type {
  AgentbenchInput,
  AgentbenchOutput,
  JsonObject,
  Operation,
  RuntimeContext,
} from '../../../contracts/index.js';
import {
  reportTaskPhase,
  reportTaskProgress,
} from '../../../shared/task-progress.js';
import { expandGymEnvironment } from '../internal/config.js';
import { GymCandidateClient } from '../internal/candidates.js';
import {
  GymEvaluationClient,
  GymEvaluationError,
  type GymEvalOutcome,
  type GymEvalRequest,
} from './client.js';
import { recordGymMeasurement } from './measurement.js';
import type { GymConfig } from './schema.js';
import {
  gymSubmissionKey,
  readGymSubmission,
  writeGymSubmission,
  type GymSubmission,
  type GymSubmissionStatus,
} from './submission.js';

const logger = getLogger(['arsi', 'plugin', 'gym']);

export function resolveGymConfig(
  config: GymConfig,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): GymConfig {
  return {
    ...config,
    baseUrl: expandGymEnvironment(config.baseUrl, 'baseUrl', environment),
  };
}

export async function createGym(
  config: GymConfig,
  _context: RuntimeContext,
): Promise<Operation<AgentbenchInput, AgentbenchOutput>> {
  const settings = resolveGymConfig(config);
  return {
    async execute(input, context): Promise<AgentbenchOutput> {
      const { candidateRef, taskIds } = input;
      const startedAt = new Date().toISOString();
      return context.withInstance(
        candidateRef,
        'candidate-tree',
        async (execution): Promise<AgentbenchOutput> => {
          context.signal.throwIfAborted();
          const candidateClient =
            settings.candidateTransport === 'upload'
              ? new GymCandidateClient({
                  baseUrl: settings.baseUrl,
                })
              : null;
          await using transfer = await gymTransport(execution, {
            stagingRoot: context.dataDirectory,
          });
          const { directory, candidateDigest } = transfer;
          const key = submissionKey(candidateRef, settings, taskIds);
          const saved = await readGymSubmission(context.facts, key);
          const existing =
            saved?.candidateDigest === candidateDigest ? saved : null;

          let outcome: GymEvalOutcome | null = null;
          let failure: JsonObject | null = null;
          const client = new GymEvaluationClient({
            baseUrl: settings.baseUrl,
            intervalMs: settings.poll?.intervalMs,
            timeoutMs: settings.poll?.timeoutMs,
          });
          const onPending = (
            evalId: string,
            rolloutsAttempted: number | null,
          ): void => {
            const counts =
              rolloutsAttempted === null
                ? ''
                : ` · ${rolloutsAttempted} rollouts attempted`;
            reportTaskProgress(
              logger,
              context.callId,
              `waiting for gym ${evalId} · queued${counts}`,
            );
          };
          try {
            if (existing?.evalId && existing.status !== 'rejected') {
              reportTaskPhase(
                logger,
                context,
                `waiting for gym ${existing.evalId}`,
              );
              outcome = await client.awaitResult(
                existing.evalId,
                context.signal,
                onPending,
              );
            } else {
              const candidate =
                candidateClient === null
                  ? { directory }
                  : {
                      candidateStoreRef: (
                        await candidateClient.upload(
                          directory,
                          candidateDigest,
                          context.signal,
                        )
                      ).candidateStoreRef,
                    };
              await context.charge('evaluationRuns', 1);
              await writeGymSubmission(
                context.facts,
                record(
                  key,
                  candidateRef,
                  candidateDigest,
                  settings.baseUrl,
                  'prepared',
                  null,
                  null,
                ),
              );
              reportTaskProgress(
                logger,
                context.callId,
                `submitting ${taskIds.length} tasks to gym`,
              );
              outcome = await client.evaluate(
                nativeRequest(
                  candidateRef,
                  candidateDigest,
                  taskIds,
                  settings,
                  candidate,
                ),
                context.signal,
                {
                  onPending,
                  onSubmitted: async (evalId) => {
                    reportTaskPhase(
                      logger,
                      context,
                      `waiting for gym ${evalId}`,
                    );
                    await writeGymSubmission(
                      context.facts,
                      record(
                        key,
                        candidateRef,
                        candidateDigest,
                        settings.baseUrl,
                        'submitted',
                        evalId,
                        null,
                      ),
                    );
                  },
                },
              );
            }
            if (
              outcome.candidateDigest !== null &&
              outcome.candidateDigest !== candidateDigest
            )
              failure = {
                name: 'GymResultMismatch',
                message: `Gym returned candidate digest ${outcome.candidateDigest}, expected ${candidateDigest}`,
                phase: 'result',
                evalId: outcome.evalId,
                submitted: true,
                outcomeUnknown: false,
              };
            await writeGymSubmission(
              context.facts,
              record(
                key,
                candidateRef,
                candidateDigest,
                settings.baseUrl,
                'completed',
                outcome.evalId,
                outcome.errorMessage,
              ),
            );
          } catch (error) {
            failure = failureRecord(error, 'execute');
            if (error instanceof GymEvaluationError)
              await writeGymSubmission(
                context.facts,
                record(
                  key,
                  candidateRef,
                  candidateDigest,
                  settings.baseUrl,
                  error.details.outcomeUnknown ? 'unknown' : 'rejected',
                  error.details.evalId,
                  error.message,
                ),
              );
          }

          const result = await recordGymMeasurement(context, {
            candidateRef,
            candidateDigest,
            baseUrl: settings.baseUrl,
            config: settings,
            taskIds,
            outcome,
            failure,
            startedAt,
          });
          if (!result.comparable)
            throw Object.assign(
              new Error(
                typeof failure?.message === 'string'
                  ? `${failure.message} (${result.reason ?? 'Gym produced no comparable measurement'})`
                  : (result.reason ?? 'Gym produced no comparable measurement'),
              ),
              { measurementRef: result.measurementRef, status: result.status },
            );
          return { measurementRef: result.measurementRef };
        },
      );
    },
    async dispose(): Promise<void> {},
  };
}

function nativeRequest(
  candidateRef: string,
  candidateDigest: string,
  taskIds: string[],
  settings: GymConfig,
  candidate: { directory: string } | { candidateStoreRef: string },
): GymEvalRequest {
  const defaults = settings.requestDefaults;
  return {
    candidateId: candidateRef,
    candidateDigest,
    ...('candidateStoreRef' in candidate
      ? { candidateStoreRef: candidate.candidateStoreRef }
      : { candidateDir: candidate.directory }),
    adapter: defaults.adapter,
    benchmark: defaults.benchmark,
    split: defaults.split,
    tier: defaults.tier,
    seed: defaults.seed,
    taskIds,
    ...(settings.budget === undefined ? {} : { budget: settings.budget }),
    ...(defaults.harnessManifest === undefined
      ? {}
      : { harnessManifest: defaults.harnessManifest }),
  };
}

function submissionKey(
  candidateRef: string,
  settings: GymConfig,
  taskIds: string[],
): string {
  return gymSubmissionKey(candidateRef, settings.baseUrl, {
    adapter: settings.requestDefaults.adapter,
    benchmark: settings.requestDefaults.benchmark,
    split: settings.requestDefaults.split,
    tier: settings.requestDefaults.tier,
    seed: settings.requestDefaults.seed,
    tasks: [...taskIds].sort(),
    maxRollouts: settings.budget?.maxRollouts ?? null,
    timeoutS: settings.budget?.timeoutS ?? null,
    harnessManifest: settings.requestDefaults.harnessManifest ?? null,
  });
}

function record(
  key: string,
  candidateRef: string,
  candidateDigest: string,
  baseUrl: string,
  status: GymSubmissionStatus,
  evalId: string | null,
  error: string | null,
): GymSubmission {
  return {
    schemaVersion: 'rsi.gym-submission/v1',
    key,
    candidateRef,
    candidateDigest,
    baseUrl,
    evalId,
    status,
    error,
    updatedAt: new Date().toISOString(),
  };
}

function failureRecord(error: unknown, phase: string): JsonObject {
  if (error instanceof GymEvaluationError)
    return {
      name: error.name,
      message: error.message,
      phase: error.details.phase,
      evalId: error.details.evalId,
      submitted: error.details.submitted,
      outcomeUnknown: error.details.outcomeUnknown,
    };
  return {
    name: error instanceof Error ? error.name : 'Error',
    message: error instanceof Error ? error.message : String(error),
    phase,
    evalId: null,
    submitted: false,
    outcomeUnknown: false,
  };
}
