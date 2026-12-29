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

import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  agentContract,
  defineContract,
  type OperationDefinition,
  type JsonObject,
} from '../../src/contracts/index.js';
import { configSchema as operatorSchema } from '../../src/plugins/proposer-operator/schema.js';
import { reflectionDefinition } from '../../src/plugins/reflection-agent/index.js';
import {
  applyParameterEdits,
  selectParameters,
} from '../../src/runtime/evolution/parameters.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';

const parameter = 'parameters/proposer.json';

test('Reflection selects only configured tunable fields within the plugin bounds', () => {
  const config = {
    historyWindow: 5,
    modelRequestTimeoutMs: 100,
    embedding: { similarityThreshold: 0.6 },
  };
  const select = (pointer: string, minimum: number, maximum: number) =>
    selectParameters(operatorSchema, config, {
      [pointer]: { minimum, maximum },
    });
  assert.deepEqual(select('/historyWindow', 0, 8).values, {
    '/historyWindow': 5,
  });
  assert.throws(
    () => select('/modelRequestTimeoutMs', 0, 200),
    /x-rsi-tunable/,
  );
  assert.throws(
    () => select('/embedding/similarityThreshold', 0, 2),
    /within the plugin Schema/,
  );
  assert.throws(() => select('/historyWindow', 0, 4), /Current parameter/);
});

async function runEdit(
  t: TestContext,
  edit: (directory: string, message: string) => Promise<void>,
  strategy?: {
    properties: JsonObject;
    config: JsonObject;
    parameters?: JsonObject;
    targets?: JsonObject;
  },
) {
  const agent: OperationDefinition = {
    id: 'agent.parameter-editor',
    contract: agentContract,
    configSchema: {},
    create: async () => ({
      async execute(raw) {
        const task = object(raw);
        await edit(join(string(task.cwd), 'candidate'), string(task.message));
        return { text: 'Reviewed the strategy settings.' };
      },
      async dispose() {},
    }),
  };
  const operatorFields = object(operatorSchema.properties);
  const target: OperationDefinition = {
    id: 'test.strategy-reader',
    contract: defineContract({
      id: 'contract.strategy-reader',
      input_schema: {},
      output_schema: {},
    }),
    configSchema: {
      type: 'object',
      properties: strategy?.properties ?? {
        prompt: { type: 'string', 'x-rsi-path': 'file' },
        historyWindow: operatorFields.historyWindow!,
        embedding: {
          type: 'object',
          properties: {
            similarityThreshold: object(
              object(operatorFields.embedding).properties,
            ).similarityThreshold!,
          },
        },
      },
    },
    create: async (config) => ({
      execute: async () =>
        strategy
          ? config
          : {
              text: await readFile(string(config.prompt), 'utf8'),
              window: config.historyWindow!,
              threshold: object(config.embedding).similarityThreshold!,
            },
      async dispose() {},
    }),
  };
  const fixture = await managerFixture(async () => ({}), {
    plugins: [agent, target, reflectionDefinition],
    reflection: { configFile: 'reflection.yaml' },
    bindings: {
      editor: { plugin: agent.id, config: {} },
      proposer: {
        plugin: target.id,
        config: strategy?.config ?? { prompt: './guide.md', embedding: {} },
      },
    },
    policy: {
      steps: [
        { id: 'first', type: 'invoke', use: 'proposer' },
        { id: 'next', type: 'invoke', use: 'proposer' },
      ],
      output: {
        before: '${{ steps.first.output }}',
        after: '${{ steps.next.output }}',
      },
    },
  });
  t.after(fixture.dispose);
  const root = fixture.manager.rootDirectory;
  if (!strategy) await writeFile(join(root, 'guide.md'), 'Base guidance');
  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify({
      trigger: strategy
        ? { on: 'before-step', step: 'next', every: 1 }
        : { on: 'after-step', step: 'first', every: 1 },
      targets: strategy
        ? strategy.parameters
          ? { parameters: { proposer: strategy.parameters } }
          : strategy.targets
        : {
            include: { proposer: ['prompt'] },
            parameters: {
              proposer: {
                '/historyWindow': { minimum: 0, maximum: 8 },
                '/embedding/similarityThreshold': {
                  minimum: 0.4,
                  maximum: 0.9,
                },
              },
            },
          },
      implementation: {
        ref: reflectionDefinition.id,
        config: { agentRef: 'editor' },
      },
    }),
  );
  const run = await fixture.run();
  assert.equal(run.status, 'succeeded', JSON.stringify(run));
  const revisions = (await fixture.manager.facts.list('revisions')).filter(
    (r) => r.kind === 'generated',
  );
  return { output: run.output, manager: fixture.manager, revisions };
}

