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

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import {
  recordSchema,
  typedArtifact,
  type Measurement,
} from '../../contracts/models/measurement.js';
import { RuntimeContext } from '../../contracts/runtime/context.js';
import type { Recipe } from '../../runtime/loaders/recipe.js';
import { deliveryReferences } from '../../runtime/manager/delivery.js';
import { FileArtifacts } from '../../runtime/storage/index.js';
import { digest, object, string } from '../../shared/json.js';
import { parseConfig } from '../../shared/schema.js';
import { readYaml } from '../../shared/yaml.js';

type Call = {
  binding: string;
  input: JsonValue;
  output?: JsonValue;
  metrics?: Record<string, number>;
};
type PolicyCase = {
  name: string;
  initialCandidate: string;
  calls: Call[];
  checkpoints: number;
  expect: JsonObject;
};

const text = { type: 'string', minLength: 1 };
const schema = recordSchema({
  cases: {
    type: 'array',
    minItems: 1,
    items: recordSchema(
      {
        name: text,
        initialCandidate: text,
        checkpoints: { type: 'integer', minimum: 0, default: 0 },
        calls: {
          type: 'array',
          items: recordSchema(
            {
              binding: text,
              input: {},
              output: {},
              metrics: {
                type: 'object',
                minProperties: 1,
                additionalProperties: { type: 'number' },
              },
            },
            ['binding', 'input'],
          ),
        },
        expect: { type: 'object', minProperties: 1 },
      },
      ['name', 'initialCandidate', 'calls', 'expect'],
    ),
  },
});

// Build scalar evidence for selector.metric so the fixture cannot supply its own verdict.
async function measurement(
  call: Call,
  pluginId: string,
  context: RuntimeContext,
): Promise<Measurement> {
  const input = object(call.input);
  const ref = string(object(call.output).measurementRef);
  const candidateRef = string(input.candidateRef);
  const values = object(call.metrics, 'Expected scalar metrics for ' + ref);
  const artifactRef = await context.artifacts.putJson(values);
  const metadata = typedArtifact(
    'policy.case/v1',
    { type: 'object' },
    artifactRef,
  );
  const metrics: JsonObject = {};
  for (const [id, value] of Object.entries(values)) {
    metrics[id] = {
      definitionRef: await context.artifacts.putJson({
        id,
        description: id,
        unit: 'fixture',
        valueKind: 'scalar',
        version: 1,
        aggregation: 'identity',
        mapping: id,
      }),
      source: { artifactRef, pointer: '/' + id },
      status: 'available',
      value: { kind: 'scalar', value },
    };
  }
  return {
    schemaVersion: 'rsi.measurement/v1',
    ref,
    candidateRef,
    experimentId: context.experimentId,
    callId: ref,
    evaluator: { pluginId, implementationDigest: 'fixture' },
    startedAt: '2000-01-01T00:00:00Z',
    finishedAt: '2000-01-01T00:00:01Z',
    status: 'succeeded',
    coverage: 'complete',
    comparisonKey: digest([
      call.binding,
      input.taskIds ?? null,
      input.concurrency ?? null,
    ]),
    metrics,
    conditions: metadata,
    provenance: metadata,
    profile: metadata,
    itemsRef: artifactRef,
    evidenceIndexRef: artifactRef,
    diagnosticsRef: null,
    extensions: [],
  };
}

async function runCase(
  recipe: Recipe,
  example: PolicyCase,
  artifacts: FileArtifacts,
  signal: AbortSignal,
): Promise<JsonObject> {
  let index = 0,
    checkpoints = 0;
  const measurements = new Map<string, Measurement>();
  const context = new RuntimeContext().extend({
    signal,
    experimentId: 'policy-case',
    artifacts,
    async readMeasurement(ref: string) {
      const value = measurements.get(ref);
      if (!value) throw new Error('Unknown case measurement ' + ref);
      return value;
    },
  });
  const result = object(
    await recipe.policy.execute({
      application: { initialCandidate: example.initialCandidate },
      input: recipe.policyInput,
      config: recipe.policyConfig,
      policyExecution: recipe.policyExecution,
      context,
      async invoke(name, input) {
        const call = example.calls[index++];
        if (
          !call ||
          call.binding !== name ||
          !isDeepStrictEqual(call.input, input)
        )
          throw new Error(
            'Unexpected call or input at call ' + index + ' to ' + name,
          );
        const { definition, config, pluginId } = recipe.bindings[name]!;
        if (definition.contract.id === 'contract.selector-metrics') {
          if (
            pluginId !== 'selector.metric' ||
            'incumbentMeasurementRefs' in object(input)
          )
            throw new Error(
              'Cases support single comparisons with selector.metric',
            );
          if (call.output !== undefined || call.metrics)
            throw new Error(
              'Omit selector replies. The configured selector.metric computes the decision',
            );
          const selector = await definition.create(config, context);
          try {
            return await selector.execute(input, context);
          } finally {
            await selector.dispose();
          }
        }
        if (call.output === undefined)
          throw new Error('Missing output at call ' + index);
        if (
          ['contract.agentbench', 'contract.inferencebench'].includes(
            definition.contract.id,
          )
        ) {
          const value = await measurement(call, pluginId, context);
          if (measurements.has(value.ref))
            throw new Error('Duplicate measurement ' + value.ref);
          measurements.set(value.ref, value);
        } else if (call.metrics)
          throw new Error(
            'Scalar metrics require an AgentBench or InferenceBench call',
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
            throw new Error('Unexpected checkpoint ' + checkpoints);
        },
      },
    }),
    'Policy result',
  );
  if (index !== example.calls.length)
    throw new Error(
      'Missing call ' + (index + 1) + ' to ' + example.calls[index]!.binding,
    );
  if (checkpoints !== example.checkpoints)
    throw new Error(
      'Expected ' + example.checkpoints + ' checkpoints, got ' + checkpoints,
    );
  const pair = deliveryReferences(recipe.delivery, result);
  if (pair) {
    const winner = await context.readMeasurement(pair.measurementRef);
    if (winner.candidateRef !== pair.candidateRef)
      throw new Error('Final measurement belongs to another candidate');
    if (pair.baselineMeasurementRef) {
      const baseline = await context.readMeasurement(
        pair.baselineMeasurementRef,
      );
      if (
        baseline.candidateRef !== example.initialCandidate ||
        baseline.comparisonKey !== winner.comparisonKey
      )
        throw new Error(
          'Baseline must measure the original on the final workload',
        );
    }
  }
  for (const [key, expected] of Object.entries(example.expect)) {
    if (
      !Object.hasOwn(result, key) ||
      !isDeepStrictEqual(result[key], expected)
    )
      throw new Error('Unexpected result field ' + key);
  }
  return { name: example.name, calls: index, checkpoints };
}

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
  const directory = await mkdtemp(join(tmpdir(), 'arsi-cases-'));
  try {
    const artifacts = new FileArtifacts(directory);
    const results = [];
    for (const example of cases) {
      try {
        results.push(await runCase(recipe, example, artifacts, signal));
      } catch (error) {
        signal.throwIfAborted();
        throw new Error('Policy case ' + example.name + ' failed', {
          cause: error,
        });
      }
    }
    return results;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
