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

import { restrictDerivedObservations } from '../../src/runtime/evolution/provenance.js';
import { runCommand } from '../../src/entries/cli/commands.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  RuntimeContext,
  OperationRejectedError,
  agentContract,
  gridProposerContract,
  type OperationDefinition,
  type JsonObject,
} from '../../src/contracts/index.js';
import { reflectionDefinition } from '../../src/plugins/reflection-agent/index.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { registerMemory } from '../helpers/memory-agent.js';
import { Policy } from '../../src/runtime/policy/policy.js';
import { assertRetryShape } from '../../src/runtime/manager/retry.js';

const trust = {
  trust: 'cooperative' as const,
};
const source = `import {definePolicy} from 'arsi/policy';
export default definePolicy({
 id:'policy.example',require:{driver:'contract.test-driver',editor:'contract.agent'},
 checkpoints:['after-propose'],stateSchema:{type:'object',properties:{pending:{type:'object'}},required:['pending']},
 outputSchema:{type:'object'},
 async run(ctx){
  if(!ctx.resume){
   const candidate=await ctx.invoke('driver',{action:'propose'});
   return ctx.checkpoint('after-propose',{pending:candidate});
  }
  const pending=ctx.resume.state.pending;
  return await ctx.invoke('driver',{action:'evaluate',candidate:pending});
 }
});`;
const recipe: JsonObject = {
  schemaVersion: 'rsi.recipe/v1',
  id: 'test',
  application: { plugin: 'test.application' },
  watchdog: false,
  policy: { file: './policy.ts' },
  policyExecution: trust,
  bindings: {
    driver: { plugin: 'test.driver' },
    editor: { plugin: 'agent.editor' },
  },
};
const reflectionRecipe = { ...recipe, memory: false };
function editor(edit: (cwd: string) => Promise<void>): OperationDefinition {
  return {
    id: 'agent.editor',
    contract: agentContract,
    configSchema: {},
    create: async () => ({
      async execute(value, ctx) {
        const { cwd, message, capture } = object(value);
        assert.deepEqual(capture, ['candidate']);
        const guide = 'candidate/policy/typescript-policy.md';
        assert.ok(string(message).includes(guide));
        assert.equal(
          await readFile(join(string(cwd), guide), 'utf8'),
          await readFile('skills/arsi/references/typescript-policy.md', 'utf8'),
        );
        const metadata = JSON.parse(
          await readFile(join(string(cwd), 'context/input.json'), 'utf8'),
        );
        assert.deepEqual(metadata.editConstraints.allowedPaths, [
          'policy/policy.ts',
        ]);
        const inspect = JSON.parse(
          await readFile(
            join(string(cwd), 'candidate/policy/inspect.json'),
            'utf8',
          ),
        );
        assert.equal(inspect.guide, guide);
        assert.equal(inspect.boundary.checkpoint, 'after-propose');
        assert.equal(inspect.contracts.driver.input.type, 'object');
        await edit(join(string(cwd), 'candidate', 'policy'));
        assert.deepEqual(await ctx.callAgentTool('policy_validate', {}), {
          valid: true,
        });
        const diff = object(await ctx.callAgentTool('policy_diff', {}));
        assert.deepEqual(diff.changedFiles, ['policy/policy.ts']);
        assert.deepEqual(diff.strategyChanges, [
          { path: 'policy.ts', action: 'changed' },
        ]);
        return { text: 'Repair pending candidate before evaluation.' };
      },
      async dispose() {},
    }),
  };
}
test('Reflection replaces TS between proposal and evaluation in one experiment', async (t) => {
  const inferred = `import {definePolicy, type JsonValue} from 'arsi/policy';
function candidate(value: JsonValue) {
  if (!value || Array.isArray(value) || typeof value !== 'object' || typeof value.label !== 'string')
    throw new Error('Invalid candidate');
  return {label:value.label};
}
export default definePolicy({
 id:'policy.example',require:{driver:'contract.test-driver',editor:'contract.agent'},
 async run(ctx,state?:{pending:{label:string}}){
  if(!state) {
    const pending=candidate(await ctx.invoke('driver',{action:'propose'}));
    return ctx.checkpoint('after-propose',{pending});
  }
  const pending=state.pending;
  return candidate(await ctx.invoke('driver',{action:'evaluate',candidate:pending}));
 }
});`;
  const calls: string[] = [];
  let interrupted = false;
  const f = await managerFixture(
    async () => {
      if (calls.length === 2 && !interrupted) {
        interrupted = true;
        throw new Error('interrupt evaluation');
      }
      calls.push('call');
      return { label: 'C' + (calls.length + 4) };
    },
    {
      plugins: [
        reflectionDefinition,
        editor(async (path) => {
          const file = join(path, 'policy.ts');
          assert.equal(await readFile(file, 'utf8'), inferred);
          await writeFile(
            file,
            inferred.replace(
              'const pending=state.pending;',
              `const pending=await ctx.invoke('driver',{action:'repair',candidate:state.pending});`,
            ),
          );
        }),
      ],
    },
  );
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  await writeFile(join(root, 'policy.ts'), inferred);
  await writeFile(
    join(root, 'recipe.yaml'),
    JSON.stringify({
      ...reflectionRecipe,
      reflection: { configFile: './reflection.yaml' },
    }),
  );
  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify({
      implementation: { config: { agentRef: 'editor' } },
      trigger: { on: 'after-step', step: 'after-propose', every: 1 },
      evidence: { includeBindings: ['driver'] },
      targets: { policy: true },
    }),
  );
  await assert.rejects(f.run(), /interrupt evaluation/);
  const failure = await f.manager.observations.overview('test');
  const interruptedCall = (
    await f.manager.observations.calls('test')
  ).items.find(
    (item) => item.bindingId === 'driver' && item.status === 'failed',
  );
  assert.ok(interruptedCall);
  assert.deepEqual(failure.failedCall, {
    callId: interruptedCall.callId,
    attemptId: interruptedCall.attemptId,
  });
  assert.equal(await readFile(join(root, 'policy.ts'), 'utf8'), inferred);
  await unlink(join(root, 'policy.ts'));
  const result = await f.manager.run(join(root, 'recipe.yaml'), {
    id: 'test',
    resume: true,
  });
  const runs = await f.manager.facts.list('evolution-runs');
  assert.deepEqual(
    runs.map((r) => r.status),
    ['activated'],
    JSON.stringify(runs.map((r) => r.reason)),
  );
  const managed = await f.manager.facts.list('calls');
  assert.equal(
    managed.filter((v) => v.pluginId === 'reflection.agent').length,
    1,
  );
  assert.equal(managed.filter((v) => v.pluginId === 'agent.editor').length, 1);
  const revisionRef = string(runs[0]!.reflectionRevisionRef);
  const revision = await f.manager
    .records('test')
    .read('revisions', revisionRef);
  assert.match(
    string(object(object(revision.strategy).body).source),
    /action:'repair'/,
  );
  const receipts = (await f.manager.facts.list('calls')).filter(
    (v) => v.bindingId === 'driver',
  );
  assert.deepEqual(
    receipts.map((v) => v.input),
    [
      { action: 'propose' },
      { action: 'repair', candidate: { label: 'C5' } },
      { action: 'evaluate', candidate: { label: 'C6' } },
    ],
  );
  assert.deepEqual(result.output, { label: 'C7' });
  assert.equal(
    (await f.manager.observations.overview('test')).failedCall,
    undefined,
  );
  assert.equal(calls.length, 3);
  for (const ref of [undefined, revisionRef]) {
    const graph = await f.manager.observations.policyStructure('test', ref);
    assert.equal(graph.source.snapshot, ref ? 'revision' : 'initial');
    assert.equal(graph.source.policyId, 'policy.example');
    assert.equal(graph.availability.overall, 'unavailable');
    assert.equal(graph.diagnostics[0]?.category, 'unsupported-source');
    assert.match(graph.diagnostics[0]!.message, /TypeScript/);
    assert.doesNotMatch(JSON.stringify(graph), /definePolicy/);
  }
  const folder = join(root, 'export');
  await f.manager.exportStrategy(revisionRef, folder);
  const imported = await Recipe.fromJSON(
    { ...reflectionRecipe, policy: { package: folder } },
    f.manager.options.registry,
    { sourcePath: join(root, 'recipe.yaml') },
  );
  assert.equal(imported.policy.implementation.kind, 'typescript');
  assert.match(imported.policy.implementation.source, /action:'repair'/);
});
for (const scenario of [
  'unchanged',
  'unauthorized edit',
  'guide edit',
  'initial execution failure',
  'invalid TypeScript',
  'incompatible source',
] as const) {
  test('TS Reflection keeps the current strategy on ' + scenario, async (t) => {
    const f = await managerFixture(async () => ({ label: 'original' }), {
      plugins: [
        reflectionDefinition,
        {
          id: 'agent.editor',
          contract: agentContract,
          configSchema: {},
          create: async () => ({
            async execute(raw, ctx) {
              const policyDir = join(
                string(object(raw).cwd),
                'candidate',
                'policy',
              );
              if (scenario === 'unauthorized edit')
                await writeFile(join(policyDir, 'inspect.json'), '{}');
              if (scenario === 'guide edit')
                await writeFile(
                  join(policyDir, 'typescript-policy.md'),
                  'tampered',
                );
              if (
                scenario === 'initial execution failure' ||
                scenario === 'invalid TypeScript' ||
                scenario === 'incompatible source'
              ) {
                await writeFile(
                  join(policyDir, 'policy.ts'),
                  scenario === 'invalid TypeScript'
                    ? 'export default {'
                    : scenario === 'initial execution failure'
                      ? source.replace(
                          'const pending=ctx.resume.state.pending;',
                          `if (ctx.resume.state.pending) throw new Error('private checkpoint value'); const pending=ctx.resume.state.pending;`,
                        )
                      : source.replace('policy.example', 'policy.incompatible'),
                );
                for (const tool of ['policy_validate', 'policy_diff']) {
                  const preview = object(await ctx.callAgentTool(tool, {}));
                  assert.equal(preview.valid, false);
                  assert.ok(preview.reason);
                  if (scenario === 'initial execution failure') {
                    assert.match(
                      string(preview.reason),
                      /before its first dispatch/,
                    );
                    assert.doesNotMatch(
                      string(preview.reason),
                      /private checkpoint value/,
                    );
                  }
                }
              }
              return { text: scenario };
            },
            async dispose() {},
          }),
        },
      ],
    });
    t.after(f.dispose);
    const root = f.manager.rootDirectory;
    await writeFile(join(root, 'policy.ts'), source);
    await writeFile(
      join(root, 'recipe.yaml'),
      JSON.stringify({
        ...reflectionRecipe,
        reflection: { configFile: './reflection.yaml' },
      }),
    );
    await writeFile(
      join(root, 'reflection.yaml'),
      JSON.stringify({
        implementation: { config: { agentRef: 'editor' } },
        trigger: { on: 'after-step', step: 'after-propose', every: 1 },
        targets: { policy: true },
      }),
    );
    const result = await f.run();
    assert.deepEqual(result.output, { label: 'original' });
    const [run] = await f.manager.facts.list('evolution-runs');
    assert.equal(
      run?.status,
      scenario === 'unchanged' ? 'no-change' : 'rejected',
      String(run?.reason),
    );
    const calls = await f.manager.facts.list('calls');
    assert.equal(calls.filter((c) => c.pluginId === 'agent.editor').length, 1);
    assert.deepEqual(
      calls
        .filter((c) => c.bindingId === 'driver')
        .map((c) => object(c.input).action),
      ['propose', 'evaluate'],
    );
  });
}

