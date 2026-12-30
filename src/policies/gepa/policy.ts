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

import {
  definePolicy,
  type JsonObject,
  type JsonValue,
  type PolicyContext,
} from 'arsi/policy';
import {
  candidateInputSchema,
  call,
  initialCandidate,
  list,
  record,
} from '../shared.js';
import { configSchema, outputSchema } from './schemas.js';

async function evaluate(
  ctx: PolicyContext,
  step: string,
  candidateRef: JsonValue,
  taskIds: JsonValue,
): Promise<JsonValue> {
  const { measurementRef } = await call(ctx, step, 'evaluator', {
    candidateRef,
    taskIds,
  });
  return measurementRef;
}

async function feedback(
  ctx: PolicyContext,
  work: JsonObject,
): Promise<JsonObject> {
  if (work.kind === 'evaluation') {
    const measurementRefs = [];
    for (const value of list(work.evaluations)) {
      const { candidateRef, taskIds } = record(value);
      measurementRefs.push(
        await evaluate(ctx, 'evaluate_selection', candidateRef, taskIds),
      );
    }
    return { kind: 'evaluation', measurementRefs };
  }

  const { proposal, parentMeasurementRefs } = await ctx.step(
    'proposal',
    async () => {
      if (work.proposalInput) {
        const { parent, goal, editConstraints } = record(work.proposalInput);
        const evidence = await ctx.once('parent/' + String(work.id), () =>
          evaluate(ctx, 'evaluate_parent', parent, work.taskIds),
        );
        const proposal = await call(ctx, 'propose', 'proposer', {
          parent,
          goal,
          editConstraints,
          evidenceRefs: [evidence],
        });
        return { proposal, parentMeasurementRefs: [evidence] };
      }
      // A crossover compares the new child against both genetic parents.
      const proposal = record(work.proposalResult);
      const parentMeasurementRefs = [];
      if (proposal.status === 'created') {
        for (const parent of list(work.parentRefs)) {
          parentMeasurementRefs.push(
            await evaluate(ctx, 'evaluate_merge_parent', parent, work.taskIds),
          );
        }
      }
      return { proposal, parentMeasurementRefs };
    },
  );
  const proposalMeasurementRef =
    proposal.status === 'created'
      ? await evaluate(
          ctx,
          'proposal_evaluation',
          proposal.candidateRef,
          work.taskIds,
        )
      : null;
  return {
    kind: 'proposal',
    proposal,
    parentMeasurementRefs,
    proposalMeasurementRef,
  };
}

async function completeWork(
  ctx: PolicyContext,
  plan: JsonObject,
): Promise<JsonObject> {
  let current = plan;
  while (current.work) {
    const work = record(current.work);
    current = await call(ctx, 'observe', 'evolutionProposer', {
      action: 'observe',
      stateRef: current.stateRef,
      workId: work.id,
      feedback: await feedback(ctx, work),
    });
  }
  return current;
}

export default definePolicy({
  id: 'policy.gepa',
  description:
    'GEPA reflective prompt evolution over a modular file target. Candidates are sampled from the instance-wise Pareto frontier, mutated with sampled execution feedback, merged through ancestry-aware crossover, and compared against their genetic parents before selection scoring.',
  inputSchema: candidateInputSchema,
  configSchema,
  outputSchema,
  require: {
    evolutionProposer: 'contract.proposer-iterative',
    evaluator: 'contract.agentbench',
    proposer: 'contract.proposer',
    agent: 'contract.agent',
  },
  defaults: {
    memory: {
      evidence: {
        includeSteps: [
          'proposal/evaluate_parent',
          'proposal/evaluate_merge_parent',
          'proposal/propose',
          'proposal_evaluation',
        ],
      },
    },
    reflection: { configFile: './reflection.yaml' },
    bindings: {
      evolutionProposer: { plugin: 'proposer.pareto-evolution' },
      proposer: {
        plugin: 'proposer.agent',
        config: {
          agentRef: 'agent',
          prompt: './prompts/mutation.md',
          evidenceView: 'training-summary',
        },
      },
    },
  },
  async run(ctx) {
    const { state } = ctx;
    if (!state.evolution) {
      const dataset = record(ctx.config.dataset);
      const initial = await call(ctx, 'initialize', 'evolutionProposer', {
        action: 'initialize',
        parent: initialCandidate(ctx),
        feedbackTaskIds: dataset.trainTaskIds,
        selectionTaskIds: dataset.validationTaskIds,
      });
      state.evolution = await completeWork(ctx, initial);
      state.limit = initial.iterationLimit;
      state.iterations = 0;
      await ctx.checkpoint('initial_evaluation');
    }
    while (
      !record(state.evolution).done &&
      Number(state.iterations) < Number(state.limit)
    ) {
      if (ctx.session.resumable)
        await ctx.session.resume(ctx.session.resumable.id);
      else await ctx.session.start('optimize');
      {
        const plan = await call(ctx, 'prepare', 'evolutionProposer', {
          action: 'suggest',
          stateRef: record(state.evolution).stateRef,
        });
        state.evolution = await completeWork(ctx, plan);
        state.iterations = Number(state.iterations) + 1;
        ctx.reportProgress({
          name: 'iterations',
          current: state.iterations,
          total: Number(state.limit),
        });
      }
      await ctx.session.end();
    }
    return record(record(state.evolution).result);
  },
});