test('Reflection returns invalid numeric edits for correction and the next call uses the accepted prompt and parameters together', async (t) => {
  const messages: string[] = [];
  const { output, manager, revisions } = await runEdit(
    t,
    async (directory, message) => {
      messages.push(message);
      const manifest = JSON.parse(
        await readFile(join(directory, 'manifest.json'), 'utf8'),
      );
      assert.deepEqual(manifest[parameter].fields['/historyWindow'], {
        type: 'integer',
        minimum: 0,
        maximum: 8,
      });
      const values = {
        '/historyWindow': 2,
        '/embedding/similarityThreshold': 0.8,
      };
      if (messages.length === 1) Object.assign(values, { '/notSelected': 1 });
      if (messages.length === 2) values['/historyWindow'] = 1.5;
      if (messages.length === 3)
        values['/embedding/similarityThreshold'] = 0.99;
      await writeFile(
        join(directory, 'resources/proposer/prompt'),
        'Revised guidance',
      );
      await writeFile(join(directory, parameter), JSON.stringify(values));
    },
  );
  assert.deepEqual(output, {
    before: { text: 'Base guidance', window: 5, threshold: 0.6 },
    after: { text: 'Revised guidance', window: 2, threshold: 0.8 },
  });
  assert.equal(messages.length, 4);
  assert.match(messages[1]!, /notSelected/);
  assert.match(messages[2]!, /integer/);
  assert.match(messages[3]!, /0\.9/);
  assert.equal(revisions.length, 1);
  assert.deepEqual(revisions[0]!.changedBindings, ['proposer']);
  await assert.rejects(
    manager.snapshots('reflection').apply(string(revisions[0]!.ref)),
    /binding parameters/,
  );
  assert.equal(
    await readFile(join(manager.rootDirectory, 'guide.md'), 'utf8'),
    'Base guidance',
  );
});

test('a parameter-only revision preserves the prompt and other configured values', async (t) => {
  const { output, revisions } = await runEdit(t, async (directory) => {
    const file = join(directory, parameter);
    const values = object(JSON.parse(await readFile(file, 'utf8')));
    values['/embedding/similarityThreshold'] = 0.7;
    await writeFile(file, JSON.stringify(values));
  });
  assert.equal(revisions.length, 1);
  assert.deepEqual(object(output).after, {
    text: 'Base guidance',
    window: 5,
    threshold: 0.7,
  });
});

test('reformatting the parameter file alone creates no revision', async (t) => {
  const { output, manager, revisions } = await runEdit(t, async (directory) => {
    const file = join(directory, parameter);
    const values = object(JSON.parse(await readFile(file, 'utf8')));
    await writeFile(file, JSON.stringify(values, null, 2));
  });
  const [run] = await manager.facts.list('evolution-runs');
  assert.equal(run?.status, 'no-change');
  assert.deepEqual(revisions, []);
  assert.deepEqual(object(output).after, object(output).before);
});