test('TS checkpoints can trigger evolution but cannot filter evidence by step', async (t) => {
  const f = await managerFixture(async () => ({}), {
    plugins: [reflectionDefinition, editor(async () => {})],
  });
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  await writeFile(join(root, 'policy.ts'), source);
  await writeFile(
    join(root, 'config.yaml'),
    'trigger: { on: after-step, step: after-propose }\n',
  );
  const loaded = await Recipe.fromJSON(
    { ...reflectionRecipe, reflection: { configFile: './config.yaml' } },
    f.manager.options.registry,
    { sourcePath: join(root, 'recipe.yaml') },
  );
  assert.deepEqual(loaded.reflection?.trigger, {
    on: 'after-step',
    step: 'after-propose',
    every: 3,
  });
  for (const [kind, prefix] of [
    ['reflection', 'include'],
    ['memory', 'exclude'],
  ] as const) {
    await writeFile(
      join(root, 'config.yaml'),
      JSON.stringify({
        trigger: { on: 'after-step', step: 'after-propose' },
        evidence: { [prefix + 'Steps']: ['after-propose'] },
      }),
    );
    await assert.rejects(
      Recipe.fromJSON(
        { ...reflectionRecipe, [kind]: { configFile: './config.yaml' } },
        f.manager.options.registry,
        { sourcePath: join(root, 'recipe.yaml') },
      ),
      new RegExp(
        `${kind}\\.evidence\\.${prefix}Steps.*TypeScript.*${prefix}Bindings`,
      ),
    );
  }
});

