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
import { setImmediate } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { JsonObject } from '../../contracts/json.js';
import {
  typedArtifact,
  type Measurement,
} from '../../contracts/models/measurement.js';
import { metricSelectorContract } from '../../contracts/plugin-types/selector-metrics.js';
import { RuntimeContext } from '../../contracts/runtime/context.js';
import type { Recipe } from '../../runtime/loaders/recipe.js';
import {
  checkDeliveryMeasurements,
  deliveryReferences,
} from '../../runtime/manager/delivery.js';
import { FileArtifacts } from '../../runtime/storage/index.js';
import { object, string, unknownKeys } from '../../shared/json.js';
import { readYaml } from '../../shared/yaml.js';

// The selector consumes real metric definitions. Workload identity comes from
// the test data, never from a binding name or a guess about evaluator settings.
async function scalarFixture(
  call: JsonObject,
  pluginId: string,
  artifacts: FileArtifacts,
): Promise<Measurement> {
  const ref = string(object(call.output).measurementRef);
  const values = object(call.metrics, 'metrics');
  const artifactRef = await artifacts.putJson(values);
  const metadata = typedArtifact(
    'policy.case/v1',
    { type: 'object' },
    artifactRef,
  );
  const metrics: JsonObject = {};
  for (const [id, value] of Object.entries(values)) {
    if (typeof value !== 'number')
      throw new Error('Expected a scalar for ' + id);
    metrics[id] = {
      definitionRef: await artifacts.putJson({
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
    candidateRef: string(object(call.input).candidateRef),
    experimentId: 'policy-case',
    callId: ref,
    evaluator: { pluginId, implementationDigest: 'fixture' },
    startedAt: '2000-01-01T00:00:00Z',
    finishedAt: '2000-01-01T00:00:01Z',
    status: 'succeeded',
    coverage: 'complete',
    comparisonKey: string(call.comparisonKey, 'comparisonKey'),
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

async function checkCase(
  recipe: Recipe,
  example: JsonObject,
  artifacts: FileArtifacts,
  signal: AbortSignal,
): Promise<JsonObject> {
  unknownKeys(
    example,
    ['name', 'initialCandidate', 'calls', 'expect'],
    'policy case',
  );
  const expect = object(example.expect, 'expect');
  if (!Array.isArray(example.calls) || !Object.keys(expect).length)
    throw new Error('Expected calls and nonempty expect');
  const replies = example.calls.map((value) => {
    const call = object(value, 'call');
    unknownKeys(
      call,
      ['binding', 'input', 'output', 'metrics', 'comparisonKey'],
      'call',
    );
    const binding = recipe.bindings[string(call.binding)];
    if (!binding) throw new Error('Unknown binding ' + call.binding);
    if (binding.definition.contract.id === metricSelectorContract.id)
      throw new Error(
        'Omit selector replies. The configured selector computes the decision',
      );
    return call;
  });
  const initialCandidate = string(example.initialCandidate);
  const measurements = new Map<string, Measurement>();
  const context = new RuntimeContext().extend({
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    experimentId: 'policy-case',
    artifacts,
    async readMeasurement(ref: string) {
      const row = measurements.get(ref);
      if (!row) throw new Error('Missing scalar fixture for ' + ref);
      return row;
    },
  });
  let calls = 0,
    checkpoints = 0;
  const result = object(
    await recipe.policy.execute({
      application: { initialCandidate },
      input: recipe.policyInput,
      config: recipe.policyConfig,
      policyExecution: recipe.policyExecution,
      context,
      async invoke(name, input) {
        calls++;
        const { definition, config, pluginId } = recipe.bindings[name]!;
        if (definition.contract.id === metricSelectorContract.id) {
          if (
            pluginId !== 'selector.metric' ||
            'incumbentMeasurementRefs' in object(input)
          )
            throw new Error(
              'Cases support single comparisons with selector.metric',
            );
          const selector = await definition.create(config, context);
          try {
            return await selector.execute(input, context);
          } finally {
            await selector.dispose();
          }
        }
        const i = replies.findIndex(
          (c) => c.binding === name && isDeepStrictEqual(c.input, input),
        );
        if (i < 0) throw new Error('No matching reply for ' + name);
        const call = replies.splice(i, 1)[0]!;
        if (call.metrics !== undefined) {
          const fixture = await scalarFixture(call, pluginId, artifacts);
          if (measurements.has(fixture.ref))
            throw new Error('Duplicate measurement ' + fixture.ref);
          measurements.set(fixture.ref, fixture);
        }
        if (call.output === undefined)
          throw new Error('Missing reply for ' + name);
        return call.output;
      },
      incrementalCheckpoint: {
        async append(change) {
          if (
            change.kind === 'boundary' &&
            change.path !== 'policy-completed'
          ) {
            checkpoints++;
            await setImmediate();
          }
        },
      },
    }),
    'Policy result',
  );
  // A correct fallback can still have skipped required evaluations.
  if (replies.some((call) => call.metrics !== undefined))
    throw new Error('Missing required measurement');
  const refs = deliveryReferences(recipe.delivery, result, true);
  if (refs)
    checkDeliveryMeasurements(
      refs,
      measurements.get(refs.measurementRef),
      refs.baselineMeasurementRef
        ? {
            initialCandidateRef: initialCandidate,
            measurement: measurements.get(refs.baselineMeasurementRef),
          }
        : undefined,
    );
  for (const [field, value] of Object.entries(expect)) {
    if (!isDeepStrictEqual(result[field], value))
      throw new Error('Unexpected result field ' + field);
  }
  return { name: example.name!, calls, checkpoints };
}

export async function checkPolicyCases(
  recipe: Recipe,
  file: string,
  signal: AbortSignal,
): Promise<JsonObject[]> {
  if (!recipe.policy.isTypescript)
    throw new Error('--cases requires a TypeScript Policy');
  const { cases } = await readYaml(file);
  if (!Array.isArray(cases) || !cases.length)
    throw new Error('Expected nonempty policy cases');
  const directory = await mkdtemp(join(tmpdir(), 'arsi-cases-'));
  try {
    const artifacts = new FileArtifacts(directory);
    const results = [];
    for (const value of cases) {
      const example = object(value, 'policy case');
      const name = string(example.name);
      try {
        results.push(await checkCase(recipe, example, artifacts, signal));
      } catch (error) {
        signal.throwIfAborted();
        throw new Error('Policy case ' + name + ' failed', { cause: error });
      }
    }
    return results;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
