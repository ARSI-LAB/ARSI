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
import { Registry } from '../../src/runtime/registry/index.js';
import { proposerDefinition } from '../../src/plugins/proposer-agent/index.js';
import {
  resolvePluginSource,
  privateSource,
} from '../../src/runtime/loaders/plugin-sources.js';
import { createRequire } from 'node:module';
import {
  collectDependencies,
  prepareDependencies,
} from '../../src/runtime/services/plugin-execution/dependencies.js';
import { buildPlugin } from '../../src/runtime/services/plugin-execution/build.js';
import { digest } from '../../src/shared/json.js';
const registry = new Registry();
registry.registerOperation(proposerDefinition);
const id = proposerDefinition.id;
test('modifies only the copied proposer and rejects stale source identity', async () => {
  const identity = registry.identity(id);
  await assert.rejects(resolvePluginSource(id, 'stale'), /identity|matching/);
  const source = await resolvePluginSource(id, identity);
  const original = digest(source.files);
  const copy = privateSource(source, ['src/shared/excerpt.ts']);
  const path = 'internal/src/shared/excerpt.ts';
  assert.match(copy.files[path], /function excerpt/);
  copy.files[path] = "export function excerpt(){return 'private'}";
  copy.files['src/plugins/proposer-agent/service.ts'] =
    "import {excerpt} from '../../../internal/src/shared/excerpt.js';export const createProposerAgent=async()=>({dispose:async()=>{},execute:async()=>({status:'no-change' as const,candidateRef:'parent',diffRef:null,rationale:excerpt()})})";
  const artifact = await buildPlugin(
    {
      files: copy.files,
      npm: { yaml: '2.9.1', ajv: '8.20.0' },
      config: { prompt: 'prompt.md' },
      samples: [
        {
          input: { parent: 'parent', goal: 'test', evidenceRefs: [] },
          output: {
            status: 'no-change',
            candidateRef: 'parent',
            diffRef: null,
            rationale: 'private',
          },
        },
      ],
    },
    new AbortController().signal,
  );
  assert.equal(artifact.metadata.id, id);
  assert.equal(
    digest(artifact.metadata.contract),
    digest(proposerDefinition.contract),
  );
  assert.notEqual(artifact.sourceDigest, original);
  assert.equal(
    digest((await resolvePluginSource(id, identity)).files),
    original,
  );
});
test('denies undeclared dynamic paths, missing resources and unauthorized dependencies', () => {
  for (const code of [
    "import('yaml')",
    'import(process.argv[1])',
    "export * from './missing.js'",
    "import type {X} from 'foreign'",
    "require('x')",
  ]) {
    assert.throws(
      () => collectDependencies({ files: { 'index.ts': code } }),
      /import|dependency/,
    );
  }
  assert.throws(
    () =>
      collectDependencies({
        files: { 'index.ts': '' },
        resources: ['missing.yaml'],
      }),
    /resource/,
  );
});
import { PluginDraft } from '../../src/runtime/evolution/plugin-tools.js';
import { textFile } from '../../src/runtime/evolution/plugin-scaffold.js';
import type {
  FileTreeArtifact,
  JsonObject,
} from '../../src/contracts/index.js';
import {
  mkdtemp,
  writeFile,
  rm,
  symlink,
  realpath,
  readFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
test('E06 only verified copies can retain an implementation identity', async () => {
  const signal = AbortSignal.timeout(30000);
  const contract = proposerDefinition.contract;
  const draft = new PluginDraft({
    id: 'copy',
    grants: {
      edits: { bindings: { proposer: ['modify'] } },
      canExecute: true,
      immutable: [],
    },
    runtime: {
      execution: { trust: 'cooperative', minimumIsolation: [] },
      maxAddedBindings: 0,
      workerTimeoutSeconds: 10,
      npm: { yaml: '2.9.1', ajv: '8.20.0' },
    },
    bindings: { proposer: { plugin: id, config: {} } },
    scope: { plugins: { bindings: { proposer: ['modify'] } } },
    source: async () => resolvePluginSource(id, registry.identity(id)),
    known: () => contract,
    contractFor: () => contract,
  });
  const tree: FileTreeArtifact = { kind: 'file-tree', files: [] };
  async function run(name: string, input: JsonObject) {
    const { edits } = await draft.run(
      name,
      {
        binding: 'proposer',
        draftId: 'copy',
        snapshot: digest(tree),
        ...input,
      },
      tree,
      signal,
    );
    tree.files.push(...(edits ?? []));
  }
  await assert.rejects(
    run('plugin_scaffold', { id: 'other', contract: contract.id }),
    /Replacement denied/,
  );
  await run('plugin_scaffold', {
    id,
    source: true,
    contract: contract.id,
    privateHelpers: ['src/shared/excerpt.ts'],
  });
  const prefix = 'plugins/' + id + '/';
  const change = (path: string, text: string) => {
    const item = tree.files.find((file) => file.path === prefix + path)!;
    item.base64 = textFile(prefix + path, text).base64;
  };
  change(
    'src/plugins/proposer-agent/service.ts',
    "export const createProposerAgent=async()=>({dispose:async()=>{},execute:async()=>({status:'no-change' as const,candidateRef:'parent',diffRef:null,rationale:'new'})})",
  );
  const input = { plugin: id, config: { prompt: 'prompt.md' } };
  await run('plugin_bind', input);
  assert.equal((await draft.capture(tree, signal))[0]?.action, 'modify');
  change('src/shared/excerpt.ts', 'export const modified=true;');
  await assert.rejects(run('plugin_bind', input), /Read-only/);
  await assert.rejects(draft.capture(tree, signal), /Stale/);
});
test('rejects ambiguous source manifests, linked sources and modified source bytes', async (t) => {
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), 'arsi-source-'),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  const identity = registry.identity(id);
  const source = await resolvePluginSource(id, identity);
  const path = join(directory, id + '.json');
  await writeFile(path, JSON.stringify(source));
  await assert.rejects(
    resolvePluginSource(id, identity, [directory]),
    /one matching/,
  );
  await writeFile(
    path,
    JSON.stringify({ ...source, files: { 'index.ts': 'forged' } }),
  );
  await assert.rejects(
    resolvePluginSource(id, identity, [directory]),
    /Invalid source identity/,
  );
  await rm(path);
  await symlink(directory, path, 'junction');
  await assert.rejects(
    resolvePluginSource(id, identity, [directory]),
    /link denied/,
  );
});

