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
import { mkdtemp, realpath, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildPlugin } from '../../src/runtime/services/plugin-execution/build.js';
import {
  loadPluginPackage,
  writePluginPackage,
  portablePlugin,
} from '../../src/runtime/evolution/portable-plugin.js';

import { digest } from '../../src/shared/json.js';
const signal = new AbortController().signal;
test('E05 reauthorizes portable code without importing source-run state', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'portable-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'new');
  const source =
    "import {defineContract} from 'arsi/contracts';export default {id:'answer',capabilities:{services:['readCandidate'],bindings:{}},contract:defineContract({id:'contract.answer',input_schema:true,output_schema:true}),configSchema:true,async create(){return {async execute(){return 7},async dispose(){}}}}";
  const artifact = await buildPlugin({ files: { 'index.ts': source } }, signal);
  await writePluginPackage(folder, portablePlugin(artifact));
  const manifest = await readFile(join(folder, 'plugin.json'), 'utf8');
  assert.doesNotMatch(
    manifest,
    /experimentId|previousReceipts|accessToken|processId|sourcePath/,
  );
  const runtime = {
    execution: { trust: 'cooperative' as const, minimumIsolation: [] },
    maxAddedBindings: 1,
    workerTimeoutSeconds: 10,
  };
  const grant = { services: ['readCandidate' as const], invoke: [] };
  await assert.rejects(
    loadPluginPackage(folder, { runtime, grant: { services: [], invoke: [] } }),
    /capability/,
  );
  await assert.rejects(
    loadPluginPackage(folder, {
      runtime: {
        ...runtime,
        execution: { trust: 'untrusted', minimumIsolation: [] },
      },
      grant,
    }),
    /isolation|cooperative|untrusted/i,
  );
  const loaded = await loadPluginPackage(folder, { runtime, grant });
  assert.equal(
    digest(loaded.metadata.contract),
    digest(artifact.metadata.contract),
  );
  assert.equal(loaded.sourceDigest, artifact.sourceDigest);
  await writeFile(join(folder, 'source/index.ts'), source + '// tampered');
  await assert.rejects(loadPluginPackage(folder, { runtime, grant }), /digest/);
});
import { wikiFixture } from '../helpers/adaptive-wikiskill.js';
import { judge, protocol } from '../helpers/official-evaluation.js';
import { processRuntime } from '../helpers/adaptive-trust.js';
import { readYaml } from '../../src/shared/yaml.js';
import { object } from '../../src/shared/json.js';
import { stringify } from 'yaml';
test('loads a single plugin in its own experiment without granting permission to evolve it', async (t) => {
  const f = await wikiFixture({
    plugins: [judge([])],
    patch: {
      pluginRuntime: {
        ...processRuntime(),
        bindings: { proposer: { services: [], invoke: [] } },
      },
      evaluationProtocol: protocol(),
    },
  });
  t.after(f.dispose);
  const source =
    "import {proposerContract} from 'arsi/contracts';export default {id:'example.one',contract:proposerContract,configSchema:true,capabilities:{services:[],bindings:{}},async create(){return {async dispose(){},async execute(input:{parent:string}){return {status:'no-change',candidateRef:input.parent,diffRef:null,rationale:'private invocation'}}}}}";
  const artifact = await buildPlugin({ files: { 'index.ts': source } }, signal);
  await writePluginPackage(
    join(f.manager.rootDirectory, 'plugin'),
    portablePlugin(artifact),
  );
  const file = join(f.manager.rootDirectory, 'recipe.yaml');
  const data = await readYaml(file);
  object(data.bindings).proposer = { package: './plugin', config: {} };
  await writeFile(file, stringify(data));
  const result = await f.run();
  assert.equal(result.status, 'succeeded');
  const call = (await f.manager.facts.list('calls')).find(
    (c) => c.bindingId === 'proposer',
  )!;
  assert.equal(object(call.output).rationale, 'private invocation');
  assert.equal(call.pluginArtifactDigest, artifact.digest);
  assert.equal(
    f.manager.options.registry.catalog().plugins.includes('example.one'),
    false,
  );
});

import { pluginExecutor } from '../../src/runtime/services/plugin-execution/executor.js';
test('I03 E05 reject changed package bytes, grants and immutable aliases before importing a test instance', async (t) => {
  const f = await wikiFixture({
    plugins: [judge([])],
    patch: {
      budget: { operations: 1 },
      pluginRuntime: {
        ...processRuntime(),
        bindings: { proposer: { services: [], invoke: [] } },
      },
      evaluationProtocol: protocol(),
    },
  });
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  const source =
    "import {proposerContract} from 'arsi/contracts';export default {id:'external.proposer',contract:proposerContract,configSchema:true,capabilities:{services:[],bindings:{}},async create(){return {async dispose(){},async execute(){throw new Error('unused')}}}}";
  for (const name of ['a', 'b'])
    await writePluginPackage(
      join(root, name),
      portablePlugin(
        await buildPlugin(
          { files: { 'index.ts': source + '//' + name } },
          signal,
        ),
      ),
    );
  const file = join(root, 'recipe.yaml');
  const data = await readYaml(file);
  object(data.bindings).proposer = { package: './a', config: {} };
  await writeFile(file, stringify(data));
  await assert.rejects(f.run(), /budget/i);
  const testWorker = t.mock.method(pluginExecutor, 'test');
  const changed = structuredClone(data);
  object(changed.bindings).proposer = { package: './b', config: {} };
  const elevated = structuredClone(data);
  object(object(object(elevated.pluginRuntime).bindings).proposer).services = [
    'readMeasurement',
  ];
  for (const proposal of [changed, elevated]) {
    await writeFile(file, stringify(proposal));
    await assert.rejects(
      f.manager.run(file, { id: 'test', resume: true }),
      /trust|locked|package/i,
    );
    assert.equal(testWorker.mock.callCount(), 0);
  }
  await writeFile(
    file,
    stringify({
      ...data,
      evolutionScope: { plugins: { immutable: { bindings: ['proposer'] } } },
    }),
  );
  await assert.rejects(f.manager.run(file, { id: 'other' }), /immutable/i);
  assert.equal(testWorker.mock.callCount(), 0);
});