test('grid calls use the typed cursor contract and reject Recipe settings before launch', () => {
  const compile = (typescript: string) =>
    new Policy(
      { typescript },
      { contracts: { contract: () => gridProposerContract } },
    );
  const grid = `import { definePolicy } from 'arsi/policy';
export default definePolicy({
  id: 'policy.grid', require: { grid: 'contract.proposer-grid' },
  async run(ctx) {
    const parent = ctx.application.initialCandidate;
    const point = await ctx.invoke('grid', { parent, cursor: 0 });
    return { ref: point.status === 'candidate' ? point.candidateRef : parent };
  },
});`;
  compile(grid);
  for (const extra of ["path: 'tuning.json'", 'searchSpace: []'])
    assert.throws(
      () => compile(grid.replace('cursor: 0', 'cursor: 0, ' + extra)),
      /path|searchSpace/,
    );
  assert.throws(
    () => compile(grid.replace("=== 'candidate'", "=== 'exhausted'")),
    /candidateRef/,
  );
});

test('an exhausted grid cannot repeat the same checkpoint without progress', async () => {
  const typescript = `import { definePolicy } from 'arsi/policy';
export default definePolicy({
  id: 'policy.grid', require: { grid: 'contract.proposer-grid' },
  async run(ctx, state?: {cursor: number, done: boolean}) {
    if (!state) return ctx.checkpoint({cursor: 4, done: false});
    if (state.done) return {reached: false};
    const point = await ctx.invoke('grid', {
      parent: ctx.application.initialCandidate, cursor: state.cursor,
    });
    if (point.status === 'exhausted') return ctx.checkpoint(state);
    return {reached: true};
  },
});`;
  let calls = 0;
  function run(source: string) {
    const policy = new Policy(
      { typescript: source },
      { contracts: { contract: () => gridProposerContract } },
    );
    return policy.execute({
      policyExecution: trust,
      application: { initialCandidate: 'base' },
      context: new RuntimeContext().extend({
        signal: new AbortController().signal,
      }),
      async invoke() {
        assert.equal(++calls, 1, 'the exhausted cursor was requested again');
        return { status: 'exhausted', nextCursor: 4, totalCandidates: 4 };
      },
      async checkpoint() {},
    });
  }
  await assert.rejects(run(typescript), /unchanged checkpoint.*exhausted/);
  calls = 0;
  assert.deepEqual(
    await run(
      typescript.replace(
        'ctx.checkpoint(state)',
        'ctx.checkpoint({...state, done: true})',
      ),
    ),
    { reached: false },
  );
});

test('an unrelated contract can poll across unchanged checkpoints', async () => {
  const contract = {
    id: 'contract.poll',
    input_schema: true,
    output_schema: true,
  };
  const policy = new Policy(
    {
      typescript: `import {definePolicy} from 'arsi/policy';
export default definePolicy({
  id: 'policy.poll', require: { poll: 'contract.poll' },
  async run(ctx, state?: { waiting: boolean }) {
    if (!state) return ctx.checkpoint({waiting:true});
    const value = await ctx.invoke('poll', {});
    if (value && typeof value === 'object' && !Array.isArray(value) && value.status === 'ready')
      return {ready:true};
    return ctx.checkpoint(state);
  },
});`,
    },
    { contracts: { contract: () => contract } },
  );
  let calls = 0;
  const result = await policy.execute({
    policyExecution: trust,
    application: { initialCandidate: 'original' },
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
    }),
    async invoke() {
      return { status: ++calls === 1 ? 'exhausted' : 'ready' };
    },
    async checkpoint() {},
  });
  assert.deepEqual(result, { ready: true });
  assert.equal(calls, 2);
});

test('an older TS snapshot retains its implicit Memory opt-out across retry and revision', async (t) => {
  const f = await managerFixture(async () => ({}), {
    plugins: [editor(async () => {})],
  });
  t.after(f.dispose);
  const contracts = f.manager.options.registry;
  const fresh = () => new Policy({ typescript: source }, { contracts });
  const snapshot = fresh().toJSON();
  snapshot.defaults = { memory: false };
  const restored = new Policy(snapshot, { contracts });
  assertRetryShape({ policy: snapshot }, restored);
  const revised = restored.withBody({
    source: source.replace("'evaluate'", "'check'"),
    state_schema: restored.stateSchema,
  });
  assert.equal(revised.defaults.memory, false);
  assert.equal(fresh().defaults.memory, undefined);
});

