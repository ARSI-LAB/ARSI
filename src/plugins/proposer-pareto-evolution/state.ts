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

import type { JsonObject, RuntimeContext } from '../../contracts/index.js';
import {
  singleProposerInputSchema,
  singleProposerOutputSchema,
  type ProposerInput,
  type SingleProposerOutput,
} from '../../contracts/plugin-types/proposer.js';
import { parseConfig, validate } from '../../shared/schema.js';
import { stringArray } from './schema.js';
import type {
  CandidateRecord,
  ParetoEvolutionState,
  RoundReport,
} from './engine.js';

export interface RoundPlan extends JsonObject {
  report: RoundReport;
  proposalInput:
    | (Pick<ProposerInput, 'parent' | 'goal'> & { editConstraints: JsonObject })
    | null;
  proposalResult: SingleProposerOutput | null;
  candidate: CandidateRecord | null;
}

export type ParetoEvolutionStepResult = {
  state: ParetoEvolutionState;
  plan: RoundPlan | null;
  selectionRequired: boolean;
};

interface ParetoEvolutionSnapshot extends JsonObject {
  schemaVersion: 'rsi.proposer-pareto-evolution-snapshot/v1';
  configuration: string;
  experimentId: string;
  bindingId: string;
  state: ParetoEvolutionState;
  plan: RoundPlan | null;
}

const nullableString = { type: ['string', 'null'] };
const nullableNumber = { type: ['number', 'null'] };
const nonnegativeInteger = { type: 'integer', minimum: 0 };
const proposerProperties = singleProposerInputSchema.properties;
const proposalInputSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['parent', 'goal', 'editConstraints'],
  properties: {
    parent: proposerProperties.parent!,
    goal: proposerProperties.goal!,
    editConstraints: proposerProperties.editConstraints!,
  },
};

const candidateSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'ref',
    'artifactRef',
    'applicationParentRef',
    'parents',
    'ancestors',
    'origin',
    'createdRound',
    'scores',
    'aggregate',
    'aggregateComplete',
    'moduleIds',
  ],
  properties: {
    ref: { type: 'string', minLength: 1 },
    artifactRef: { type: 'string', minLength: 1 },
    applicationParentRef: nullableString,
    parents: stringArray(0),
    ancestors: stringArray(0),
    origin: { enum: ['base', 'mutation', 'crossover'] },
    createdRound: nonnegativeInteger,
    scores: { type: 'object', additionalProperties: nullableNumber },
    aggregate: nullableNumber,
    aggregateComplete: { type: 'boolean' },
    moduleIds: stringArray(1),
  },
};

const roundReportSchema: JsonObject = {
  type: 'object',
  required: [
    'round',
    'strategy',
    'status',
    'parentRefs',
    'ancestorRef',
    'moduleIds',
    'taskIds',
    'parentScores',
    'proposalScores',
    'candidateRef',
    'selectionScores',
    'rollouts',
    'reason',
  ],
  properties: {
    round: nonnegativeInteger,
    strategy: { enum: ['mutation', 'crossover'] },
    status: {
      enum: ['admitted', 'rejected', 'no-change', 'evaluation-failed'],
    },
    parentRefs: stringArray(1),
    ancestorRef: nullableString,
    moduleIds: stringArray(1),
    taskIds: stringArray(1),
    parentScores: { type: 'array', items: nullableNumber },
    proposalScores: { type: 'array', items: nullableNumber },
    candidateRef: nullableString,
    selectionScores: { type: 'object', additionalProperties: nullableNumber },
    rollouts: nonnegativeInteger,
    reason: { type: 'string' },
  },
};

export const paretoEvolutionStateSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'seed',
    'rng',
    'feedbackTaskIds',
    'selectionTaskIds',
    'selectionTruncated',
    'baselineCandidateRef',
    'evaluationRefs',
    'selectionConditions',
    'candidates',
    'moduleCursor',
    'completedRounds',
    'rolloutsUsed',
    'mergeAttempts',
    'rounds',
    'bestCandidateRef',
    'bestAggregateScore',
    'done',
    'stopReason',
    'datasetDegenerate',
    'weightsChanged',
  ],
  properties: {
    schemaVersion: { const: 'rsi.proposer-pareto-evolution-state/v1' },
    seed: { type: 'integer', minimum: 0, maximum: 4294967295 },
    rng: { type: 'integer', minimum: 0, maximum: 4294967295 },
    feedbackTaskIds: stringArray(1),
    selectionTaskIds: stringArray(0),
    selectionTruncated: { type: 'boolean' },
    baselineCandidateRef: nullableString,
    evaluationRefs: stringArray(0),
    selectionConditions: {
      type: 'object',
      additionalProperties: nullableString,
    },
    candidates: {
      type: 'array',
      items: candidateSchema,
    },
    moduleCursor: nonnegativeInteger,
    completedRounds: nonnegativeInteger,
    rolloutsUsed: nonnegativeInteger,
    mergeAttempts: stringArray(0),
    rounds: { type: 'array', items: roundReportSchema },
    bestCandidateRef: nullableString,
    bestAggregateScore: nullableNumber,
    done: { type: 'boolean' },
    stopReason: nullableString,
    datasetDegenerate: { type: 'boolean' },
    weightsChanged: { const: false },
  },
};
export const paretoEvolutionPlanSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: ['report', 'proposalInput', 'proposalResult', 'candidate'],
  properties: {
    report: roundReportSchema,
    proposalInput: {
      anyOf: [{ type: 'null' }, proposalInputSchema],
    },
    proposalResult: {
      anyOf: [{ type: 'null' }, singleProposerOutputSchema],
    },
    candidate: { anyOf: [{ type: 'null' }, candidateSchema] },
  },
};

const snapshotSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'configuration',
    'experimentId',
    'bindingId',
    'state',
    'plan',
  ],
  properties: {
    schemaVersion: { const: 'rsi.proposer-pareto-evolution-snapshot/v1' },
    configuration: { type: 'string', minLength: 1 },
    experimentId: { type: 'string', minLength: 1 },
    bindingId: { type: 'string', minLength: 1 },
    state: paretoEvolutionStateSchema,
    plan: { anyOf: [{ type: 'null' }, paretoEvolutionPlanSchema] },
  },
};

export async function readParetoEvolutionState(
  context: RuntimeContext,
  stateRef: string,
  configuration: string,
): Promise<ParetoEvolutionSnapshot> {
  const snapshot = parseConfig<ParetoEvolutionSnapshot>(
    snapshotSchema,
    await context.artifacts.readJson(stateRef),
    'Pareto evolution proposer state',
  );
  if (
    snapshot.configuration !== configuration ||
    snapshot.experimentId !== context.experimentId ||
    snapshot.bindingId !== context.bindingId
  )
    throw new Error(
      'Pareto evolution proposer state configuration or execution scope mismatch',
    );
  return snapshot;
}

export async function writeParetoEvolutionState(
  context: RuntimeContext,
  configuration: string,
  result: ParetoEvolutionStepResult,
): Promise<string> {
  const snapshot: ParetoEvolutionSnapshot = {
    schemaVersion: 'rsi.proposer-pareto-evolution-snapshot/v1',
    configuration,
    experimentId: context.experimentId,
    bindingId: context.bindingId,
    state: result.state,
    plan: result.plan,
  };
  validate(snapshotSchema, snapshot, 'Pareto evolution proposer state');
  return context.artifacts.putJson(snapshot);
}
