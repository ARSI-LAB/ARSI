import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  defineContract,
  agentContract,
  memoryContract,
  reflectionContract,
  type JsonObject,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { object } from '../../src/shared/json.js';
import { memoryDefinition } from '../../src/plugins/memory-agent/index.js';
import { reflectionDefinition } from '../../src/plugins/reflection-agent/index.js';
import { managerFixture } from '../helpers/manager-fixture.js';

test('unchanged Memory and Reflection workspaces preserve their active resources and the following Policy step runs', (t) =>
  runResourceEdits(t, false));
test('Memory and Reflection return structural rejection reasons before sealing the Agent call', (t) =>
  runResourceEdits(t, true));

async function runResourceEdits(t: TestContext, correctInvalid: boolean) {
  const attempts = { memory: 0, reflection: 0 };
  const agent: OperationDefinition = {
    id: 'agent.invalid-learning',
    contract: agentContract,
    configSchema: {},
    create: async () => ({
      async execute(raw) {
        const input = object(raw);
        const cwd = String(input.cwd);
        const metadata = JSON.parse(
          await readFile(join(cwd, 'context/input.json'), 'utf8'),
        );
        const path = metadata.editConstraints?.allowedPaths?.[0];
        const role = path ? 'reflection' : 'memory';
        attempts[role]++;
        if (correctInvalid && attempts[role] === 1) {
          if (path) await rm(join(cwd, 'candidate', path));
          else
            await writeFile(join(cwd, 'candidate/note.md'), Buffer.from([0]));
          return { text: 'Submitted changes.' };
        }
        if (correctInvalid) {
          assert.match(
            String(input.message),
            role === 'memory'
              ? /Binary Memory resource: note\.md/
              : /Reflection delete denied.*prompt/,
          );
        }
        return { text: 'No edits needed.' };
      },
      async dispose() {},
    }),
  };
  const target: OperationDefinition = {
    id: 'test.editable',
    contract: defineContract({
      id: 'contract.editable',
      input_schema: {},
      output_schema: {},
    }),
    configSchema: {
      type: 'object',
      properties: { prompt: { type: 'string', 'x-rsi-path': 'file' } },
    },
    create: async () => ({ execute: async () => ({}), async dispose() {} }),
  };
  const snapshots: JsonObject[] = [];
  const f = await managerFixture(
    async (ctx) => {
      snapshots.push(await ctx.facts.read('activations', 'test'));
      return { visited: snapshots.length };
    },
    {
      plugins: [agent, memoryDefinition, reflectionDefinition, target],
      reflection: { configFile: 'reflection.yaml' },
      bindings: {
        agent: { plugin: agent.id, config: {} },
        editable: { plugin: target.id, config: { prompt: './guidance.md' } },
      },
      policy: {
        defaults: {
          memory: { configFile: 'memory.yaml' },
        },
        steps: [
          { id: 'work', type: 'invoke', use: 'driver' },
          { id: 'after', type: 'invoke', use: 'driver' },
        ],
        output: '${{ steps.after.output }}',
      },
    },
  );
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  await mkdir(join(root, 'seed'));
  await writeFile(join(root, 'seed/note.md'), 'Keep this observation.');
  await writeFile(join(root, 'guidance.md'), 'Original guidance');
  const trigger = { on: 'after-step', step: 'work' };
  for (const [file, definition, fields] of [
    ['memory.yaml', memoryDefinition.id, { directory: './seed' }],
    [
      'reflection.yaml',
      reflectionDefinition.id,
      { targets: { include: { editable: ['prompt'] } } },
    ],
  ] as const) {
    await writeFile(
      join(root, file),
      JSON.stringify({
        trigger,
        ...fields,
        implementation: { ref: definition, config: { agentRef: 'agent' } },
      }),
    );
  }
  const result = await f.run();
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(result.output, { visited: 2 });
  assert.deepEqual(
    attempts,
    correctInvalid
      ? { memory: 2, reflection: 2 }
      : { memory: 1, reflection: 1 },
  );
  const runs = await f.manager.facts.list('evolution-runs');
  assert.deepEqual(runs.map((r) => r.kind).sort(), ['memory', 'reflection']);
  for (const r of runs) {
    assert.equal(r.status, 'no-change');
  }
  const calls = await f.manager.facts.list('calls');
  for (const binding of ['_memory', '_reflection']) {
    const parent = calls.find((c) => c.bindingId === binding)!;
    const attempts = calls.filter(
      (c) => c.bindingId === 'agent' && c.parentCallId === parent.callId,
    );
    assert.deepEqual(
      attempts.map((c) => c.status),
      ['succeeded'],
    );
  }
  assert.ok(object(snapshots[0]?.memory).ref);
  assert.deepEqual(snapshots[1]?.memory, snapshots[0]?.memory);
  const revisions = await f.manager.facts.list('revisions');
  assert.deepEqual(
    revisions.map((r) => r.kind),
    ['initial'],
  );
  assert.equal(snapshots[1]?.reflectionRevisionRef, revisions[0]?.ref);
  assert.equal(
    await readFile(join(root, 'guidance.md'), 'utf8'),
    'Original guidance',
  );
}