test('static checks reject type errors, undeclared calls and incompatible revisions', async (t) => {
  const f = await managerFixture(async () => ({}), {
    plugins: [editor(async () => {})],
  });
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  const compile = (typescript: string) =>
    new Policy({ typescript }, { contracts: f.manager.options.registry });
  const policy = compile(source);
  for (const expression of [
    'setTimeout(()=>{}, 1)',
    'fetch("url")',
    'Date.now()',
    'Math.random()',
    'new Date()',
    'process.pid',
  ]) {
    assert.throws(
      () =>
        compile(
          source.replace('if(!ctx.resume)', expression + ';if(!ctx.resume)'),
        ),
      /Cannot find name|Unsupported TS Policy operation/,
    );
  }
  assert.throws(
    () =>
      compile(
        source.replace("checkpoint('after-propose'", "checkpoint('unlisted'"),
      ),
    /unlisted/,
  );
  assert.throws(() => compile("import 'node:fs';" + source), /only import/);
  assert.throws(
    () =>
      compile(
        source.replace(
          "'driver',{action:'propose'",
          "'other',{action:'propose'",
        ),
      ),
    /other/,
  );
  assert.throws(
    () =>
      policy.withBody({
        source: source.replace('policy.example', 'policy.changed'),
        state_schema: policy.stateSchema,
      }),
    /preserve/,
  );
  await writeFile(join(root, 'policy.ts'), source);
  await writeFile(
    join(root, 'recipe.yaml'),
    JSON.stringify({ ...recipe, policyExecution: undefined }),
  );
  await assert.rejects(f.run(), /policyExecution/);
  await writeFile(
    join(root, 'recipe.yaml'),
    JSON.stringify({
      ...recipe,
      policyExecution: { ...trust, trust: 'untrusted' },
    }),
  );
  await assert.rejects(f.run(), /policyExecution|cooperative/);
  await writeFile(
    join(root, 'recipe.yaml'),
    JSON.stringify({
      ...recipe,
      policyExecution: { ...trust, minimumIsolation: ['separateProcess'] },
    }),
  );
  await assert.rejects(f.run(), /policyExecution|minimumIsolation/);
});
test('TS source prefixes keep sibling calls independent and carry prior evidence across checkpoints', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const policy = new Policy(
    {
      typescript: `import {definePolicy} from 'arsi/policy';
      export default definePolicy({
        id:'policy.sources',require:{driver:'contract.test-driver'},
        checkpoints:['continue'],stateSchema:{type:'object'},outputSchema:true,
        async run(ctx) {
          if (!ctx.resume) {
            for(let i=0;i<100;i++) await ctx.invoke('driver',{i});
            return ctx.checkpoint('continue',{});
          }
          await Promise.all([ctx.invoke('driver',{a:1}),ctx.invoke('driver',{b:2})]);
          return ctx.invoke('driver',{end:true});
        }
      })`,
    },
    { contracts: f.manager.options.registry },
  );
  const context = new RuntimeContext().extend({
    signal: new AbortController().signal,
  });
  const calls: JsonObject[] = [];
  await policy.execute({
    policyExecution: trust,
    application: { initialCandidate: 'C0' },
    context,
    async invoke() {
      return {};
    },
    traceSources(path, policySources, base) {
      calls.push({
        callId: path,
        path,
        parentCallId: 'root',
        policySources,
        ...(base ? { policySourceBase: base } : {}),
      });
    },
    incrementalCheckpoint: { async append() {} },
  });
  assert.equal(calls.length, 103);
  assert.equal(calls.flatMap((c) => c.policySources).length, 102);
  const excludedAfter = async (index: number) => {
    const excluded = new Set([string(calls[index]!.path)]);
    await restrictDerivedObservations(
      { context, kind: 'reflection', view: 'execution' },
      calls,
      excluded,
      () => true,
    );
    return [...excluded];
  };
  assert.deepEqual(await excludedAfter(100), [
    'steps/ts-1/op-0',
    'steps/ts-1/op-2',
  ]);
  assert.equal((await excludedAfter(0)).length, 103);
});

test('restore replays only unfinished operations and fails closed on divergence', async (t) => {
  const f = await managerFixture(async () => ({}), {
    plugins: [editor(async () => {})],
  });
  t.after(f.dispose);
  const policy = new Policy(
    { typescript: source },
    { contracts: f.manager.options.registry },
  );
  const ctx = new RuntimeContext().extend({
    signal: new AbortController().signal,
  });
  const options = {
    policyExecution: trust,
    application: { initialCandidate: 'C0' },
    context: ctx,
  };
  let last: JsonObject | undefined;
  let calls = 0;
  const invoke = async () => ({ label: ++calls });
  await assert.rejects(
    policy.execute({
      ...options,
      invoke,
      async checkpoint(snapshot) {
        last = snapshot;
        if (object(snapshot.journal)['steps/ts-0/op-0'])
          throw new Error('shutdown');
      },
    }),
    /shutdown/,
  );
  assert.ok(last);
  const restore = structuredClone(last);
  object(
    object(object(object(restore.journal)['steps/ts-0/op-0/intent']).result)
      .output,
  ).key = 'invalid';
  await assert.rejects(
    policy.execute({ ...options, invoke, restore, async checkpoint() {} }),
    /diverged/,
  );
  assert.deepEqual(
    await policy.execute({
      ...options,
      invoke,
      restore: last,
      async checkpoint() {},
    }),
    { label: 2 },
  );
  assert.equal(calls, 2);
});

