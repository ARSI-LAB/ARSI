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
import {
  resolvePluginBindings,
  type BindingNode,
} from '../../src/runtime/evolution/plugin-bindings.js';
import { processRuntime } from '../helpers/adaptive-trust.js';
import { agentContract } from '../../src/contracts/index.js';
const analyzer: BindingNode = {
  binding: 'analyzer',
  contract: { id: 'helper', input_schema: true, output_schema: true },
  plugin: 'a',
  action: 'add',
  config: { agentRef: 'renamed' },
  capabilities: {
    services: ['invokeAgent'],
    bindings: { agentRef: 'contract.agent' },
  },
  grant: { services: ['invokeAgent'], invoke: ['renamed'] },
};
const agent: BindingNode = {
  binding: 'renamed',
  contract: agentContract,
  plugin: 'b',
  action: 'add',
  config: {},
  capabilities: { services: [], bindings: {} },
  grant: { services: [], invoke: [] },
};
test('rechecks dependents and rejects indirect privilege expansion', () => {
  const graph = (nodes: BindingNode[], final = true) =>
    resolvePluginBindings(
      nodes,
      {},
      final ? 'final' : 'draft',
      new Set(['analyzer']),
    );
  assert.equal(graph([analyzer], false).analyzer!.status, 'pending');
  assert.throws(() => graph([analyzer]), /pending/);
  assert.equal(graph([analyzer, agent]).analyzer!.status, 'ready');
  assert.throws(
    () => graph([analyzer, { ...agent, contract: analyzer.contract }]),
    /contract/,
  );
  assert.throws(
    () =>
      graph([
        { ...analyzer, grant: { services: ['invokeAgent'], invoke: [] } },
        agent,
      ]),
    /denied/i,
  );
  assert.throws(
    () =>
      graph([
        analyzer,
        agent,
        { ...agent, plugin: 'unused', binding: 'unused' },
      ]),
    /unused/i,
  );
  assert.throws(
    () =>
      graph([
        analyzer,
        {
          ...agent,
          config: { peer: 'analyzer' },
          grant: { services: ['invoke'], invoke: ['analyzer'] },
          capabilities: { bindings: { peer: 'helper' }, services: ['invoke'] },
        },
      ]),
    /cycle/,
  );
});
import {
  callScope,
  requireService,
} from '../../src/runtime/manager/capabilities.js';
import { RuntimeContext } from '../../src/contracts/index.js';
test('C04 a delegated built-in cannot launch an unapproved model', () => {
  const parent = callScope(new RuntimeContext(), 'caller', {
    services: ['invoke'],
    invoke: ['delegate'],
  });
  const child = callScope(parent, 'delegate', {
    services: ['invokeAgent'],
    invoke: ['model'],
  });
  let modelCalls = 0;
  assert.throws(() => {
    requireService(child, 'invokeAgent', 'model');
    modelCalls++;
  }, /denied/i);
  assert.equal(modelCalls, 0);
});
test('C04 nested authority cannot borrow a built-in candidate write or model invocation', async (t) => {
  let effects = 0;
  const { managerFixture } = await import('../helpers/manager-fixture.js');
  const { join } = await import('node:path');
  const { readFile, writeFile } = await import('node:fs/promises');
  const { parse, stringify } = await import('yaml');
  const f = await managerFixture(
    async (ctx) => {
      await assert.rejects(ctx.invoke('privileged', {}), /denied/i);
      return { ok: true };
    },
    {
      plugins: [
        {
          id: 'business',
          contract: { id: 'business', input_schema: true, output_schema: true },
          configSchema: true,
          async create() {
            return {
              async execute(_, ctx) {
                await ctx.recordCandidate(
                  await ctx.artifacts.putJson({}),
                  null,
                );
                effects++;
                return {};
              },
              async dispose() {},
            };
          },
        },
      ],
      bindings: { privileged: { plugin: 'business', config: {} } },
    },
  );
  t.after(f.dispose);
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  await writeFile(
    path,
    stringify({
      ...parse(await readFile(path, 'utf8')),
      pluginRuntime: {
        ...processRuntime(),
        bindings: {
          driver: { services: ['invoke'], invoke: ['privileged'] },
          privileged: { services: ['proposeCandidate'], invoke: [] },
        },
      },
    }),
  );
  await assert.rejects(f.run(), /Denied proposeCandidate/);
  assert.equal(effects, 0);
  assert.equal((await f.manager.facts.list('candidates')).length, 1);
});
import { resolvePluginGrants } from '../../src/runtime/evolution/plugin-grants.js';
test('E04 freezes transitive dependencies of an immutable binding', () => {
  const input = {
    plugins: { planner: 'business', agent: 'provider', aux: 'logger' },
    dependencies: { planner: ['agent'], agent: ['aux'] },
    scope: { plugins: { immutable: { bindings: ['planner'] } } },
  };
  assert.deepEqual(resolvePluginGrants(input).immutable, [
    'agent',
    'aux',
    'planner',
  ]);
  assert.throws(
    () =>
      resolvePluginGrants({
        ...input,
        scope: {
          plugins: { ...input.scope.plugins, bindings: { aux: ['replace'] } },
        },
      }),
    /immutable.*aux/i,
  );
});
test('E04 release authority bindings stay immutable without recipe scope', () => {
  const input = {
    plugins: { promotion: 'evaluator.gym', driver: 'test.driver' },
    immutableBindings: ['promotion'],
  };
  assert.deepEqual(resolvePluginGrants(input).immutable, ['promotion']);
  assert.throws(
    () =>
      resolvePluginGrants({
        ...input,
        scope: { plugins: { bindings: { promotion: ['replace'] } } },
      }),
    /immutable.*promotion/i,
  );
});