test('Reflection repairs a blocked directory and an unportable name before exporting a dotfile edit', async (t) => {
  const messages: string[] = [];
  const agent: OperationDefinition = {
    id: 'agent.directory-editor',
    contract: agentContract,
    configSchema: {},
    create: async () => ({
      async execute(input) {
        const task = object(input);
        messages.push(String(task.message));
        const directory = join(
          String(task.cwd),
          'candidate/resources/editable/guidance',
        );
        if (messages.length === 1)
          await writeFile(
            join(directory, 'sub'),
            'Blocks the selected directory',
          );
        else if (messages.length === 2)
          await writeFile(join(directory, 'dist'), 'Reserved export path');
        else if (messages.length === 3)
          await writeFile(join(directory, 'package.json'), '{}');
        else
          await writeFile(
            join(directory, '.settings', '.instructions'),
            'Updated',
          );
        return { text: 'Updated guidance.' };
      },
      async dispose() {},
    }),
  };
  const target: OperationDefinition = {
    id: 'test.directory-target',
    contract: defineContract({
      id: 'contract.directory-target',
      input_schema: {},
      output_schema: {},
    }),
    configSchema: {
      type: 'object',
      properties: {
        guidance: { type: 'string', 'x-rsi-path': 'directory' },
        nested: { type: 'string', 'x-rsi-path': 'directory' },
      },
    },
    create: async () => ({ execute: async () => ({}), async dispose() {} }),
  };
  const fixture = await managerFixture(async () => ({}), {
    plugins: [agent, reflectionDefinition, target],
    reflection: { configFile: 'reflection.yaml' },
    bindings: {
      editor: { plugin: agent.id, config: {} },
      editable: {
        plugin: target.id,
        config: { guidance: './guide', nested: './guide/sub/empty' },
      },
    },
    policy: {
      steps: [{ id: 'work', type: 'invoke', use: 'driver' }],
      output: '${{ steps.work.output }}',
    },
  });
  t.after(fixture.dispose);
  const root = fixture.manager.rootDirectory;
  await mkdir(join(root, 'guide/sub/empty'), { recursive: true });
  await mkdir(join(root, 'guide/.settings'));
  await writeFile(join(root, 'guide/.settings/.instructions'), 'Original');
  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify({
      trigger: { on: 'after-step', step: 'work' },
      targets: { include: { editable: ['guidance', 'nested'] } },
      implementation: {
        ref: reflectionDefinition.id,
        config: { agentRef: 'editor' },
      },
    }),
  );
  await fixture.run();
  const [run] = await fixture.manager.facts.list('evolution-runs');
  assert.equal(run?.status, 'activated', String(run?.reason));
  assert.equal(messages.length, 4);
  assert.match(messages[1]!, /directory.*sub\/empty/);
  assert.match(messages[2]!, /Unsafe resource entry dist/);
  assert.match(messages[3]!, /project directory.*package\.json/i);
  const revision = (await fixture.manager.facts.list('revisions')).find(
    (r) => r.kind === 'generated',
  );
  assert.ok(revision);
  await fixture.manager.reflection().apply(String(revision.ref));
  assert.equal(
    await readFile(join(root, 'guide/.settings/.instructions'), 'utf8'),
    'Updated',
  );
});

function recordTriggers(order: string[]) {
  const memory: OperationDefinition = {
    id: 'memory.test',
    contract: memoryContract,
    configSchema: {},
    create: async () => ({
      async execute(input) {
        order.push('memory');
        return {
          status: 'no-change',
          resourceRef: object(input).resourceRef!,
          changeRef: null,
          reason: 'unchanged',
        };
      },
      async dispose() {},
    }),
  };
  const reflection: OperationDefinition = {
    id: 'reflection.test',
    contract: reflectionContract,
    configSchema: {},
    create: async () => ({
      async execute() {
        order.push('reflection');
        return { status: 'no-change', proposal: null, reason: 'unchanged' };
      },
      async dispose() {},
    }),
  };
  return { memory, reflection };
}