test('policy check only exercises branches for --cases and never dispatches scripted plugin calls', async (t) => {
  let called = 0;
  const f = await managerFixture(
    async () => {
      called++;
      return {};
    },
    {
      register: registerMemory,
      plugins: [
        editor(async () => {
          called++;
        }),
      ],
    },
  );
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  const path = join(root, 'recipe.yaml'),
    output = join(root, 'policy.ts');
  const other = join(root, 'other.ts');
  await writeFile(output, source);
  await writeFile(other, source.replace('policy.example', 'policy.different'));
  await writeFile(path, JSON.stringify(recipe));
  const command = (...argv: string[]) =>
    runCommand(argv, {
      signal: new AbortController().signal,
      openRuntime: async () => ({
        manager: f.manager,
        registry: f.manager.options.registry,
        context: f.manager.context,
        dispose: f.dispose,
      }),
      releaseRuntime: async () => {},
    });
  assert.equal((await command('policy', 'check', output)).exitCode, 0);
  assert.equal(
    (await command('policy', 'check', output, '--recipe', path)).exitCode,
    0,
  );
  await assert.rejects(
    command('policy', 'check', other, '--recipe', path),
    /different Policy/,
  );
  const cases = join(root, 'cases.yaml');
  const example = {
    name: 'second step confirms the proposal',
    initialCandidate: 'original',
    calls: [
      {
        binding: 'driver',
        input: { action: 'propose' },
        output: { id: 'new' },
      },
      {
        binding: 'driver',
        input: { action: 'evaluate', candidate: { id: 'new' } },
        output: { candidateRef: null, measurementRef: null },
      },
    ],
    expect: { candidateRef: null, measurementRef: null },
  };
  const check = () =>
    command('policy', 'check', output, '--recipe', path, '--cases', cases);
  await writeFile(cases, JSON.stringify({ cases: [example] }));
  await assert.rejects(
    command('policy', 'check', output, '--cases', cases),
    /requires --recipe/,
  );
  const checked = await check();
  assert.deepEqual(object(JSON.parse(string(checked.stdout))).cases, [
    { name: example.name, calls: 2, checkpoints: 1 },
  ]);
  await writeFile(
    path,
    JSON.stringify({
      ...recipe,
      delivery: {
        candidateRef: '/candidateRef',
        measurementRef: '/measurementRef',
      },
    }),
  );
  await assert.rejects(
    check(),
    (error: unknown) =>
      error instanceof Error &&
      error.cause instanceof Error &&
      /Required final measurement/.test(error.cause.message),
  );
  await writeFile(path, JSON.stringify({ ...recipe, policy: undefined }));
  await assert.rejects(f.run(), /policy/);
  assert.equal(called, 0);
  assert.deepEqual(await f.manager.facts.list('calls'), []);
});

const rounds = `import { definePolicy } from 'arsi/policy';
interface Progress { count: number; history: {score: number; best?: string | null}[] }
export default definePolicy({
  id: 'policy.rounds', require: {}, config: { limit: 3, label: 'best', enabled: true },
  async run(ctx, state: Progress = { count: 0, history: [] }) {
    state.count++;
    state.history.push({score: state.count, best: ctx.config.enabled ? ctx.config.label : null});
    if (state.count === 1) return ctx.checkpoint('initial', state);
    if (state.count < ctx.config.limit) return ctx.checkpoint(state);
    return { count: state.count, first: state.history[0] };
  }
});`;

test('inferred TS declarations survive revisions, checkpoint shorthand and restoration', async () => {
  const policy = new Policy({ typescript: rounds });
  assert.deepEqual(policy.checkpoints, ['initial', 'round-end']);
  const options = {
    policyExecution: trust,
    application: { initialCandidate: 'C0' },
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
    }),
    async invoke(): Promise<never> {
      throw new Error('unexpected call');
    },
    async checkpoint() {},
  };
  const expected = { count: 3, first: { score: 1, best: 'best' } };
  assert.deepEqual(await policy.execute(options), expected);
  let saved: JsonObject | undefined;
  await assert.rejects(
    policy.execute({
      ...options,
      config: { limit: 4 },
      async checkpoint(snapshot) {
        if (object(snapshot.journal)['steps/ts-1']) {
          saved = snapshot;
          throw new Error('interrupt round');
        }
      },
    }),
    /interrupt round/,
  );
  assert.ok(saved);
  const locked = new Policy(policy.toJSON());
  assert.deepEqual(
    await locked.execute({ ...options, config: { limit: 4 }, restore: saved }),
    { ...expected, count: 4 },
  );
  await assert.rejects(
    policy.execute({ ...options, config: { limit: '4' } }),
    /limit/,
  );
  const corrupted = structuredClone(saved);
  const segment = object(object(corrupted.journal)['steps/ts-1']);
  const entry = object(object(segment.result).output);
  object(object(entry.checkpoint).state).count = 'two';
  await assert.rejects(
    locked.execute({ ...options, config: { limit: 4 }, restore: corrupted }),
    /checkpoint.state.*count/,
  );
  const revise = (typescript: string) =>
    policy.withBody({ source: typescript, state_schema: policy.stateSchema });
  revise(
    rounds.replace(
      'score: number; best?: string | null',
      'best?: null | string; score: number',
    ),
  );
  for (const changed of [
    rounds.replace("'initial'", "'renamed'"),
    rounds.replace('count: number;', 'count: number; extra?: number;'),
    rounds.replace('first: state.history', 'changed: state.history'),
  ])
    assert.throws(() => revise(changed), /preserve/);
});

test('inference rejects unsafe or ambiguous declarations without executing the module', () => {
  const compile = (typescript: string) => new Policy({ typescript });
  assert.throws(
    () =>
      compile(
        rounds.replace(
          'state: Progress = { count: 0, history: [] }',
          'state: Progress',
        ),
      ),
    /undefined/,
  );
  assert.throws(
    () => compile(rounds.replace("'initial'", 'String(state.count)')),
    /fixed checkpoint/,
  );
  assert.throws(
    () =>
      compile(
        rounds.replace(
          'checkpoint(state)',
          "checkpoint({ count: 'bad', history: [] })",
        ),
      ),
    /string.*number/,
  );
  assert.throws(
    () => compile(rounds.replace('best?: string | null', 'best?: unknown')),
    /run.state.history\[\].best/,
  );
  assert.throws(
    () =>
      compile(
        rounds.replace('count: number;', 'count: number; parent?: Progress;'),
      ),
    /recursive/,
  );
  assert.throws(
    () =>
      compile(
        rounds.replace('config: {', 'configSchema:{type:"object"},config: {'),
      ),
    /config or configSchema/,
  );
  assert.throws(
    () => compile(rounds.replace('ctx.config.limit', 'ctx.config.missing')),
    /missing/,
  );
  assert.throws(
    () =>
      compile(rounds.replace('first: state.history[0]', 'first: new Map()')),
    /run.output.first/,
  );
});