import { PluginDraft } from '../../src/runtime/evolution/plugin-tools.js';
import { buildPlugin } from '../../src/runtime/services/plugin-execution/build.js';
test('E04 a later edit cannot strand a prior addition or introduce a cycle through it', async () => {
  const runtime = {
    execution: { trust: 'cooperative' as const, minimumIsolation: [] },
    workerTimeoutSeconds: 10,
    maxAddedBindings: 1,
    added: { services: ['invoke' as const], invoke: ['B'] },
    bindings: { B: { services: ['invoke' as const], invoke: ['A'] } },
  };
  const build = async (name: string) =>
    buildPlugin(
      {
        files: {
          'index.ts':
            "export default {id:'" +
            name +
            "',contract:{id:'helper',input_schema:true,output_schema:true},capabilities:{bindings:{peer:'helper'},services:['invoke']},configSchema:true,async create(){return {async execute(){return 1},async dispose(){}}}}",
        },
      },
      new AbortController().signal,
    );
  const prior = await build('first');
  const draft = new PluginDraft({
    id: 'second',
    bindings: {
      A: { plugin: 'generated.1', config: { peer: 'B' } },
      B: { plugin: 'old', config: {} },
    },
    grants: {
      edits: { create: true, bindings: { B: ['replace'] } },
      canExecute: true,
      immutable: [],
    },
    runtime,
    scope: { plugins: {} },
    contractFor: () => prior.metadata.contract,
    known: () => prior.metadata.contract,
    parentPlugins: {
      A: {
        ref: 'old',
        digest: prior.digest,
        plugin: 'first',
        action: 'add',
        config: { peer: 'B' },
      },
    },
    readSource: async () => prior,
  });
  await assert.rejects(
    async () => draft.graph([], 'final', new Set(['B'])),
    /unused/i,
  );
  const second = await build('second');
  await assert.rejects(
    async () =>
      draft.graph(
        [
          {
            binding: 'B',
            plugin: 'second',
            action: 'replace',
            config: { peer: 'A' },
            artifact: second,
          },
        ],
        'final',
        new Set(['A']),
      ),
    /cycle/i,
  );
});
