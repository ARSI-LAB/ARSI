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

import { isDeepStrictEqual } from 'node:util';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import { RuntimeContext } from '../../contracts/runtime/context.js';
import {
  metricSelectorContract,
  type MetricSelectorOutput,
} from '../../contracts/plugin-types/selector-metrics.js';
import {
  metricPreference,
  satisfiesMetricConstraint,
} from '../../plugins/shared/metric-selection/measurements.js';
import {
  configSchema,
  type ResolvedMetricSelectorConfig,
} from '../../plugins/shared/metric-selection/schema.js';
import type { Recipe } from '../../runtime/loaders/recipe.js';
import { deliveryReferences } from '../../runtime/manager/delivery.js';
import { object, string } from '../../shared/json.js';
import { parseConfig } from '../../shared/schema.js';
import { readYaml } from '../../shared/yaml.js';

type PolicyCase = {
  name: string;
  initialCandidate: string;
  calls: { binding: string; input: JsonValue; output: JsonValue }[];
  checkpoints: number;
  expect: JsonObject;
};

const text = { type: 'string', minLength: 1 };
const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['cases'],
  properties: {
    cases: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'initialCandidate', 'calls', 'expect'],
        properties: {
          name: text,
          initialCandidate: text,
          checkpoints: { type: 'integer', minimum: 0, default: 0 },
          calls: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['binding', 'input', 'output'],
              properties: { binding: text, input: {}, output: {} },
            },
          },
          expect: { type: 'object', minProperties: 1 },
        },
      },
    },
  },
};

/** Check scripted facts independently of the expected output, which may share a Policy mistake. */
function checkComparison(
  recipe: Recipe,
  example: PolicyCase,
  output: JsonObject,
): void {
  const measurements = new Map<string, JsonObject>();
  const scores = new Map<string, number>();
  const evaluatorContracts = [
    'contract.agentbench',
    'contract.inferencebench',
    'contract.operatorbench',
  ];
  const hasEvaluator = Object.values(recipe.bindings).some((binding) =>
    evaluatorContracts.includes(binding.definition.contract.id),
  );
  function measured(ref: string): JsonObject | undefined {
    const source = measurements.get(ref);
    if (hasEvaluator && !source)
      throw new Error('Unknown scripted measurement reference');
    return source;
  }
  function sameWorkload(before?: JsonObject, after?: JsonObject): void {
    if (!before || !after) return;
    for (const key of ['taskIds', 'caseIds', 'action', 'concurrency']) {
      if (!isDeepStrictEqual(before[key], after[key]))
        throw new Error('Compared scripted measurements have different ' + key);
    }
  }
  for (const [index, call] of example.calls.entries()) {
    const binding = recipe.bindings[call.binding]!;
    if (evaluatorContracts.includes(binding.definition.contract.id)) {
      const ref = string(object(call.output).measurementRef);
      if (measurements.has(ref))
        throw new Error(
          'Duplicate scripted measurement at call ' + (index + 1),
        );
      measurements.set(ref, object(call.input));
    }
    if (binding.pluginId !== 'selector.metric') continue;
    const input = object(call.input);
    // Grouped means require per-sample evidence outside a scripted reply.
    if ('incumbentMeasurementRefs' in input) continue;
    const config = parseConfig<ResolvedMetricSelectorConfig>(
      configSchema,
      binding.config,
      'selector.metric config',
    );
    const result = parseConfig<MetricSelectorOutput>(
      metricSelectorContract.output_schema,
      call.output,
      'selector.metric reply',
    );
    const { improved, preferTie } = metricPreference(
      config,
      result.incumbentValue,
      result.candidateValue,
    );
    const accept = result.candidateFeasible && (improved || preferTie);
    // The reply exposes the objective, but may omit other constrained metrics.
    const known = config.constraints.filter(
      (c) => c.metric === config.metric && c.statistic === config.statistic,
    );
    const value = result.candidateValue;
    if (
      known.some(
        (c) =>
          c.prerequisite &&
          !satisfiesMetricConstraint(result.incumbentValue, c),
      )
    )
      throw new Error(
        'Scripted incumbent violates selector.metric prerequisites',
      );
    if (value !== null) {
      if (
        known.some(
          (c) => c.prerequisite && !satisfiesMetricConstraint(value, c),
        )
      )
        throw new Error('Failed prerequisites require a null candidate value');
      const violated = known.some((c) => !satisfiesMetricConstraint(value, c));
      if (
        (violated && result.candidateFeasible) ||
        (!violated &&
          known.length === config.constraints.length &&
          !result.candidateFeasible)
      )
        throw new Error(
          'Call ' +
            (index + 1) +
            ' contradicts selector.metric feasibility for the reported value',
        );
    }
    // A challenger may become the incumbent in a later round.
    for (const [ref, value] of [
      [input.incumbentMeasurementRef, result.incumbentValue],
      [input.candidateMeasurementRef, result.candidateValue],
    ] as const) {
      if (value === null) continue;
      const key = JSON.stringify([
        ref,
        config.metric,
        config.itemId,
        config.statistic,
      ]);
      if (scores.has(key) && scores.get(key) !== value)
        throw new Error(
          'Call ' + (index + 1) + ' changed a previously reported metric value',
        );
      scores.set(key, value);
    }
    const chosen = accept
      ? input.candidateMeasurementRef
      : input.incumbentMeasurementRef;
    const original = measured(string(input.incumbentMeasurementRef));
    const challenger = measured(string(input.candidateMeasurementRef));
    sameWorkload(original, challenger);
    const selected = accept ? challenger : original;
    if (
      result.metric !== config.metric ||
      (result.candidateValue === null &&
        (result.candidateFeasible ||
          !config.constraints.some((constraint) => constraint.prerequisite))) ||
      result.accepted !== accept ||
      result.measurementRef !== chosen ||
      result.selectedValue !==
        (accept ? result.candidateValue : result.incumbentValue) ||
      (selected && result.selectedCandidateRef !== selected.candidateRef)
    )
      throw new Error(
        'Call ' +
          (index + 1) +
          ' contradicts selector.metric scores, direction, threshold, tie rule or selected pair',
      );
  }
  if (!recipe.delivery) return;
  const refs = deliveryReferences(recipe.delivery, output);
  const final = measured(refs.measurementRef);
  if (final && final.candidateRef !== refs.candidateRef)
    throw new Error(
      'The final measurement belongs to a different scripted candidate',
    );
  if (refs.baselineMeasurementRef === undefined) return;
  const baseline = measured(refs.baselineMeasurementRef);
  if (baseline && baseline.candidateRef !== example.initialCandidate)
    throw new Error('The scripted baseline must measure the initial candidate');
  sameWorkload(baseline, final);
}