test('TS example bounds empty proposal rounds and evaluates only remaining batch slots', async (t) => {
  const { proposerContract, inferencebenchContract, metricSelectorContract } =
    await import('../../src/contracts/index.js');
  const f = await managerFixture(async () => ({}), {
    plugins: [editor(async () => {})],
    register(registry) {
      for (const contract of [
        proposerContract,
        inferencebenchContract,
        metricSelectorContract,
      ])
        registry.registerContract(contract);
    },
  });
  t.after(f.dispose);
  const policy = await Policy.load(
    'examples/artifacts/inference/parameter-agent/policy.ts',
    f.manager.options.registry,
  );
  assert.deepEqual(policy.checkpoints, ['after-propose', 'round-end']);
  let round = 0;
  const evaluated: string[] = [];
  const output = await policy.execute({
    policyExecution: trust,
    application: { initialCandidate: 'C0' },
    config: { maxTrials: 2, candidatesPerRound: 3, evaluationConcurrency: 2 },
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
    }),
    async checkpoint() {},
    async invoke(binding, input, _path, parallel): Promise<JsonObject> {
      const request = object(input);
      assert.equal(
        parallel,
        binding === 'evaluator' && request.candidateRef !== 'C0',
      );
      if (binding === 'proposer') {
        assert.equal(request.maxCandidates, 2);
        if (++round === 1)
          return {
            status: 'no-change',
            candidateRef: 'C0',
            diffRef: null,
            rationale: 'skip',
          };
        return {
          status: 'batch',
          candidates: ['C1', 'C2', 'C3'].map((candidateRef) => ({
            candidateRef,
            diffRef: 'diff',
            rationale: 'tune',
          })),
        };
      }
      if (binding === 'evaluator') {
        evaluated.push(string(request.candidateRef));
        return { measurementRef: 'm' + request.candidateRef };
      }
      const measurementRef = string(request.candidateMeasurementRef);
      return {
        accepted: true,
        candidateFeasible: true,
        selectedCandidateRef: measurementRef.slice(1),
        measurementRef,
        reason: 'faster',
        decisionRef: 'd',
        metric: 'speed',
        incumbentValue: 1,
        candidateValue: 2,
        selectedValue: 2,
      };
    },
  });
  assert.deepEqual(evaluated, ['C0', 'C1', 'C2']);
  assert.equal(object(output).candidateRef, 'C2');
  assert.equal(object(output).stopReason, 'max-trials');
});

test('Runtime executes fresh TS modules and preserves ownership of inputs and receipts', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const policy = new Policy(
    {
      typescript: `import {definePolicy} from 'arsi/policy';
let visits = 0;
export default definePolicy({
  id:'policy.fresh',require:{driver:'contract.test-driver'},
  checkpoints:['next'],stateSchema:{type:'object'},outputSchema:true,
  async run(ctx) {
    visits++;
    if (ctx.resume) return {visits, state: ctx.resume.state};
    const input = {n:1};
    const call = ctx.invoke('driver',input);
    input.n = 2;
    const result = await call;
    if (!result || Array.isArray(result) || typeof result !== 'object') throw new Error('missing receipt');
    result.n = 3;
    const token = ctx.checkpoint('next',result);
    result.n = 4;
    return token;
  }
});`,
    },
    { contracts: f.manager.options.registry },
  );
  const receipt = { n: 1 };
  const options = {
    policyExecution: trust,
    application: { initialCandidate: 'C0' },
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
    }),
    async checkpoint() {},
  };
  const invoke = async (_binding: string, input: unknown) => {
    assert.deepEqual(input, { n: 1 });
    return receipt;
  };
  const isolated = { ...trust, minimumIsolation: ['separateProcess'] };
  await assert.rejects(
    policy.execute({ ...options, invoke, policyExecution: isolated }),
    /minimumIsolation/,
  );
  assert.deepEqual(await policy.execute({ ...options, invoke }), {
    visits: 1,
    state: { n: 3 },
  });
  assert.deepEqual(receipt, { n: 1 });
});
const batchSource = `import {definePolicy} from 'arsi/policy';
export default definePolicy({
  id:'policy.parallel',require:{driver:'contract.test-driver'},
  checkpoints:['measured'],stateSchema:{type:'object'},outputSchema:true,
  async run(ctx) {
    if(ctx.resume) return ctx.resume.state;
    const results = await Promise.all(['A','B'].map(name=>ctx.invoke('driver',{name})));
    return ctx.checkpoint('measured',{results});
  }
});`;

test(
  'Promise.all overlaps managed calls, returns declaration order and checkpoints the whole batch',
  { timeout: 15000 },
  async (t) => {
    const second = new AbortController();
    const finished: number[] = [];
    let started = 0;
    const f = await managerFixture(async () => {
      const slot = started++;
      if (slot === 0)
        await new Promise<void>((resolve) =>
          second.signal.addEventListener('abort', () => resolve(), {
            once: true,
          }),
        );
      else second.abort();
      finished.push(slot);
      return { slot };
    });
    t.after(f.dispose);
    const root = f.manager.rootDirectory;
    await writeFile(join(root, 'policy.ts'), batchSource);
    await writeFile(
      join(root, 'recipe.yaml'),
      JSON.stringify({
        ...recipe,
        bindings: { driver: { plugin: 'test.driver' } },
      }),
    );
    const result = await f.run();
    assert.deepEqual(finished, [1, 0]);
    const receipts = (await f.manager.facts.list('calls')).filter(
      (v) => v.bindingId === 'driver',
    );
    const outputs = ['A', 'B'].map(
      (name) =>
        receipts.find((call) => object(call.input).name === name)?.output,
    );
    assert.equal(receipts.length, 2);
    assert.deepEqual(result.output, { results: outputs });
    assert.equal(object(result.usage).operations, 3);
  },
);

