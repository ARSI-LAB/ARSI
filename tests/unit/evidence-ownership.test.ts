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
  unusedApplicationActions,
  initializeEmptyApplication,
} from '../helpers/application.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type {
  JsonObject,
  OperationDefinition,
} from '../../src/contracts/index.js';
import { defineContract } from '../../src/contracts/index.js';
import { typedArtifact } from '../../src/contracts/models/measurement.js';
import { Manager } from '../../src/runtime/manager/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { collectEvolutionEvidence } from '../../src/runtime/evolution/evidence.js';
import { object, string } from '../../src/shared/json.js';
for (const consumer of ['Manager', 'Reflection'] as const) {
  test(`${consumer} uses Measurement ownership without visibility metadata`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'rsi-evidence-ownership-'));
    const registry = new Registry();
    const manager = new Manager({ registry, rootDirectory: root });
    const driver: OperationDefinition = {
      id: 'test.reader',
      contract: defineContract({
        id: 'contract.test-reader',
        input_schema: { type: 'object' },
        output_schema: { type: 'object' },
      }),
      configSchema: { type: 'object' },
      async create(_config, services) {
        return {
          async execute(_input, context) {
            const payload = typedArtifact(
              'test.payload/v1',
              { type: 'object' },
              await services.artifacts.putJson({}),
            );
            const measurement: JsonObject = {
              schemaVersion: 'rsi.measurement/v1',
              ref: 'measurement-owned',
              experimentId: context.experimentId,
              callId:
                consumer === 'Reflection' ? 'owned-evaluation' : context.callId,
              candidateRef: 'candidate-test',
              evaluator: {
                pluginId: 'test.reader',
                implementationDigest: 'test',
              },
              startedAt: '2026-10-26T00:00:00Z',
              finishedAt: '2026-10-26T00:00:01Z',
              status: 'succeeded',
              coverage: 'complete',
              comparisonKey: null,
              conditions: payload,
              provenance: payload,
              profile: payload,
              extensions: [],
              diagnosticsRef: null,
              metrics: {},
              itemsRef: await services.artifacts.putJson({
                schemaVersion: 'rsi.measurement-items/v1',
                items: [],
              }),
              evidenceIndexRef: await services.artifacts.putJson({
                schemaVersion: 'rsi.measurement-evidence/v1',
                entries: [],
              }),
            };
            await services.facts.write(
              'measurements',
              'measurement-owned',
              measurement,
            );
            await manager
              .records('another-experiment')
              .write('measurements', 'measurement-foreign', {
                ...measurement,
                ref: 'measurement-foreign',
                experimentId: 'another-experiment',
              });
            if (consumer === 'Manager') {
              const evidence = await context.readEvidence([
                'measurement-owned',
              ]);
              assert.equal(object(evidence).view, 'execution');
              assert.match(JSON.stringify(evidence), /measurement-owned/);
              await assert.rejects(
                context.readEvidence(['measurement-foreign']),
                /ENOENT/,
              );
              await assert.rejects(
                context.readEvidence(['measurement-missing']),
                /ENOENT/,
              );
            } else {
              await services.facts.write('calls', 'owned-evaluation', {
                experimentId: context.experimentId,
                callId: 'owned-evaluation',
                bindingId: 'evaluator',
                parentCallId: 'root',
                path: 'loop/0/evaluate',
                status: 'succeeded',
                input: {
                  evidenceRefs: ['measurement-foreign', 'measurement-missing'],
                },
                output: { measurementRef: 'measurement-owned' },
                finishedAt: '2026-10-26T00:00:01Z',
              });
              const snapshot = await collectEvolutionEvidence({
                kind: 'reflection',
                context,
                observe: { bindings: ['evaluator'] },
                identity: 'test-boundary',
                capturedAt: '2026-10-26T00:00:02Z',
                maxBytes: 16000,
              });
              assert.equal(snapshot.callCount, 1);
              const view = await services.facts.read(
                'evidence-views',
                string(snapshot.ref),
              );
              assert.deepEqual(view.measurementRefs, ['measurement-owned']);
              const diagnostics = object(view.index).diagnostics;
              assert.ok(Array.isArray(diagnostics));
              assert.deepEqual(
                diagnostics.map((value) => object(value).code),
                ['missing-measurement', 'missing-measurement'],
              );
            }
            return {};
          },
          async dispose() {},
        };
      },
    };
    registry.registerOperation(driver);
    registry.registerApplication({
      id: 'test.application',
      configSchema: driver.configSchema,
      actions: {
        ...unusedApplicationActions,
        initialize: initializeEmptyApplication,
      },
    });
    try {
      await mkdir(join(root, 'baseline'));
      await writeFile(join(root, 'baseline/source.txt'), 'test');
      await writeFile(
        join(root, 'policy.yaml'),
        stringify({
          schemaVersion: 'rsi.policy/v1',
          id: 'test.policy',
          input_schema: { type: 'object' },
          output_schema: { type: 'object' },
          require: { reader: { contract: driver.contract.id } },
          output: '${{ steps.read.output }}',
          steps: [{ id: 'read', type: 'invoke', use: 'reader', with: {} }],
        }),
      );
      registry.registerPolicy('test.policy', join(root, 'policy.yaml'));
      await writeFile(
        join(root, 'recipe.yaml'),
        stringify({
          schemaVersion: 'rsi.recipe/v1',
          watchdog: false,
          memory: false,
          reflection: false,
          id: 'ownership',
          application: {
            plugin: 'test.application',
            config: {
              baseline: { directory: './baseline' },
              target: { schema: { type: 'object' } },
            },
          },
          policy: { id: 'test.policy', config: {}, input: {} },
          bindings: { reader: { plugin: driver.id, config: {} } },
          budget: { operations: 2, elapsedWallMs: 10000 },
        }),
      );
      await manager.run(join(root, 'recipe.yaml'), { id: 'ownership' });
    } finally {
      await manager.dispose();
      await registry.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
}