test('independent trigger counters survive a failure between Memory and Reflection on the same boundary', async (t) => {
  const order: string[] = [];
  const { memory, reflection } = recordTriggers(order);
  const target: OperationDefinition = {
    id: 'test.editable',
    contract: defineContract({
      id: 'contract.editable',
      input_schema: {},
      output_schema: {},
    }),
    configSchema: {
      type: 'object',
      properties: { prompt: { type: 'string', 'x-rsi-path': 'file' } },
    },
    create: async () => ({
      execute: async () => ({}),
      dispose: async () => {},
    }),
  };
  const fixture = await managerFixture(async () => ({}), {
    plugins: [memory, reflection, target],
    reflection: { configFile: 'reflection.yaml' },
    bindings: {
      editable: { plugin: target.id, config: { prompt: './guidance.md' } },
    },
    policy: {
      defaults: {
        memory: { configFile: 'memory.yaml' },
      },
      steps: [
        {
          id: 'train',
          type: 'loop',
          maxIterations: 4,
          steps: [{ id: 'work', type: 'invoke', use: 'driver' }],
        },
      ],
      output: {},
    },
  });
  t.after(() => fixture.dispose());
  const { manager } = fixture;
  await writeFile(
    join(manager.rootDirectory, 'guidance.md'),
    'Current guidance',
  );
  await writeFile(
    join(manager.rootDirectory, 'memory.yaml'),
    JSON.stringify({
      trigger: { every: 2 },
      implementation: { ref: memory.id },
    }),
  );
  await writeFile(
    join(manager.rootDirectory, 'reflection.yaml'),
    JSON.stringify({
      targets: { include: { editable: ['prompt'] } },
      implementation: { ref: reflection.id },
    }),
  );
  const write = manager.records('test').write.bind(manager.records('test'));
  manager.records('test').write = async (collection, id, value) => {
    if (
      collection === 'evolution-runs' &&
      value.kind === 'reflection' &&
      value.status === 'started' &&
      order.includes('memory')
    )
      throw new Error('interrupted after Memory finished');
    return write(collection, id, value);
  };
  await assert.rejects(fixture.run(), /interrupted after Memory finished/);
  assert.deepEqual(order, ['reflection', 'memory']);
  manager.records('test').write = write;
  await manager.run(join(manager.rootDirectory, 'recipe.yaml'), {
    id: 'test',
    resume: true,
  });
  assert.deepEqual(order, [
    'reflection',
    'memory',
    'reflection',
    'reflection',
    'memory',
    'reflection',
  ]);
  for (const kind of ['memory', 'reflection'])
    assert.equal(
      (await manager.facts.read('policy-trigger-checkpoints', 'test.' + kind))
        .hits,
      4,
    );
});

test('loop defaults and explicit rules agree across continue, break and multiple root loops', async (t) => {
  const run = async (memoryRule?: JsonObject, reflectionRule?: JsonObject) => {
    const order: string[] = [];
    const { memory, reflection } = recordTriggers(order);
    const f = await managerFixture(async () => ({}), {
      plugins: [memory, reflection],
      budget: { operations: 50 },
      reflection: { configFile: 'reflection.yaml' },
      policy: {
        defaults: { memory: { configFile: 'memory.yaml' } },
        steps: [
          {
            id: 'prepare',
            type: 'loop',
            maxIterations: 1,
            steps: [{ id: 'warm', type: 'invoke', use: 'driver' }],
          },
          {
            id: 'search',
            type: 'loop',
            maxIterations: 6,
            steps: [
              { id: 'propose', type: 'invoke', use: 'driver' },
              {
                id: 'skip',
                type: 'if',
                if: '${{ loop.index == 1 }}',
                then: {
                  steps: [{ id: 'next', type: 'control', control: 'continue' }],
                },
              },
              { id: 'select', type: 'invoke', use: 'driver' },
              {
                id: 'done',
                type: 'if',
                if: '${{ loop.index == 2 }}',
                then: {
                  steps: [{ id: 'stop', type: 'control', control: 'break' }],
                },
              },
            ],
          },
        ],
        output: {},
      },
    });
    t.after(f.dispose);
    await writeFile(
      join(f.manager.rootDirectory, 'memory.yaml'),
      JSON.stringify({
        trigger: memoryRule,
        implementation: { ref: memory.id },
      }),
    );
    await writeFile(
      join(f.manager.rootDirectory, 'reflection.yaml'),
      JSON.stringify({
        trigger: reflectionRule,
        targets: { policy: true },
        implementation: { ref: reflection.id },
      }),
    );
    await f.run();
    const runs = await f.manager.facts.list('evolution-runs');
    assert.ok(
      runs.every((r) => r.status === 'no-change'),
      JSON.stringify(runs.map((r) => r.reason)),
    );
    const visits = (kind: string) =>
      runs
        .filter((r) => r.kind === kind)
        .sort((a, b) => Number(a.triggerCount) - Number(b.triggerCount))
        .map((r) => [r.triggerCount, r.triggerPath]);
    return {
      order,
      memory: visits('memory'),
      reflection: visits('reflection'),
    };
  };
  const defaults = await run();
  const explicit = { on: 'loop', every: 1 };
  assert.deepEqual(await run(explicit, explicit), defaults);
  const visits = [
    [1, 'steps/prepare/iteration-0'],
    [2, 'steps/search/iteration-0'],
    [3, 'steps/search/iteration-1'],
    [4, 'steps/search/iteration-2'],
  ];
  assert.deepEqual(defaults, {
    order: visits.flatMap(() => ['memory', 'reflection']),
    memory: visits,
    reflection: visits,
  });
  assert.deepEqual(await run(undefined, { every: 2 }), {
    order: ['memory', 'memory', 'reflection', 'memory', 'memory', 'reflection'],
    memory: visits,
    reflection: [visits[1], visits[3]],
  });
  assert.deepEqual(
    (await run(undefined, { on: 'after-step', step: 'select' })).reflection,
    [
      [1, 'steps/search/iteration-0/select'],
      [2, 'steps/search/iteration-2/select'],
    ],
  );
  assert.deepEqual(
    (await run(undefined, { on: 'after-step', step: 'search' })).reflection,
    [[1, 'steps/search']],
  );
});

