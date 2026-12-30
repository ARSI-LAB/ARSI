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
  jsonArray,
  jsonObject,
  type JsonValue,
} from 'arsi/policy';
import { configSchema, outputSchema } from './schemas.js';

async function mapSlots<T, U>(
  slots: T[],
  width: number,
  apply: (slot: T) => Promise<U>,
): Promise<U[]> {
  const results: U[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < slots.length) {
      const index = next++;
      results[index] = await apply(slots[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(width, slots.length) }, worker),
  );
  return results;
}

// Harness² §2.2–2.3 and appendix H limit editors and experience extraction to
// execution evidence. Evaluator scores remain available for reporting.
function editor(prompt: string) {
  return {
    plugin: 'proposer.agent',
    config: {
      evidenceView: 'execution',
      agentRef: 'agent',
      prompt,
      skills: ['./skills/harness-edit'],
    },
  };
}

export default definePolicy({
  id: 'policy.harness2',
  description:
    'Optimize agent harnesses through invariant, domain and composition proposals with memory and reflection.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { candidateRef: { type: 'string', minLength: 1 } },
  },
  configSchema,
  outputSchema,
  require: {
    agent: 'contract.agent',
    invariantProposer: 'contract.proposer',
    domainProposer: 'contract.proposer',
    composer: 'contract.proposer',
    evaluator: 'contract.agentbench',
    selector: 'contract.selector-artifacts',
  },
  defaults: {
    memory: {
      evidence: { view: 'execution' },
      targets: { exclude: ['selector'] },
    },
    reflection: { configFile: './reflection.yaml' },
    bindings: {
      agent: {
        plugin: 'agent.pi',
        config: {
          model: '${MODEL_NAME}',
          base_url: '${MODEL_ENDPOINT}',
          api_key: '${MODEL_API_KEY}',
          retries: 3,
          retryBaseDelayMs: 2000,
        },
      },
      invariantProposer: editor('./prompts/invariant.md'),
      domainProposer: editor('./prompts/domain.md'),
      composer: editor('./prompts/compose.md'),
      // Compare anonymous deliverables independently of evaluator scores.
      selector: {
        plugin: 'selector.artifact',
        config: { agentRef: 'agent', prompt: './prompts/select-delivery.md' },
      },
    },
  },
  async run(ctx) {
    const { state, config } = ctx;
    const parent = ctx.input.candidateRef ?? ctx.application.initialCandidate;
    if (typeof parent !== 'string' || !parent)
      throw new Error('Expected an initial candidate reference');
    const tasks = jsonArray(jsonObject(config.dataset).taskIds);
    const slots = Array.from({ length: Number(config.k) }, (_, index) => index);
    const width = Number(config.concurrency);
    const deliveries = jsonArray((state.deliveries ??= []));
    const missingDeliveries = jsonArray((state.missingDeliveries ??= []));

    while (deliveries.length + missingDeliveries.length < tasks.length) {
      const taskId = tasks[deliveries.length + missingDeliveries.length];
      await ctx.session.run('task', async () => {
        async function evaluate(step: string, candidateRef: JsonValue) {
          const { measurementRef } = await ctx.invoke(
            'evaluator',
            {
              candidateRef,
              taskIds: [taskId],
            },
            { step },
          );
          return { candidateRef, measurementRef };
        }
        const base = await mapSlots(slots, width, () =>
          evaluate('execute_base', parent),
        );
        const probe = (arm: string, binding: string, goal: string) =>
          mapSlots(base, width, async ({ measurementRef }) => {
            const proposal = await ctx.invoke(
              binding,
              {
                parent,
                goal,
                evidenceRefs: [measurementRef],
              },
              { step: `propose_${arm}` },
            );
            return evaluate(`execute_${arm}`, proposal.candidateRef);
          });
        const probes = await Promise.all([
          probe(
            'inv',
            'invariantProposer',
            'Improve general execution, tool use, and completion checks.',
          ),
          probe(
            'dom',
            'domainProposer',
            'Improve task-family analysis and deliverable generation using authorized evidence.',
          ),
        ]);
        const candidates = await mapSlots(
          base,
          width,
          async ({ measurementRef }) => {
            const proposal = await ctx.invoke(
              'composer',
              {
                parent,
                goal: 'Compose supported, compatible improvements while preserving a complete, runnable application.',
                sources: probes.flat(),
                evidenceRefs: [measurementRef],
              },
              { step: 'compose_candidate' },
            );
            return evaluate('execute_composed', proposal.candidateRef);
          },
        );
        try {
          deliveries.push(
            await ctx.invoke(
              'selector',
              {
                candidates,
                rubric:
                  'Select the final deliverable based on the user request, completeness, correctness, and observable usability.',
              },
              { step: 'select' },
            ),
          );
        } catch (error) {
          if (
            !(
              error instanceof Error &&
              error.name === 'AgentDeliveryIncompleteError'
            )
          )
            throw error;
          missingDeliveries.push({ taskId, reason: error.message });
        }
        ctx.reportProgress({
          name: 'tasks',
          current: deliveries.length + missingDeliveries.length,
          total: tasks.length,
        });
      });
    }
    return { baseline: parent, deliveries, missingDeliveries };
  },
});