/** Run the selected TS code with the real contracts and an in-memory sequence of replies. */
export async function checkPolicyCases(
  recipe: Recipe,
  file: string,
  signal: AbortSignal,
): Promise<JsonObject[]> {
  if (!recipe.policy.isTypescript)
    throw new Error('--cases requires a TypeScript Policy');
  const { cases } = parseConfig<{ cases: PolicyCase[] }>(
    schema,
    await readYaml(file),
    'policy cases',
  );
  const results: JsonObject[] = [];
  for (const example of cases) {
    let index = 0;
    let checkpoints = 0;
    try {
      const output = object(
        await recipe.policy.execute({
          application: { initialCandidate: example.initialCandidate },
          input: recipe.policyInput,
          config: recipe.policyConfig,
          policyExecution: recipe.policyExecution,
          context: new RuntimeContext().extend({ signal }),
          async invoke(binding, input) {
            const call = example.calls[index++];
            if (!call || binding !== call.binding)
              throw new Error('Unexpected call ' + index + ' to ' + binding);
            if (!isDeepStrictEqual(input, call.input))
              throw new Error(
                'Call ' + index + ' to ' + binding + ' has unexpected input',
              );
            return call.output;
          },
          incrementalCheckpoint: {
            async append(change) {
              if (
                change.kind === 'boundary' &&
                change.path !== 'policy-completed' &&
                ++checkpoints > example.checkpoints
              )
                throw new Error(
                  'Unexpected checkpoint ' +
                    checkpoints +
                    ', case expects ' +
                    example.checkpoints +
                    '. Count each returned ctx.checkpoint in checkpoints.',
                );
            },
          },
        }),
        'Policy result',
      );
      if (index !== example.calls.length)
        throw new Error(
          'Missing call ' +
            (index + 1) +
            ' to ' +
            example.calls[index]!.binding,
        );
      if (checkpoints !== example.checkpoints)
        throw new Error(
          'Expected ' +
            example.checkpoints +
            ' checkpoints, observed ' +
            checkpoints,
        );
      checkComparison(recipe, example, output);
      for (const [key, expected] of Object.entries(example.expect)) {
        if (
          !Object.hasOwn(output, key) ||
          !isDeepStrictEqual(output[key], expected)
        )
          throw new Error('Unexpected result field ' + key);
      }
      results.push({ name: example.name, calls: index, checkpoints });
    } catch (error) {
      signal.throwIfAborted();
      throw new Error('Policy case ' + example.name + ' failed', {
        cause: error,
      });
    }
  }
  return results;
}