test('TS drains sibling calls and replays only unfinished slots after a partial batch failure', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const policy = new Policy(
    { typescript: batchSource },
    { contracts: f.manager.options.registry },
  );
  let last: JsonObject | undefined;
  const paths: string[] = [];
  let retry = false;
  const options = {
    policyExecution: trust,
    application: { initialCandidate: 'C0' },
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
    }),
    async checkpoint(snapshot: JsonObject) {
      last = snapshot;
    },
    async invoke(
      _binding: string,
      input: unknown,
      path: string,
      parallel: boolean,
    ) {
      assert.equal(parallel, true);
      paths.push(path);
      if (!retry && object(input).name === 'A')
        throw new Error('interrupted first');
      await new Promise<void>((resolve) => setImmediate(resolve));
      return object(input);
    },
  };
  await assert.rejects(policy.execute(options), /interrupted first/);
  assert.ok(last);
  const restore = last;
  assert.ok(object(restore.journal)['steps/ts-0/op-1']);
  const broken = structuredClone(restore);
  object(
    object(object(object(broken.journal)['steps/ts-0/op-1/intent']).result)
      .output,
  ).key = 'changed';
  retry = true;
  await assert.rejects(
    policy.execute({ ...options, restore: broken }),
    /diverged/,
  );
  assert.deepEqual(await policy.execute({ ...options, restore }), {
    results: [{ name: 'A' }, { name: 'B' }],
  });
  assert.deepEqual(paths, [
    'steps/ts-0/op-0',
    'steps/ts-0/op-1',
    'steps/ts-0/op-0',
  ]);
});

test('TS cancellation drains a running batch without publishing its checkpoint', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const policy = new Policy(
    { typescript: batchSource },
    { contracts: f.manager.options.registry },
  );
  const controller = new AbortController();
  const completed: string[] = [];
  let journal: JsonObject = {};
  await assert.rejects(
    policy.execute({
      policyExecution: trust,
      application: { initialCandidate: 'C0' },
      context: new RuntimeContext().extend({ signal: controller.signal }),
      async checkpoint(snapshot) {
        journal = object(snapshot.journal);
      },
      async invoke(_binding, input) {
        const name = string(object(input).name);
        assert.ok(journal['steps/ts-0/op-0/intent']);
        assert.ok(journal['steps/ts-0/op-1/intent']);
        if (name === 'A')
          await new Promise<void>((resolve) => setImmediate(resolve));
        else controller.abort(new Error('stop batch'));
        completed.push(name);
        return { name };
      },
    }),
    /stop batch/,
  );
  assert.deepEqual(completed, ['B', 'A']);
  assert.equal(journal['steps/ts-0'], undefined);
  assert.equal(journal['steps/ts-0/op-0'], undefined);
  assert.equal(journal['steps/ts-0/op-1'], undefined);
});

test('TS execution rejects unfinished effects and malformed handoffs and interrupts a stuck segment', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const make = (body: string) =>
    new Policy(
      {
        typescript: `import {definePolicy} from 'arsi/policy';
 export default definePolicy({id:'policy.stop',require:{driver:'contract.test-driver'},checkpoints:['next'],
 stateSchema:{type:'object',required:['candidate']},outputSchema:true,async run(ctx){${body}}});`,
      },
      { contracts: f.manager.options.registry },
    );
  let calls = 0,
    commits = 0;
  const controller = new AbortController();
  const options = {
    policyExecution: trust,
    application: { initialCandidate: 'C0' },
    context: new RuntimeContext().extend({ signal: controller.signal }),
    async invoke() {
      calls++;
      return {};
    },
    async checkpoint() {
      commits++;
    },
  };
  await assert.rejects(
    make(
      "void ctx.invoke('driver',{});return ctx.checkpoint('next',{candidate:'C1'});",
    ).execute(options),
    /Await all/,
  );
  await assert.rejects(
    make("return ctx.checkpoint('next',{});").execute(options),
    /candidate/,
  );
  assert.equal(commits, 0);
  assert.equal(calls, 0);
  await assert.rejects(make('for (;;) {}').execute(options), /timed out/);
  await assert.rejects(
    make("await ctx.invoke('driver',{}); for (;;) {}").execute(options),
    /timed out/,
  );
  assert.equal(calls, 1);
  await assert.rejects(
    make(
      "return Promise.race([ctx.invoke('driver',{}),ctx.invoke('driver',{})]);",
    ).execute(options),
    /Await all/,
  );
  await assert.rejects(
    make(
      "await ctx.invoke('driver',{}); return ctx.invoke('driver',{});",
    ).execute({
      ...options,
      async invoke() {
        calls++;
        controller.abort(new Error('cancel TS'));
        return {};
      },
    }),
    /cancel TS/,
  );
  assert.equal(calls, 4);
});

function concurrentSource(body: string): string {
  return batchSource.replace(
    /    const results = [\s\S]*?return ctx.checkpoint\('measured',\{results\}\);/,
    body,
  );
}

test(
  'TS race delivers B before its siblings, dispatches new work and replays the same winner from every persisted prefix',
  { timeout: 15000 },
  async (t) => {
    const f = await managerFixture(async () => ({}));
    t.after(f.dispose);
    const policy = new Policy(
      {
        typescript: concurrentSource(`
    const tasks = ['A','B','C'].map(name=>ctx.invoke('driver',{name}));
    const winner = await Promise.race(tasks);
    const measured = await ctx.invoke('driver',{winner});
    return ctx.checkpoint('measured',{winner,measured,all:await Promise.all(tasks)});
  `),
      },
      { contracts: f.manager.options.registry },
    );
    const snapshots: JsonObject[] = [];
    const effects: string[] = [];
    const releaseSiblings = new AbortController();
    const options = {
      policyExecution: trust,
      application: { initialCandidate: 'C0' },
      context: new RuntimeContext().extend({
        signal: new AbortController().signal,
      }),
      async checkpoint(snapshot: JsonObject) {
        snapshots.push(snapshot);
      },
      async invoke(_binding: string, input: unknown, path: string) {
        const name = object(input).name;
        if (name === 'A' || name === 'C')
          await new Promise<void>((resolve) =>
            releaseSiblings.signal.addEventListener('abort', () => resolve(), {
              once: true,
            }),
          );
        effects.push(path);
        if (!name) releaseSiblings.abort();
        return object(input);
      },
    };
    const expected = {
      winner: { name: 'B' },
      measured: { winner: { name: 'B' } },
      all: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
    };
    assert.deepEqual(await policy.execute(options), expected);
    assert.deepEqual(effects.slice(0, 2), [
      'steps/ts-0/op-1',
      'steps/ts-0/op-3',
    ]);
    const observed = snapshots.find(
      (s) => object(s.journal)['steps/ts-0/delivery-0'],
    );
    assert.ok(observed);
    const broken = structuredClone(observed);
    object(
      object(object(object(broken.journal)['steps/ts-0/delivery-0']).result)
        .output,
    ).slot = 'steps/ts-0/op-0';
    await assert.rejects(
      policy.execute({ ...options, restore: broken }),
      /Invalid TS Policy delivery/,
    );
    for (const restore of snapshots) {
      const journal = object(restore.journal);
      const calls: string[] = [];
      const output = await policy.execute({
        ...options,
        restore,
        async checkpoint() {},
        async invoke(_binding, input, path) {
          assert.ok(!journal[path], 'a journaled operation must not repeat');
          calls.push(path);
          if (object(input).name !== 'B')
            await new Promise<void>((resolve) => setImmediate(resolve));
          return object(input);
        },
      });
      assert.deepEqual(output, expected);
      assert.equal(
        calls.length,
        4 - effects.filter((path) => journal[path]).length,
      );
    }
  },
);

