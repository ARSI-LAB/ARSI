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

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const emptyConfig = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

export const proposer = {
  id: 'proposer.skill-fixed',
  description: 'Apply one fixed edit to the offline demonstration prompt.',
  configSchema: emptyConfig,
  async create() {
    return {
      async execute(input, context) {
        context.signal.throwIfAborted();
        const parent = await context.readCandidate(input.parent);
        const workspace = await context.workspaces.create(
          parent.artifactRef,
          input.parent,
        );
        try {
          await writeFile(
            join(workspace.directory, 'plugins/instructions/prompt.md'),
            'Check the answer before returning it.\n',
          );
          const result = await context.application({
            action: 'commit',
            parentCandidateRef: input.parent,
            editRef: workspace.ref,
          });
          return {
            status: result.status,
            candidateRef: result.candidateRef,
            diffRef: result.diffRef,
            rationale: 'Deterministic demonstration edit.',
          };
        } finally {
          await context.workspaces.release(workspace.ref);
        }
      },
      async dispose() {},
    };
  },
};

// Change this ID once when copying this evaluator under a new registration name.
const evaluatorId = 'evaluator.skill-text';
const evaluatorImplementation = 'skill-text-v1';

// This evaluates a text predicate, not DSH behavior or a benchmark.
export function createEvaluator({ agentbenchContract, typedArtifact }) {
  return {
    id: evaluatorId,
    description: 'Check a literal phrase in the demonstration prompt without running a model or measuring task quality.',
    contract: agentbenchContract,
    configSchema: emptyConfig,
    async create() {
      return {
        async execute(input, context) {
          context.signal.throwIfAborted();
          const startedAt = new Date().toISOString();
          await context.charge('evaluationRuns', 1);
          return context.withInstance(
            input.candidateRef,
            'harness',
            async (execution) => {
              const content = await readFile(
                join(execution.directory, 'plugins/instructions/prompt.md'),
                'utf8',
              );
              const score = content.includes('Check the answer') ? 1 : 0;
              const rawRef = await context.artifacts.putJson({
                content,
                score,
                taskIds: input.taskIds,
              });
              const definitionRef = await context.artifacts.putJson({
                id: 'checkPhrase',
                description: 'Contains the demonstration instruction',
                unit: 'ratio',
                valueKind: 'scalar',
                version: 1,
                aggregation: 'identity',
                mapping:
                  'Contains case-sensitive Check the answer => 1, otherwise 0',
              });
              const metrics = {
                checkPhrase: {
                  definitionRef,
                  status: 'available',
                  value: { kind: 'scalar', value: score },
                  source: { artifactRef: rawRef, pointer: '/score' },
                },
              };
              const evidenceIndexRef = await context.artifacts.putJson({
                schemaVersion: 'rsi.measurement-evidence/v1',
                entries: [
                  {
                    id: 'prompt',
                    kind: 'trace',
                    artifactRef: rawRef,
                    mediaType: 'application/json',
                    sizeBytes: null,
                    itemId: null,
                    attemptId: null,
                    access: 'execution',
                    integrity: 'complete',
                  },
                ],
              });
              const attach = async (name, value) =>
                typedArtifact(
                  'skill.' + name,
                  { type: 'object' },
                  await context.artifacts.putJson(value),
                );
              const conditions = await attach('conditions', {
                taskIds: input.taskIds,
                evaluator: 'text-predicate-v1',
              });
              const details = await attach('details', {
                synthetic: true,
                score,
              });
              const comparisonKey = JSON.stringify({
                evaluator: 'text-predicate-v1',
                taskIds: input.taskIds,
              });
              const itemsRef = await context.artifacts.putJson({
                schemaVersion: 'rsi.measurement-items/v1',
                items: input.taskIds.map((id) => ({
                  id,
                  subject: { kind: 'demonstration', id, parameters: null },
                  status: 'succeeded',
                  coverage: 'complete',
                  comparisonKey,
                  metrics,
                  evaluation: null,
                  evidenceIndexRef,
                  details,
                })),
              });
              const measurementRef = await context.recordMeasurement({
                schemaVersion: 'rsi.measurement/v1',
                experimentId: context.experimentId,
                callId: context.callId,
                candidateRef: input.candidateRef,
                evaluator: {
                  pluginId: evaluatorId,
                  implementationDigest: evaluatorImplementation,
                },
                startedAt,
                finishedAt: new Date().toISOString(),
                status: 'succeeded',
                coverage: 'complete',
                comparisonKey,
                conditions,
                provenance: await attach('provenance', {
                  implementation: evaluatorImplementation,
                  synthetic: true,
                }),
                metrics,
                itemsRef,
                evidenceIndexRef,
                profile: await attach('profile', { synthetic: true }),
                diagnosticsRef: null,
                extensions: [],
              });
              return { measurementRef };
            },
          );
        },
        async dispose() {},
      };
    },
  };
}