test('a plugin without resources can tune booleans and enums before its next call', async (t) => {
  const messages: string[] = [];
  const initial = { enabled: false, mode: 'fast', fixed: 'unchanged' };
  const { manager, output, revisions } = await runEdit(
    t,
    async (directory, message) => {
      messages.push(message);
      const manifest = object(
        JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')),
      );
      assert.deepEqual(Object.keys(manifest), [parameter]);
      const fields = object(object(manifest[parameter]).fields);
      assert.deepEqual(fields['/enabled'], { type: 'boolean' });
      const file = join(directory, parameter);
      if (messages.length === 1)
        assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
          '/enabled': false,
          '/mode': 'fast',
        });
      await writeFile(
        file,
        JSON.stringify({
          '/enabled': messages.length === 1 ? 'true' : true,
          '/mode': messages.length === 2 ? 'debug' : 'precise',
        }),
      );
    },
    {
      properties: {
        enabled: { type: 'boolean', 'x-rsi-tunable': true },
        mode: { enum: ['fast', 'precise', 'debug'], 'x-rsi-tunable': true },
        fixed: { type: 'string' },
      },
      config: initial,
      parameters: { '/enabled': {}, '/mode': { enum: ['fast', 'precise'] } },
    },
  );
  assert.equal(messages.length, 3);
  assert.match(messages[1]!, /boolean/);
  assert.match(messages[2]!, /enum|allowed values/);
  assert.deepEqual(output, {
    before: initial,
    after: { ...initial, enabled: true, mode: 'precise' },
  });
  assert.equal(revisions.length, 1);
  assert.deepEqual(revisions[0]!.sourceRoots, []);
  await assert.rejects(
    manager.snapshots('reflection').apply(string(revisions[0]!.ref)),
    /binding parameters/,
  );
});

test('Reflection enforces plugin and target schemas together and keeps paths and containers outside parameter edits', () => {
  const schema = {
    type: 'object',
    properties: {
      label: { type: 'string', pattern: '^[a-z]+$', 'x-rsi-tunable': true },
      batch: { type: 'integer', multipleOf: 2, 'x-rsi-tunable': true },
      path: { type: 'string', 'x-rsi-path': 'file', 'x-rsi-tunable': true },
      agent: {
        type: 'string',
        'x-rsi-binding': 'contract.agent',
        'x-rsi-tunable': true,
      },
      nested: { type: 'object', 'x-rsi-tunable': true },
    },
  };
  const config = {
    label: 'safe',
    batch: 4,
    path: 'guide.md',
    agent: 'editor',
    nested: { fixed: 1 },
  };
  const selected = selectParameters(schema, config, {
    '/label': { pattern: '^s', maxLength: 5 },
    '/batch': { minimum: 2 },
  });
  const edit = (patch: JsonObject) =>
    applyParameterEdits(
      JSON.stringify({ ...selected.values, ...patch }),
      selected,
      structuredClone(config),
    );
  assert.equal(edit({ '/label': 'short', '/batch': 8 }), true);
  for (const value of ['s0', 'other', 'strength'])
    assert.throws(
      () => edit({ '/label': value }),
      /Invalid Reflection parameter edit/,
    );
  assert.throws(() => edit({ '/batch': 3 }), /multiple/);
  for (const pointer of ['/path', '/agent', '/nested', '/absent'])
    assert.throws(
      () => selectParameters(schema, config, { [pointer]: {} }),
      /parameter|tunable/,
    );
});

test('before-step delivers structured configuration on the triggering call and keeps other fields private', async (t) => {
  const initial = {
    rules: { enabled: ['syntax'], fixed: true },
    optional: 'drop',
    private: 7,
  };
  const { manager, output, revisions } = await runEdit(
    t,
    async (directory) => {
      const path = join(directory, parameter);
      assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
        '/rules/enabled': ['syntax'],
        '/optional': 'drop',
      });
      await writeFile(
        path,
        JSON.stringify({
          '/rules/enabled': ['syntax', 'imports'],
          '/settings': { mode: 'strict' },
        }),
      );
    },
    {
      config: initial,
      properties: {
        rules: {
          type: 'object',
          properties: {
            enabled: {
              type: 'array',
              items: { enum: ['syntax', 'imports'] },
              'x-rsi-tunable': true,
            },
            fixed: { type: 'boolean' },
          },
        },
        settings: {
          type: 'object',
          'x-rsi-tunable': true,
          properties: { mode: { type: 'string' } },
        },
        optional: { type: 'string', 'x-rsi-tunable': true },
        private: { type: 'integer' },
      },
    },
  );
  assert.deepEqual(output, {
    before: initial,
    after: {
      rules: { enabled: ['syntax', 'imports'], fixed: true },
      private: 7,
      settings: { mode: 'strict' },
    },
  });
  assert.equal(revisions.length, 1);
  const [run] = await manager.facts.list('evolution-runs');
  assert.equal(run?.status, 'activated');
  const calls = (await manager.facts.list('calls')).filter(
    (c) => c.bindingId === 'proposer',
  );
  assert.equal(calls.length, 2);
  assert.equal(
    calls.filter((c) => c.revisionRef === revisions[0]!.ref).length,
    1,
  );
  await assert.rejects(
    manager.snapshots('reflection').apply(string(revisions[0]!.ref)),
    /binding parameters/,
  );
});