test('TS Promise.any and allSettled handle confirmed Manager rejections and preserve the failed call', async (t) => {
  let calls = 0;
  const f = await managerFixture(async () => {
    if (calls++ === 0) throw new OperationRejectedError('no candidate');
    return { ok: true };
  });
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  await writeFile(
    join(root, 'policy.ts'),
    concurrentSource(`
    const tasks = ['A','B'].map(name=>ctx.invoke('driver',{name}));
    const winner=await Promise.any(tasks);
    const statuses=(await Promise.allSettled(tasks)).map(outcome=>outcome.status==='rejected'?String(outcome.reason):'ok');
    return ctx.checkpoint('measured',{winner,statuses});
  `),
  );
  await writeFile(
    join(root, 'recipe.yaml'),
    JSON.stringify({
      ...recipe,
      bindings: { driver: { plugin: 'test.driver' } },
    }),
  );
  const result = await f.run();
  const output = object(result.output);
  assert.deepEqual(output.winner, { ok: true });
  const overview = await f.manager.observations.overview('test');
  assert.equal(overview.status, 'succeeded');
  assert.equal(overview.failedCall, undefined);
  assert.ok(Array.isArray(output.statuses));
  assert.deepEqual([...output.statuses].sort(), [
    'OperationRejectedError: no candidate',
    'ok',
  ]);
  const receipts = (await f.manager.facts.list('calls')).filter(
    (c) => c.bindingId === 'driver',
  );
  assert.equal(receipts.length, 2);
  assert.equal(
    receipts.find((c) => c.status === 'failed')?.policyRejection,
    'OperationRejectedError',
  );
});

test('TS cannot swallow infrastructure failure, unknown outcomes or leave race losers at a checkpoint', async (t) => {
  const f = await managerFixture(async () => ({}));
  t.after(f.dispose);
  const options = {
    policyExecution: trust,
    application: { initialCandidate: 'C0' },
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
    }),
    async checkpoint() {},
  };
  const make = (body: string) =>
    new Policy(
      { typescript: concurrentSource(body) },
      { contracts: f.manager.options.registry },
    );
  const caught = make(
    "return await ctx.invoke('driver',{}).catch(()=>({ignored:true}));",
  );
  for (const failure of [
    new Error('fatal'),
    Object.assign(new OperationRejectedError('unknown outcome'), {
      status: 'unknown',
    }),
  ])
    await assert.rejects(
      caught.execute({
        ...options,
        async invoke() {
          throw failure;
        },
      }),
      (e) => e === failure,
    );
  const race = make(
    "const winner=await Promise.race(['A','B'].map(name=>ctx.invoke('driver',{name}))); return ctx.checkpoint('measured',{winner});",
  );
  await assert.rejects(
    race.execute({
      ...options,
      async invoke() {
        return {};
      },
    }),
    /Await all/,
  );
});

test('a confirmed rejection survives interruption after Manager commit and before TS delivery', async (t) => {
  const stop = new AbortController();
  let calls = 0;
  const f = await managerFixture(
    async () => {
      calls++;
      throw new OperationRejectedError('no candidate');
    },
    {
      driverEvents(events) {
        events.on('rsi/call-failed', () =>
          stop.abort(new Error('stop before TS delivery')),
        );
      },
    },
  );
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  const path = join(root, 'recipe.yaml');
  await writeFile(
    join(root, 'policy.ts'),
    concurrentSource(`
    const info=await ctx.invoke('driver',{}).catch(error=>({kind:error.name,reason:error.message}));
    return ctx.checkpoint('measured',{info});
  `),
  );
  await writeFile(
    path,
    JSON.stringify({
      ...recipe,
      bindings: { driver: { plugin: 'test.driver' } },
    }),
  );
  await assert.rejects(
    f.manager.run(path, { id: 'test', signal: stop.signal }),
    /stop before TS delivery/,
  );
  const before = await f.manager.get('test');
  const resumed = await f.manager.run(path, { id: 'test', resume: true });
  assert.deepEqual(resumed.output, {
    info: { kind: 'OperationRejectedError', reason: 'no candidate' },
  });
  assert.equal(calls, 1);
  assert.deepEqual(resumed.usage, before.usage);
});

test('a TS policy cannot mask or reissue a call with an unknown outcome', async (t) => {
  let calls = 0;
  const f = await managerFixture(async () => {
    calls++;
    throw Object.assign(
      new OperationRejectedError('delivery not acknowledged'),
      { status: 'unknown' },
    );
  });
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  const path = join(root, 'recipe.yaml');
  await writeFile(
    join(root, 'policy.ts'),
    concurrentSource(
      "return await ctx.invoke('driver',{}).catch(()=>({ignored:true}));",
    ),
  );
  await writeFile(
    path,
    JSON.stringify({
      ...recipe,
      bindings: { driver: { plugin: 'test.driver' } },
    }),
  );
  await assert.rejects(f.run(), /delivery not acknowledged/);
  const before = await f.manager.get('test');
  await assert.rejects(
    f.manager.run(path, { id: 'test', resume: true }),
    /unconfirmed outcome/,
  );
  assert.equal(calls, 1);
  assert.deepEqual((await f.manager.get('test')).usage, before.usage);
});