test('step triggers and loop cadence select their serial boundaries', async (t) => {
  const call = { id: 'work', type: 'invoke', use: 'driver' };
  const loop = { id: 'train', type: 'loop', maxIterations: 2, steps: [call] };
  const scenarios: {
    name: string;
    trigger?: JsonObject;
    steps: JsonObject[];
    expected: string[];
  }[] = [
    {
      name: 'after the whole loop',
      trigger: { on: 'after-step', step: 'train' },
      steps: [loop],
      expected: ['steps/train'],
    },
    {
      name: 'after-step',
      trigger: { on: 'after-step', step: 'work' },
      steps: [loop],
      expected: [
        'steps/train/iteration-0/work',
        'steps/train/iteration-1/work',
      ],
    },
    {
      name: 'before the second call',
      trigger: { on: 'before-step', step: 'work', every: 2 },
      steps: [loop],
      expected: ['steps/train/iteration-1/work'],
    },
    {
      name: 'loop counts across top-level loops',
      trigger: { on: 'loop', every: 2 },
      steps: [
        { ...structuredClone(loop), id: 'prepare', maxIterations: 1 },
        loop,
      ],
      expected: ['steps/train/iteration-0'],
    },
    {
      name: 'only a branch contains a loop',
      steps: [{ id: 'branch', type: 'if', if: true, then: { steps: [loop] } }],
      expected: ['steps'],
    },
    {
      name: 'zero iterations',
      steps: [{ ...loop, while: false }],
      expected: [],
    },
    {
      name: 'loopless below frequency',
      trigger: { every: 2 },
      steps: [call],
      expected: [],
    },
    { name: 'loopless default', steps: [call], expected: ['steps'] },
  ];
  for (const { name, trigger, steps, expected } of scenarios)
    await t.test(name, async (t) => {
      const generator: OperationDefinition = {
        id: 'test.memory',
        contract: memoryContract,
        configSchema: {},
        create: async () => ({
          execute: async (input) => ({
            status: 'no-change',
            resourceRef: object(input).resourceRef!,
            changeRef: null,
            reason: 'unchanged',
          }),
          dispose: async () => {},
        }),
      };
      const f = await managerFixture(async () => ({}), {
        plugins: [generator],
        policy: {
          defaults: {
            memory: { configFile: 'memory.yaml' },
            reflection: false,
          },
          steps,
          output: {},
        },
      });
      t.after(() => f.dispose());
      await writeFile(
        join(f.manager.rootDirectory, 'memory.yaml'),
        JSON.stringify({ trigger, implementation: { ref: generator.id } }),
      );
      await f.run();
      const runs = await f.manager.facts.list('evolution-runs');
      assert.deepEqual(runs.map((r) => r.triggerPath).sort(), expected);
      assert.ok(runs.every((r) => r.status === 'no-change'));
    });
});
