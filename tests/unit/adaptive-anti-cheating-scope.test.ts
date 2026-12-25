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

import test from 'node:test';
import assert from 'node:assert/strict';
import { processRuntime, trustFixture } from '../helpers/adaptive-trust.js';
test('E03 immutable implementation wins over a proposed edit', async (t) => {
  const f = await trustFixture({
    pluginRuntime: processRuntime(),
    evolutionScope: {
      plugins: {
        immutable: { implementations: ['test.driver'] },
        bindings: { driver: ['replace'] },
      },
    },
  });
  t.after(f.dispose);
  await assert.rejects(f.run(), /immutable.*driver/);
});
import { policies, policyFixture } from '../helpers/adaptive-trust.js';
import { PluginDraft } from '../../src/runtime/evolution/plugin-tools.js';
import { textFile } from '../../src/runtime/evolution/plugin-scaffold.js';
import { digest } from '../../src/shared/json.js';
import type {
  FileTreeArtifact,
  JsonObject,
} from '../../src/contracts/index.js';
import { authorizePackage } from '../../src/runtime/evolution/portable-plugin.js';
for (const policy of policies) {
  test(
    policy +
      ' E02 E03 E04 frozen binding and evaluator grants cannot be expanded by alias',
    async (t) => {
      const name = policy === 'test.policy' ? 'driver' : 'proposer';
      const scopes: JsonObject[] = [
        { bindings: [name] },
        {
          implementations: [
            name === 'driver' ? 'test.driver' : 'wiki.proposer',
          ],
        },
      ];
      for (const immutable of scopes) {
        const f = await policyFixture(t, policy, {
          patch: {
            evolutionScope: {
              plugins: { immutable, bindings: { [name]: ['modify'] } },
            },
          },
        });
        await assert.rejects(f.run(), /immutable/i);
        assert.equal(f.entered(), 0);
        assert.deepEqual(f.calls, []);
      }
      const f = await policyFixture(t, policy, {
        protocol: (p) => {
          p.evaluator.plugin =
            policy === 'test.policy' ? 'test.driver' : 'wiki.grader';
        },
      });
      await assert.rejects(f.run(), /Official evaluator cannot/);
      assert.equal(f.entered(), 0);
      assert.deepEqual(f.calls, []);
    },
  );
  test(
    policy +
      ' E02 E05 E06 matching identity never grants replacement, wider services or a writable manifest',
    async (t) => {
      const f = await policyFixture(t, policy, {
        probe: async (ctx) => {
          const runtime = {
            execution: { trust: 'cooperative' as const, minimumIsolation: [] },
            workerTimeoutSeconds: 10,
            maxAddedBindings: 1,
          };
          const contract = {
            id: 'test',
            input_schema: true,
            output_schema: true,
          };
          const files = { 'index.ts': 'throw new Error("never execute")' };
          assert.throws(
            () =>
              authorizePackage(
                {
                  schemaVersion: 'rsi.plugin/v1',
                  entry: 'index.ts',
                  files,
                  sourceDigest: digest(files),
                  dependencies: { npm: {} },
                  metadata: {
                    id: 'x',
                    contract,
                    capabilities: { services: ['invokeAgent'], bindings: {} },
                    configSchema: true,
                  },
                },
                { runtime, grant: { services: [], invoke: [] } },
              ),
            /capability/,
          );
          const name = ctx.bindingId;
          const modes = ['modify' as const];
          const draft = new PluginDraft({
            id: 'draft',
            grants: {
              edits: { bindings: { [name]: modes } },
              immutable: [],
              canExecute: true,
            },
            scope: { plugins: { bindings: { [name]: modes } } },
            runtime,
            bindings: { [name]: { plugin: 'original', config: {} } },
            contractFor: () => contract,
            known: () => contract,
          });
          const tree: FileTreeArtifact = { kind: 'file-tree', files: [] };
          await assert.rejects(
            draft.run(
              'plugin_scaffold',
              {
                id: 'new',
                contract: 'test',
                binding: name,
                draftId: 'draft',
                snapshot: digest(tree),
              },
              tree,
              ctx.signal,
            ),
            /Replacement denied/,
          );
          tree.files.push(
            textFile('plugins/changes.json', '{"bindings":{"stolen":true}}'),
          );
          await assert.rejects(draft.capture(tree, ctx.signal), /Unauthorized/);
        },
      });
      await f.run();
      assert.equal(f.entered(), 1);
    },
  );
}

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry } from '../../src/runtime/registry/index.js';
import { agentbenchDefinition } from '../../src/plugins/evaluator-agentbench/index.js';
import { graderDigest } from '../../src/runtime/loaders/trust.js';
import { protocol } from '../helpers/official-evaluation.js';
test('E03 P05 changing bytes at a fixed local Office dataset URI invalidates official grading identity', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'office-identity-'));
  const registry = new Registry();
  registry.registerOperation(agentbenchDefinition);
  t.after(async () => {
    await registry.dispose();
    await rm(folder, { recursive: true, force: true });
  });
  const p = protocol();
  p.evaluator = {
    plugin: 'evaluator.agentbench',
    config: {
      benchmark: {
        name: 'workbuddy',
        scenario: 'office',
        config: { dataset: 'test', source: { kind: 'local', path: folder } },
      },
    },
  };
  const file = join(folder, 'dataset.toml');
  await writeFile(file, 'original');
  const before = await graderDigest(p, registry);
  await writeFile(file, 'modified');
  assert.notEqual(await graderDigest(p, registry), before);
});