test('an empty default scope skips Reflection without calling the Agent', async (t) => {
  let calls = 0;
  const { manager, output, revisions } = await runEdit(
    t,
    async () => {
      calls++;
    },
    {
      properties: { fixed: { type: 'string' } },
      config: { fixed: 'original' },
    },
  );
  assert.equal(calls, 0);
  assert.deepEqual(revisions, []);
  assert.deepEqual(object(output).before, object(output).after);
  const [run] = await manager.facts.list('evolution-runs');
  assert.equal(run?.status, 'skipped');
  assert.match(string(run?.reason), /no editable configuration/);
});

test('explicit config pointers isolate sibling settings and enforce item constraints before activation', async (t) => {
  const initial = { rules: { enabled: ['syntax'], private: true } };
  const messages: string[] = [];
  const { output, revisions } = await runEdit(
    t,
    async (directory, message) => {
      messages.push(message);
      const path = join(directory, parameter);
      if (messages.length === 1)
        assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
          '/rules/enabled': ['syntax'],
        });
      await writeFile(
        path,
        JSON.stringify({
          '/rules/enabled': [messages.length === 2 ? 'invalid' : 'imports'],
          ...(messages.length === 1 ? { '/rules/private': false } : {}),
        }),
      );
    },
    {
      properties: {
        rules: {
          type: 'object',
          properties: {
            enabled: {
              type: 'array',
              items: { enum: ['syntax', 'imports'] },
              'x-rsi-tunable': true,
            },
            private: { type: 'boolean', 'x-rsi-tunable': true },
          },
        },
      },
      config: initial,
      targets: { config: { proposer: ['/rules/enabled'] } },
    },
  );
  assert.equal(messages.length, 3);
  assert.match(messages[1]!, /rules\/private/);
  assert.match(messages[2]!, /proposer.*rules\/enabled\/0/);
  assert.deepEqual(output, {
    before: initial,
    after: { rules: { enabled: ['imports'], private: true } },
  });
  assert.equal(revisions.length, 1);
});

test('config grants reject overlapping paths, protected descendants and unauthorized defaults', () => {
  const schema = {
    type: 'object',
    properties: {
      options: {
        type: 'object',
        'x-rsi-tunable': true,
        properties: {
          level: { type: 'integer', 'x-rsi-tunable': true },
        },
      },
      sources: {
        type: 'array',
        'x-rsi-tunable': true,
        items: { type: 'string', 'x-rsi-path': 'file' },
      },
      nested: {
        type: 'object',
        'x-rsi-tunable': true,
        properties: {
          agent: { type: 'string', 'x-rsi-binding': 'contract.agent' },
        },
      },
      mode: { type: 'string', 'x-rsi-tunable': true },
      extra: { type: 'object', 'x-rsi-tunable': true },
    },
    if: { properties: { mode: { const: 'expanded' } } },
    then: { properties: { hidden: { default: true } } },
  };
  const config = {
    options: { level: 1 },
    sources: ['base.md'],
    nested: { agent: 'agent' },
    mode: 'base',
    extra: { api_key: 'hidden' },
  };
  for (const path of ['/sources', '/nested', '/extra'])
    assert.throws(
      () => selectParameters(schema, config, {}, [path]),
      /unprotected/,
    );
  assert.throws(
    () =>
      selectParameters(schema, config, { '/options/level': {} }, ['/options']),
    /Overlapping/,
  );
  const selected = selectParameters(schema, config, {}, ['/mode']);
  assert.throws(
    () =>
      applyParameterEdits(
        '{"/mode":"expanded"}',
        selected,
        structuredClone(config),
      ),
    /unauthorized configuration/,
  );
});