test('E04 private offline resolution includes the exact transitive dependency bytes', async (t) => {
  const folder = await mkdtemp(join(await realpath(tmpdir()), 'arsi-deps-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const lock = collectDependencies({
    files: { 'index.ts': "export {default} from 'ajv';" },
    npm: { ajv: '8.20.0' },
  });
  await assert.rejects(
    prepareDependencies(folder, { ...lock, integrity: 'stale' }),
    /integrity/i,
  );
  await prepareDependencies(folder, lock);
  const resolver = createRequire(join(folder, 'plugin.mjs'));
  const direct = await realpath(resolver.resolve('ajv'));
  const nested = await realpath(
    createRequire(direct).resolve('fast-deep-equal'),
  );
  for (const path of [direct, nested]) assert.ok(path.startsWith(folder + sep));
  assert.equal(typeof resolver('ajv').default, 'function');
  const original = createRequire(import.meta.url).resolve('ajv');
  const before = await readFile(original, 'utf8');
  await writeFile(direct, 'private change');
  assert.equal(await readFile(original, 'utf8'), before);
});

import { agentContract } from '../../src/contracts/index.js';
import {
  writePluginPackage,
  portablePlugin,
} from '../../src/runtime/evolution/portable-plugin.js';
import { wikiFixture } from '../helpers/adaptive-wikiskill.js';
import { judge, protocol } from '../helpers/official-evaluation.js';
import { processRuntime } from '../helpers/adaptive-trust.js';
import { readYaml } from '../../src/shared/yaml.js';
import { stringify } from 'yaml';
import { object, string } from '../../src/shared/json.js';
test('a sealed copied proposer uses its private helper in a Runtime call and submits a typed edit', async (t) => {
  const snapshot = await resolvePluginSource(id, registry.identity(id));
  const copied = privateSource(snapshot, ['src/shared/excerpt.ts']);
  copied.files['internal/src/shared/excerpt.ts'] =
    "export function excerpt(text:string,limit:number){return 'Private helper: '+text.slice(0,limit)}";
  copied.files['index.ts'] = copied.files['index.ts']!.replace(
    'services:[],bindings:{}',
    "services:['readEvidence','readCandidate','applicationMetadata','proposeCandidate','invokeAgent'],bindings:{agentRef:'contract.agent'}",
  );
  copied.files['task.md'] = 'Test instruction';
  const config = {
    prompt: 'task.md',
    agentRef: 'agent',
    evidenceView: 'training-summary',
  };
  const signal = AbortSignal.timeout(25000);
  const code = await buildPlugin(
    {
      files: copied.files,
      npm: { yaml: '2.9.1', ajv: '8.20.0' },
      config,
      resources: ['task.md'],
    },
    signal,
  );
  const prompts: string[] = [];
  const fixture = await wikiFixture({
    plugins: [judge([]), proposerDefinition],
    edit: true,
    agent: {
      id: 'wiki.agent',
      contract: agentContract,
      configSchema: { type: 'object' },
      async create() {
        return {
          async dispose() {},
          async execute(input) {
            prompts.push(string(object(input).message));
            return {
              text: JSON.stringify({
                rationale: 'test',
                edits: [{ path: 'SKILL.md', content: 'updated' }],
              }),
            };
          },
        };
      },
    },
    patch: {
      pluginRuntime: {
        ...processRuntime(),
        npm: { yaml: '2.9.1', ajv: '8.20.0' },
        bindings: {
          proposer: {
            services: [
              'readEvidence',
              'readCandidate',
              'applicationMetadata',
              'proposeCandidate',
              'invokeAgent',
            ],
            invoke: ['agent'],
            evidence: 'training-summary',
          },
        },
      },
      evaluationProtocol: protocol(),
    },
  });
  t.after(fixture.dispose);
  const root = fixture.manager.rootDirectory;
  const file = join(root, 'recipe.yaml');
  const recipe = await readYaml(file);
  object(recipe.bindings).proposer = { package: './private-proposer', config };
  await writePluginPackage(
    join(root, 'private-proposer'),
    portablePlugin(code),
  );
  await writeFile(file, stringify(recipe));
  const result = await fixture.run();
  assert.equal(result.status, 'succeeded');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /Private helper/);
  assert.match(prompts[0]!, /Test instruction/);
  assert.ok(fixture.validations > 0);
  const calls = await fixture.manager.facts.list('calls');
  const proposal = object(
    calls.find((c) => c.bindingId === 'proposer')?.output,
  );
  assert.equal(proposal.status, 'created');
  assert.ok(
    calls.some(
      (c) =>
        c.bindingId === '_official' &&
        c.status === 'succeeded' &&
        object(c.input).candidateRef === proposal.candidateRef,
    ),
  );
  const candidate = await fixture.manager.facts.read(
    'candidates',
    string(proposal.candidateRef),
  );
  const tree = object(
    await fixture.manager
      .artifactsFor(string(candidate.experimentId))
      .readJson(string(candidate.artifactRef)),
  );
  assert.ok(Array.isArray(tree.files));
  const skill = object(tree.files.find((f) => object(f).path === 'SKILL.md'));
  assert.equal(
    Buffer.from(string(skill.base64), 'base64').toString(),
    'updated',
  );
});
