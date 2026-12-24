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