test('the third proposal uses the new window and a later binding schema violation preserves it', async (t) => {
  const windows: number[] = [];
  let edits = 0;
  const editor: OperationDefinition = {
    id: 'agent.window-editor',
    contract: agentContract,
    configSchema: {},
    create: async () => ({
      async execute(input) {
        const path = join(string(object(input).cwd), 'candidate', parameter);
        const current = JSON.parse(await readFile(path, 'utf8'));
        assert.deepEqual(current, { '/historyWindow': edits === 0 ? 5 : 10 });
        edits++;
        await writeFile(
          path,
          JSON.stringify({ '/historyWindow': edits === 1 ? 10 : 11 }),
        );
        return { text: 'Expand the history window.' };
      },
      async dispose() {},
    }),
  };
  const reader: OperationDefinition = {
    id: 'test.window-reader',
    contract: defineContract({
      id: 'contract.window-reader',
      input_schema: {},
      output_schema: {},
    }),
    configSchema: {
      type: 'object',
      properties: {
        historyWindow: object(operatorSchema.properties).historyWindow!,
      },
    },
    create: async (config) => ({
      async execute() {
        windows.push(Number(config.historyWindow));
        return { count: windows.length };
      },
      async dispose() {},
    }),
  };
  const fixture = await managerFixture(async () => ({}), {
    plugins: [editor, reader, reflectionDefinition],
    bindings: {
      editor: { plugin: editor.id, config: {} },
      proposer: { plugin: reader.id, config: {} },
    },
    reflection: true,
    policy: {
      defaults: { reflection: { configFile: 'reflection.yaml' } },
      require: {
        driver: { contract: 'contract.test-driver' },
        editor: { contract: agentContract.id },
        proposer: {
          contract: reader.contract.id,
          binding_schema: {
            type: 'object',
            properties: {
              config: {
                type: 'object',
                properties: { historyWindow: { maximum: 10 } },
              },
            },
          },
        },
      },
      steps: [
        {
          type: 'loop',
          id: 'search',
          maxIterations: 6,
          steps: [{ id: 'propose', type: 'invoke', use: 'proposer' }],
        },
      ],
      output: {},
    },
  });
  t.after(fixture.dispose);
  await writeFile(
    join(fixture.manager.rootDirectory, 'reflection.yaml'),
    'trigger: { on: before-step, step: propose, every: 3 }\n',
  );
  const result = await fixture.run();
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(windows, [5, 5, 10, 10, 10, 10]);
  const runs = await fixture.manager.facts.list('evolution-runs');
  assert.equal(edits, 2);
  const history = await fixture.manager.observations.evolution(
    'test',
    'revisions',
  );
  assert.deepEqual(
    history.map((r) => [r.kind, r.triggerOn, r.triggerCount, r.triggerEvery]),
    [
      ['attempt', 'before-step', 6, 3],
      ['generated', 'before-step', 3, 3],
      ['initial', null, null, null],
    ],
  );
  assert.equal(history[1]?.hasConfiguration, true);
  assert.equal(history[1]?.hasResources, false);
  const calls = await fixture.manager.facts.list('calls');
  const third = calls.find(
    (call) => call.path === 'steps/search/iteration-2/propose',
  );
  assert.ok(third);
  assert.equal(third.revisionRef, history[1]?.id);
  assert.deepEqual(history[1]?.firstCalls, [
    { bindingId: 'proposer', callId: third.callId, path: third.path },
  ]);
  assert.equal(
    (await fixture.manager.observations.overview('test')).reflectionEnabled,
    true,
  );
  assert.deepEqual(runs.map((r) => r.status).sort(), ['activated', 'rejected']);
  assert.match(
    string(runs.find((r) => r.status === 'rejected')?.reason),
    /proposer.*historyWindow/,
  );
});
