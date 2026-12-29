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
import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  agentContract,
  defineContract,
  type OperationDefinition,
  type RuntimeContext,
  type JsonObject,
  type JsonValue,
} from '../../src/contracts/index.js';
import { reflectionDefinition } from '../../src/plugins/reflection-agent/index.js';
import { digest, object, string } from '../../src/shared/json.js';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';

function editor(
  edit: (
    directory: string,
    message: string,
    context: RuntimeContext,
  ) => Promise<void>,
): OperationDefinition {
  return {
    id: 'agent.strategy',
    contract: agentContract,
    configSchema: {},
    create: async () => ({
      async execute(input, context) {
        await edit(
          join(string(object(input).cwd), 'candidate'),
          String(object(input).message),
          context,
        );
        return { text: 'Change the strategy at this boundary.' };
      },
      async dispose() {},
    }),
  };
}

function invoke(id: string, use: string, payload: JsonValue = {}): JsonObject {
  return { type: 'invoke', id, use, with: payload };
}

async function read(directory: string, path: string): Promise<JsonObject> {
  return object(JSON.parse(await readFile(join(directory, path), 'utf8')));
}
function list(value: JsonObject): JsonObject[] {
  assert.ok(Array.isArray(value.steps));
  return value.steps.map((s) => object(s));
}
const proposer = invoke('propose', 'proposer');
const measure = invoke('measure', 'evaluator', '${{ steps.propose.output }}');
const select = invoke('select', 'selector', {
  incumbent: '${{ state.incumbent }}',
  measurement: '${{ steps.measure.output }}',
});
const save = {
  type: 'state',
  id: 'save',
  state: { incumbent: '${{ steps.select.output.label }}' },
};

test('round three repairs V1 C5 under the revised Policy, prompt and rules before measuring C6', async (t) => {
  const trace: string[] = [];
  let proposed = 0;
  let edits = 0;
  const loaded: JsonObject[] = [];
  const uses: JsonObject[] = [];
  const plugins: OperationDefinition[] = [
    reflectionDefinition,
    editor(async (dir, _message, context) => {
      edits++;
      const draft = await read(dir, 'policy/flow.json');
      const search = list(draft)[0]!;
      const [, marker] = list(search);
      search.steps = [
        invoke('review', 'reviewer'),
        invoke('propose', 'proposer', {
          history: '${{ steps.review.output }}',
        }),
        marker!,
        invoke('check', 'checker', '${{ steps.propose.output }}'),
        {
          id: 'resolve',
          type: 'if',
          if: '${{ steps.check.output.passed }}',
          then: { steps: [], output: '${{ steps.propose.output }}' },
          else: {
            steps: [
              invoke('repair', 'repairer', '${{ steps.propose.output }}'),
              {
                id: 'count',
                type: 'state',
                state: { repairCount: '${{ state.repairCount + 1 }}' },
              },
            ],
            output: '${{ steps.repair.output }}',
          },
        },
        invoke('measure', 'evaluator', '${{ steps.resolve.output }}'),
        select,
        save,
      ];
      const state = await read(dir, 'policy/state.json');
      object(object(state.state_schema).properties).repairCount = {
        type: 'integer',
        minimum: 0,
      };
      object(state.state).repairCount = 0;
      await writeFile(join(dir, 'policy/flow.json'), JSON.stringify(draft));
      await writeFile(join(dir, 'policy/state.json'), JSON.stringify(state));
      await writeFile(
        join(dir, 'parameters/repairer.json'),
        JSON.stringify({ '/rules/enabled': ['syntax', 'imports'] }),
      );
      await writeFile(
        join(dir, 'resources/repairer/prompt'),
        'Restore missing imports.',
      );
      const inspect = object(await context.callAgentTool('policy_inspect', {}));
      assert.match(
        string(object(inspect.boundary).key),
        /iteration-2\/propose/,
      );
      assert.ok(Array.isArray(inspect.scopes));
      assert.deepEqual(object(inspect.scopes[1]).pending, [
        'measure',
        'select',
        'save',
      ]);
      assert.deepEqual(object(inspect.scopes[1]).available, ['propose']);
      const check = list(search).find((step) => step.id === 'check')!;
      check.with = '${{ steps.review.output }}';
      await writeFile(join(dir, 'policy/flow.json'), JSON.stringify(draft));
      const invalid = object(
        await context.callAgentTool('policy_validate', {}),
      );
      assert.equal(invalid.valid, false);
      assert.match(string(invalid.reason), /unavailable output steps.review/);
      check.with = '${{ steps.propose.output }}';
      await writeFile(join(dir, 'policy/flow.json'), JSON.stringify(draft));
      assert.deepEqual(await context.callAgentTool('policy_validate', {}), {
        valid: true,
      });
      const diff = object(await context.callAgentTool('policy_diff', {}));
      assert.deepEqual(diff.changedBindings, ['repairer']);
      assert.ok(Array.isArray(diff.strategyChanges));
      assert.ok(
        diff.strategyChanges.some(
          (item) =>
            object(item).path === 'steps/search/check' &&
            object(item).action === 'added',
        ),
      );
      assert.deepEqual(diff.configChanges, [
        {
          binding: 'repairer',
          pointer: '/rules/enabled',
          before: ['syntax'],
          after: ['syntax', 'imports'],
        },
      ]);
      assert.deepEqual(diff.addedFields, ['repairCount']);
      assert.ok(Array.isArray(diff.scopes));
      assert.deepEqual(object(diff.scopes[1]).skipped, ['review']);
      assert.equal(object(diff.scopes[1]).nextStep, 'check');
      assert.equal(loaded.length, 0);
    }),
  ];
  const bindings: Record<string, { plugin: string; config: JsonObject }> = {
    editor: { plugin: 'agent.strategy', config: {} },
  };
  for (const role of [
    'reviewer',
    'proposer',
    'checker',
    'repairer',
    'evaluator',
    'selector',
  ]) {
    const id = 'demo.' + role;
    bindings[role] = {
      plugin: id,
      config:
        role === 'repairer'
          ? { rules: { enabled: ['syntax'] }, prompt: './repair.md' }
          : {},
    };
    plugins.push({
      id,
      contract: defineContract({
        id: 'contract.' + role,
        input_schema: {},
        output_schema: {},
      }),
      configSchema:
        role === 'repairer'
          ? {
              type: 'object',
              properties: {
                prompt: { type: 'string', 'x-rsi-path': 'file' },
                rules: {
                  type: 'object',
                  properties: {
                    enabled: {
                      type: 'array',
                      'x-rsi-tunable': true,
                      items: { enum: ['syntax', 'imports'] },
                    },
                  },
                },
              },
            }
          : {},
      async create(config) {
        const instructions =
          role === 'repairer'
            ? await readFile(string(config.prompt), 'utf8')
            : '';
        if (role === 'repairer') loaded.push({ instructions, config });
        return {
          async execute(payload, ctx): Promise<JsonValue> {
            const candidate = async (
              label: string,
              code: string,
              parent: string | null = null,
            ) => {
              const artifact = await ctx.artifacts.putJson({
                kind: 'file-tree',
                files: [
                  {
                    path: 'example.py',
                    mode: 420,
                    base64: Buffer.from(code).toString('base64'),
                  },
                ],
              });
              return {
                label,
                candidateRef: await ctx.recordCandidate(artifact, parent),
                code,
              };
            };
            const input = object(payload);
            trace.push(role + (input.label ? '/' + input.label : ''));
            if (role === 'proposer') {
              const candidateRef = ['C1', 'C2', 'C5', 'C7'][proposed++]!;
              assert.deepEqual(
                input,
                proposed === 4 ? { history: { reviewed: true } } : {},
              );
              return candidate(
                candidateRef,
                candidateRef === 'C5' ? 'sqrt(9)' : '3 # ' + candidateRef,
              );
            }
            if (role === 'reviewer') return { reviewed: true };
            if (role === 'checker') return { passed: input.code !== 'sqrt(9)' };
            if (role === 'repairer') {
              const enabled = object(config.rules).enabled;
              if (
                Array.isArray(enabled) &&
                enabled.includes('imports') &&
                instructions === 'Restore missing imports.'
              ) {
                ctx.reportRevisionUse?.('/rules/enabled', '/prompt', '/apiKey');
                uses.push({
                  candidateRef: input.label!,
                  enabled,
                  instructions,
                });
                return candidate(
                  'C6',
                  'from math import sqrt\nsqrt(9)',
                  string(input.candidateRef),
                );
              }
            }
            if (role === 'evaluator') {
              assert.notEqual(input.code, 'sqrt(9)');
              const measurementRef = await ctx.recordMeasurement({
                ...(await measurementFixture(ctx)),
                candidateRef: input.candidateRef!,
              });
              return { ...input, measurementRef };
            }
            if (role === 'selector')
              return {
                label:
                  object(input.measurement).label === 'C6'
                    ? 'C6'
                    : input.incumbent!,
              };
            throw new Error('Unexpected role ' + role);
          },
          async dispose() {},
        };
      },
    });
  }
  const f = await managerFixture(async () => ({}), {
    plugins,
    bindings,
    budget: { operations: 100 },
    reflection: { configFile: './reflection.yaml' },
    policy: {
      state_schema: {
        type: 'object',
        properties: { incumbent: { type: 'string' } },
        additionalProperties: false,
      },
      state: { incumbent: 'C3' },
      output: '${{ state }}',
      steps: [
        {
          type: 'loop',
          id: 'search',
          maxIterations: 4,
          steps: [proposer, measure, select, save],
        },
      ],
    },
  });
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  await writeFile(join(root, 'repair.md'), 'Only fix syntax.');
  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify({
      implementation: { config: { agentRef: 'editor' } },
      trigger: { on: 'after-step', step: 'propose', every: 3 },
      targets: {
        policy: true,
        state: true,
        config: { repairer: ['/rules/enabled'] },
        include: { repairer: ['prompt'] },
      },
    }),
  );
  const result = await f.run();
  const runs = await f.manager.facts.list('evolution-runs');
  assert.deepEqual(
    runs.map((r) => r.status),
    ['activated'],
    JSON.stringify(runs.map((r) => r.reason)),
  );
  assert.equal(edits, 1);
  assert.deepEqual(result.output, { incumbent: 'C6', repairCount: 1 });
  assert.equal(proposed, 4);
  assert.deepEqual(trace.slice(6), [
    'proposer',
    'checker/C5',
    'repairer/C5',
    'evaluator/C6',
    'selector',
    'reviewer',
    'proposer',
    'checker/C7',
    'evaluator/C7',
    'selector',
  ]);
  assert.equal(loaded.at(-1)?.instructions, 'Restore missing imports.');
  assert.deepEqual(uses, [
    {
      candidateRef: 'C5',
      enabled: ['syntax', 'imports'],
      instructions: 'Restore missing imports.',
    },
  ]);
  assert.equal(
    await readFile(join(root, 'repair.md'), 'utf8'),
    'Only fix syntax.',
  );
  const head = string(runs[0]!.reflectionRevisionRef);
  const revision = await f.manager.facts.read('revisions', head);
  assert.equal(
    object(object(revision.transition).cuts)['steps/search/iteration-2'],
    2,
  );
  const call = (await f.manager.facts.list('calls')).find(
    (c) => c.bindingId === 'repairer',
  );
  assert.equal(call?.revisionRef, head);
  assert.deepEqual(call?.usedRevisionFields, ['/rules/enabled', '/prompt']);
  assert.equal(call?.revisionDelivered, true);
  const [activated, baseline] = await f.manager.observations.evolution(
    'test',
    'revisions',
  );
  assert.equal(activated?.authority, 'recipe');
  assert.deepEqual(activated?.configChanges, [
    {
      binding: 'repairer',
      pointer: '/rules/enabled',
      before: ['syntax'],
      after: ['syntax', 'imports'],
    },
  ]);
  assert.ok(Array.isArray(activated?.executions));
  const visits = activated.executions.map((value) => object(value));
  assert.equal(visits[0]?.bindingId, 'checker');
  const visit = visits.find((r) => r.bindingId === 'repairer');
  assert.deepEqual(visit?.used, ['/rules/enabled', '/prompt']);
  assert.equal(visit?.attemptId, call?.callId);
  assert.equal(visit?.inputCandidate, object(call?.input).candidateRef);
  assert.equal(visit?.outputCandidate, object(call?.output).candidateRef);
  const graph = await f.manager.observations.policyStructure('test', head);
  const original = await f.manager.observations.policyStructure(
    'test',
    string(baseline?.id),
  );
  assert.ok(
    graph.steps.some((s) => s.localId === 'repair'),
    JSON.stringify(graph.diagnostics),
  );
  assert.ok(!original.steps.some((s) => s.localId === 'repair'));
  assert.notEqual(
    graph.source.definitionDigest,
    original.source.definitionDigest,
  );
  assert.match(JSON.stringify(graph.bindings), /imports/);
  assert.doesNotMatch(JSON.stringify(original.bindings), /imports/);
  const repaired = string(object(call?.output).candidateRef);
  const candidate = await f.manager.facts.read('candidates', repaired);
  assert.equal(candidate.parentRef, object(call?.input).candidateRef);
  const measured = await f.manager.facts.list('measurements');
  assert.equal(measured.length, 4);
  assert.ok(measured.some((m) => m.candidateRef === repaired));
  assert.ok(!measured.some((m) => m.candidateRef === candidate.parentRef));
});

test('trigger-only revision resets the changed rule after the current hit and rejects retired event names', async (t) => {
  const attempts: string[] = [];
  let count = 0;
  const f = await managerFixture(async () => ({ count: ++count }), {
    plugins: [
      reflectionDefinition,
      editor(async (dir) => {
        const inspect = await read(dir, 'policy/inspect.json');
        attempts.push(string(object(inspect.boundary).key));
        const reflection =
          attempts.length === 1
            ? { on: 'after-step', step: 'work', every: 2 }
            : { on: 'loop-end' };
        await writeFile(
          join(dir, 'policy/triggers.json'),
          JSON.stringify({ reflection }),
        );
      }),
    ],
    bindings: { editor: { plugin: 'agent.strategy', config: {} } },
    reflection: { configFile: './reflection.yaml' },
    budget: { operations: 80 },
    policy: {
      steps: [
        {
          id: 'search',
          type: 'loop',
          maxIterations: 4,
          steps: [invoke('work', 'driver')],
        },
      ],
      output: {},
    },
  });
  t.after(f.dispose);
  await writeFile(
    join(f.manager.rootDirectory, 'reflection.yaml'),
    JSON.stringify({
      implementation: { config: { agentRef: 'editor' } },
      targets: { triggers: ['reflection'] },
      trigger: { on: 'after-step', step: 'work', every: 1 },
    }),
  );
  await f.run();
  assert.equal(count, 4);
  const runs = await f.manager.facts.list('evolution-runs');
  assert.deepEqual(
    runs.map((r) => [r.status, r.triggerCount]).sort(),
    [
      ['activated', 1],
      ['rejected', 2],
    ],
    JSON.stringify(runs.map((r) => r.reason)),
  );
  assert.match(
    string(runs.find((r) => r.status === 'rejected')?.reason),
    /trigger/,
  );
  assert.equal(attempts[0], 'steps/search/iteration-0/work/@step-completed');
  assert.ok(
    attempts
      .slice(1)
      .every(
        (path) => path === 'steps/search/iteration-2/work/@step-completed',
      ),
  );
});

test('a configuration-only editor can restore its own settings without flow or State permissions', async (t) => {
  const sizes: JsonValue[] = [];
  let edits = 0;
  const f = await managerFixture(async () => ({}), {
    plugins: [
      reflectionDefinition,
      {
        id: 'test.window',
        contract: defineContract({
          id: 'contract.window',
          input_schema: {},
          output_schema: {},
        }),
        configSchema: {
          type: 'object',
          properties: {
            historyWindow: { type: 'integer', 'x-rsi-tunable': true },
          },
        },
        create: async (config) => ({
          async execute() {
            sizes.push(config.historyWindow!);
            return {};
          },
          async dispose() {},
        }),
      },
      editor(async (dir, _message, context) => {
        const inspect = object(
          await context.callAgentTool('policy_inspect', {}),
        );
        assert.ok(Array.isArray(inspect.history));
        assert.deepEqual(
          await readdir(join(dir, 'policy')),
          edits ? ['inspect.json', 'restore.json'] : ['inspect.json'],
        );
        if (++edits === 1) {
          await writeFile(
            join(dir, 'parameters/worker.json'),
            JSON.stringify({ '/historyWindow': 10 }),
          );
        } else if (edits === 2) {
          await writeFile(
            join(dir, 'policy/restore.json'),
            JSON.stringify({ revisionRef: inspect.history[0] }),
          );
          const diff = object(await context.callAgentTool('policy_diff', {}));
          assert.deepEqual(diff.configChanges, [
            {
              binding: 'worker',
              pointer: '/historyWindow',
              before: 10,
              after: 5,
            },
          ]);
        }
      }),
    ],
    bindings: {
      editor: { plugin: 'agent.strategy', config: {} },
      worker: { plugin: 'test.window', config: { historyWindow: 5 } },
    },
    reflection: { configFile: './reflection.yaml' },
    budget: { operations: 60 },
    policy: {
      steps: [
        {
          id: 'search',
          type: 'loop',
          maxIterations: 7,
          steps: [invoke('propose', 'worker')],
        },
      ],
      output: {},
    },
  });
  t.after(f.dispose);
  await writeFile(
    join(f.manager.rootDirectory, 'reflection.yaml'),
    JSON.stringify({
      implementation: { config: { agentRef: 'editor' } },
      trigger: { on: 'before-step', step: 'propose', every: 3 },
    }),
  );
  await f.run();
  const runs = await f.manager.facts.list('evolution-runs');
  assert.deepEqual(
    sizes,
    [5, 5, 10, 10, 10, 5, 5],
    JSON.stringify(runs.map((r) => r.reason)),
  );
  assert.equal(runs.filter((r) => r.restoredFrom).length, 1);
});

test('whole-version rollback and reactivation preserve state, contracts and the original plugin configuration', async (t) => {
  let edits = 0;
  const seen: JsonObject[] = [];
  const worker: OperationDefinition = {
    id: 'test.worker',
    contract: defineContract({
      id: 'contract.worker',
      input_schema: {},
      output_schema: {},
    }),
    configSchema: {
      type: 'object',
      properties: { size: { type: 'integer', 'x-rsi-tunable': true } },
    },
    create: async (config) => ({
      async execute(input) {
        seen.push({ input, size: config.size! });
        return {};
      },
      async dispose() {},
    }),
  };
  const f = await managerFixture(async () => ({}), {
    plugins: [
      worker,
      reflectionDefinition,
      editor(async (dir) => {
        const inspect = await read(dir, 'policy/inspect.json');
        if (++edits === 1) {
          const draft = await read(dir, 'policy/flow.json');
          const search = list(draft)[0]!;
          search.steps = [
            ...list(search),
            {
              type: 'state',
              id: 'count',
              state: { extra: '${{ state.extra + 1 }}' },
            },
          ];
          const state = await read(dir, 'policy/state.json');
          object(object(state.state_schema).properties).extra = {
            type: 'integer',
          };
          object(state.state).extra = 0;
          await writeFile(join(dir, 'policy/flow.json'), JSON.stringify(draft));
          await writeFile(
            join(dir, 'policy/state.json'),
            JSON.stringify(state),
          );
          await writeFile(
            join(dir, 'parameters/worker.json'),
            JSON.stringify({ '/size': 10 }),
          );
        } else if (edits <= 3) {
          assert.ok(Array.isArray(inspect.history));
          await writeFile(
            join(dir, 'policy/restore.json'),
            JSON.stringify({ revisionRef: inspect.history[0] }),
          );
        }
      }),
    ],
    bindings: {
      editor: { plugin: 'agent.strategy', config: {} },
      worker: { plugin: worker.id, config: { size: 5 } },
    },
    reflection: { configFile: './reflection.yaml' },
    budget: { operations: 80 },
    policy: {
      state_schema: {
        type: 'object',
        properties: { incumbent: { type: 'string' } },
        additionalProperties: false,
      },
      state: { incumbent: 'C3' },
      steps: [
        {
          id: 'search',
          type: 'loop',
          maxIterations: 4,
          steps: [
            invoke('work', 'worker', '${{ state }}'),
            { type: 'state', id: 'save', state: { incumbent: 'C6' } },
          ],
        },
      ],
      output: '${{ state }}',
    },
  });
  t.after(f.dispose);
  await writeFile(
    join(f.manager.rootDirectory, 'reflection.yaml'),
    JSON.stringify({
      implementation: { config: { agentRef: 'editor' } },
      trigger: { every: 1 },
      targets: { policy: true, state: true, config: '*' },
    }),
  );
  const result = await f.run();
  const runs = await f.manager.facts.list('evolution-runs');
  assert.deepEqual(
    runs.map((r) => r.status).sort(),
    ['activated', 'activated', 'activated', 'no-change'],
    JSON.stringify(runs.map((r) => r.reason)),
  );
  assert.equal(runs.filter((r) => r.restoredFrom).length, 2);
  assert.deepEqual(seen, [
    { input: { incumbent: 'C3' }, size: 5 },
    { input: { incumbent: 'C6', extra: 0 }, size: 10 },
    { input: { incumbent: 'C6' }, size: 5 },
    { input: { incumbent: 'C6', extra: 1 }, size: 10 },
  ]);
  assert.deepEqual(result.output, { incumbent: 'C6', extra: 2 });
});

test('resume uses a committed switch without repeating the proposal or initializing new state twice', async (t) => {
  let edits = 0,
    work = 0;
  const f = await managerFixture(
    async () => {
      work++;
      if (work === 2) throw new Error('interrupted revised work');
      return {};
    },
    {
      plugins: [
        reflectionDefinition,
        editor(async (dir) => {
          edits++;
          const draft = await read(dir, 'policy/flow.json');
          draft.steps = [
            ...list(draft),
            {
              type: 'state',
              id: 'count',
              state: { extra: '${{ state.extra + 1 }}' },
            },
            invoke('later', 'driver'),
          ];
          const state = await read(dir, 'policy/state.json');
          object(state.state_schema).properties = {
            extra: { type: 'integer' },
          };
          object(state.state).extra = 0;
          await writeFile(join(dir, 'policy/flow.json'), JSON.stringify(draft));
          await writeFile(
            join(dir, 'policy/state.json'),
            JSON.stringify(state),
          );
        }),
      ],
      bindings: { editor: { plugin: 'agent.strategy', config: {} } },
      reflection: { configFile: './reflection.yaml' },
      policy: {
        output: '${{ state }}',
        partial_output: { value: '${{ state }}', schema: { type: 'object' } },
      },
    },
  );
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify({
      implementation: { config: { agentRef: 'editor' } },
      targets: { policy: true, state: true },
      trigger: { on: 'after-step', step: 'drive', every: 1 },
    }),
  );
  await assert.rejects(f.run(), /interrupted revised work/);
  assert.deepEqual((await f.manager.get('test')).partialOutput, { extra: 1 });
  const runtime = join(f.manager.directory, 'experiments/test/runtime');
  const entries = join(runtime, 'checkpoints/entries');
  let corrupted = 0;
  for (const path of await readdir(entries)) {
    const entry = await read(entries, path);
    if (entry.path === 'steps/count') {
      object(entry.value).patch = { extra: 999 };
      await writeFile(join(entries, path), JSON.stringify(entry));
      corrupted++;
    }
  }
  assert.equal(corrupted, 1);
  await rm(join(entries, 'test.0.json'));
  await rm(join(runtime, 'activations'), { recursive: true });
  await rm(join(runtime, 'checkpoints/triggers'), { recursive: true });
  await writeFile(join(root, 'reflection.yaml'), 'invalid: true');
  const result = await f.manager.run(join(root, 'recipe.yaml'), {
    id: 'test',
    resume: true,
  });
  assert.deepEqual(result.output, { extra: 1 });
  assert.equal(work, 3);
  assert.equal(edits, 1);
  assert.equal((await f.manager.facts.list('evolution-runs')).length, 1);
});

test('renamed validation data, whole State and derived summaries stay out of Reflection while an independent field remains visible', async (t) => {
  const worker: OperationDefinition = {
    id: 'test.observe',
    contract: defineContract({
      id: 'contract.observe',
      input_schema: {},
      output_schema: {},
    }),
    configSchema: {},
    create: async () => ({
      async execute(input) {
        const data = object(input);
        return {
          note: data.taskIds
            ? 'withheld-feedback'
            : (data.note ?? 'public-signal'),
        };
      },
      async dispose() {},
    }),
  };
  const f = await managerFixture(async () => ({}), {
    plugins: [worker, reflectionDefinition, editor(async () => {})],
    bindings: {
      editor: { plugin: 'agent.strategy', config: {} },
      observer: { plugin: worker.id, config: {} },
    },
    reflection: { configFile: './reflection.yaml' },
    budget: { operations: 80 },
    policy: {
      config_schema: {
        type: 'object',
        properties: {
          dataset: {
            type: 'object',
            default: {
              trainTaskIds: ['train'],
              validationTaskIds: ['private'],
            },
          },
        },
      },
      state_schema: {
        type: 'object',
        properties: { public: { type: 'string' }, held: { type: 'string' } },
      },
      state: { public: '', held: '' },
      steps: [
        invoke('quick_validate', 'observer', { taskIds: ['private'] }),
        invoke('allowed', 'observer'),
        {
          id: 'store',
          type: 'state',
          state: {
            held: '${{ steps.quick_validate.output.note }}',
            public: '${{ steps.allowed.output.note }}',
          },
        },
        invoke('copy', 'observer', '${{ state }}'),
        invoke('summary', 'observer', {
          note: '${{ steps.copy.output.note }}',
        }),
        invoke('separate', 'observer', { note: '${{ state.public }}' }),
        {
          id: 'gate',
          type: 'if',
          if: '${{ state.held != null }}',
          then: { steps: [invoke('derived', 'observer')] },
        },
      ],
      output: {},
    },
  });
  t.after(f.dispose);
  await writeFile(
    join(f.manager.rootDirectory, 'reflection.yaml'),
    JSON.stringify({
      implementation: { config: { agentRef: 'editor' } },
      trigger: { every: 1 },
      targets: { policy: true },
    }),
  );
  await f.run();
  const calls = await f.manager.facts.list('calls');
  const snapshots = await f.manager.facts.list('evidence-views');
  assert.equal(snapshots.length, 1);
  const ids = snapshots[0]!.callIds;
  assert.ok(Array.isArray(ids));
  assert.deepEqual(
    ids.map((id) => calls.find((c) => c.callId === id)?.path).sort(),
    ['steps/allowed', 'steps/separate'],
  );
  assert.doesNotMatch(
    JSON.stringify(snapshots),
    /withheld-feedback|quick_validate/,
  );
  assert.match(JSON.stringify(snapshots), /public-signal/);
});

for (const at of ['before', 'after'])
  test(
    'interruption ' +
      at +
      ' joint publication preserves exactly one proposal, activation and charge',
    async (t) => {
      let edits = 0,
        work = 0;
      const f = await managerFixture(async () => ({ n: ++work }), {
        plugins: [
          reflectionDefinition,
          editor(async (dir) => {
            edits++;
            const draft = await read(dir, 'policy/flow.json');
            draft.steps = [...list(draft), invoke('continued', 'driver')];
            draft.output = '${{ steps.continued.output }}';
            await writeFile(
              join(dir, 'policy/flow.json'),
              JSON.stringify(draft),
            );
          }),
        ],
        reflection: { configFile: './reflection.yaml' },
        bindings: { editor: { plugin: 'agent.strategy', config: {} } },
      });
      t.after(f.dispose);
      const root = f.manager.rootDirectory;
      await writeFile(
        join(root, 'reflection.yaml'),
        JSON.stringify({
          implementation: { config: { agentRef: 'editor' } },
          targets: { policy: true },
          trigger: { on: 'after-step', step: 'drive', every: 1 },
        }),
      );
      const records = f.manager.records('test');
      const write = records.write.bind(records);
      records.write = async (kind, key, value) => {
        if (
          (at === 'before' &&
            kind === 'activations' &&
            String(value.activationId).startsWith('evolution-')) ||
          (at === 'after' &&
            kind === 'evolution-runs' &&
            value.status === 'activated')
        )
          throw new Error('interrupted publication');
        await write(kind, key, value);
      };
      await assert.rejects(f.run(), /interrupted publication/);
      records.write = write;
      assert.equal(work, 1);
      const before = object((await f.manager.get('test')).usage);
      const result = await f.manager.run(join(root, 'recipe.yaml'), {
        id: 'test',
        resume: true,
      });
      assert.deepEqual(result.output, { n: 2 });
      assert.equal(edits, 1);
      assert.equal(
        object(result.usage).operations,
        Number(before.operations) + 1,
      );
      assert.deepEqual(
        (await f.manager.facts.list('evolution-runs')).map((r) => r.status),
        ['activated'],
      );
      assert.equal(
        (await f.manager.facts.list('revisions')).filter(
          (r) => r.kind === 'generated',
        ).length,
        1,
      );
    },
  );

test('independent experiments reuse the same strategy from a committed revision or a portable package', async (t) => {
  const observations: JsonObject[] = [];
  const worker: OperationDefinition = {
    id: 'demo.versioned',
    contract: defineContract({
      id: 'contract.versioned',
      input_schema: {},
      output_schema: {},
    }),
    configSchema: {
      type: 'object',
      required: ['size', 'prompt'],
      properties: {
        size: { type: 'integer', minimum: 1, 'x-rsi-tunable': true },
        prompt: { type: 'string', 'x-rsi-path': 'file' },
        apiKey: { type: 'string' },
        skills: {
          type: 'array',
          items: { type: 'string', 'x-rsi-path': 'directory' },
        },
      },
    },
    async create(config) {
      const text = await readFile(string(config.prompt), 'utf8');
      assert.ok(Array.isArray(config.skills));
      assert.deepEqual(await readdir(string(config.skills[0])), []);
      assert.equal(
        await readFile(join(string(config.skills[1]), 'SKILL.md'), 'utf8'),
        'Keep imports.',
      );
      return {
        async execute() {
          const record = { size: config.size!, text };
          observations.push(record);
          return record;
        },
        async dispose() {},
      };
    },
  };
  const setup = () =>
    managerFixture(async () => ({}), {
      plugins: [
        worker,
        reflectionDefinition,
        editor(async (dir) => {
          const flow = await read(dir, 'policy/flow.json');
          const state = await read(dir, 'policy/state.json');
          object(state.state_schema).properties = { n: { type: 'integer' } };
          object(state.state).n = 0;
          flow.steps = [
            ...list(flow),
            {
              id: 'increment',
              type: 'state',
              state: { n: '${{ state.n + 1 }}' },
            },
            invoke('use', 'worker'),
          ];
          await writeFile(join(dir, 'policy/flow.json'), JSON.stringify(flow));
          await writeFile(
            join(dir, 'policy/state.json'),
            JSON.stringify(state),
          );
          await writeFile(
            join(dir, 'parameters/worker.json'),
            JSON.stringify({ '/size': 10 }),
          );
          await writeFile(
            join(dir, 'resources/worker/prompt'),
            'Revised instructions.',
          );
        }),
      ],
      policy: { output: '${{ state }}' },
      bindings: {
        editor: { plugin: 'agent.strategy', config: {} },
        worker: {
          plugin: worker.id,
          config: {
            size: 3,
            prompt: './prompt.md',
            skills: ['./empty', './rules'],
            apiKey: 'PRIVATE_VALUE',
          },
        },
      },
      reflection: { configFile: './reflection.yaml' },
    });
  const original = await setup(),
    independent = await setup();
  t.after(original.dispose);
  t.after(independent.dispose);
  const root = original.manager.rootDirectory;
  await writeFile(join(root, 'prompt.md'), 'Old instructions.');
  await mkdir(join(root, 'empty'));
  await mkdir(join(root, 'rules'));
  await writeFile(join(root, 'rules', 'SKILL.md'), 'Keep imports.');
  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify({
      implementation: { config: { agentRef: 'editor' } },
      targets: {
        policy: true,
        state: true,
        config: { worker: ['/size'] },
        include: { worker: ['prompt', 'skills'] },
      },
      trigger: { on: 'after-step', step: 'drive', every: 1 },
    }),
  );
  const source = await original.run();
  const [run] = await original.manager.facts.list('evolution-runs');
  assert.equal(run?.status, 'activated', String(run?.reason));
  assert.deepEqual(source.output, { n: 1 });
  const ref = string(run.reflectionRevisionRef);
  const folder = join(independent.manager.rootDirectory, 'strategy');
  await original.manager.exportStrategy(ref, folder);
  const payload = await readFile(join(folder, 'strategy.json'), 'utf8');
  assert.ok(!payload.includes(root));
  assert.doesNotMatch(
    payload,
    /PRIVATE_VALUE|boundary|evolutionId|initialCandidateRef/,
  );
  const start = async (
    f: typeof original,
    id: string,
    policy: JsonObject,
    bindings: JsonObject = {},
  ) => {
    const path = join(f.manager.rootDirectory, id + '.yaml');
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 'rsi.recipe/v1',
        id,
        watchdog: false,
        application: { plugin: 'test.application' },
        policy,
        bindings,
      }),
    );
    return f.manager.run(path, { id });
  };
  const local = { id: 'test.policy', revision: ref };
  const portable = { package: './strategy' };
  const first = await start(original, 'local', local);
  const second = await start(independent, 'portable', portable);
  assert.deepEqual(first.output, { n: 1 });
  assert.deepEqual(second.output, first.output);
  assert.equal(first.reflectionEnabled, false);
  assert.deepEqual(await independent.manager.facts.list('evolution-runs'), []);
  assert.equal(
    object(
      (await independent.manager.facts.read('definitions', 'portable'))
        .strategyOrigin,
    ).revision,
    ref,
  );
  const replacement = { worker: { config: { size: 5 } } };
  await assert.rejects(
    start(original, 'implicit', local, replacement),
    /Conflicting binding/,
  );
  await assert.rejects(
    start(original, 'wrong', local, { worker: { plugin: 'test.driver' } }),
    /Incompatible strategy plugin/,
  );
  await start(original, 'override', {
    ...local,
    overrides: { bindings: replacement },
  });
  await start(original, 'again', local);
  assert.deepEqual(
    observations.map((o) => o.size),
    [10, 10, 10, 5, 10],
  );
  assert.ok(observations.every((o) => o.text === 'Revised instructions.'));
  await writeFile(
    join(independent.manager.rootDirectory, 'own.md'),
    'Independent instructions.',
  );
  await start(independent, 'different-resource', {
    ...portable,
    overrides: { bindings: { worker: { config: { prompt: './own.md' } } } },
  });
  assert.equal(observations.at(-1)?.text, 'Independent instructions.');
  const document = object(JSON.parse(payload));
  const manifest = object(document.manifest);
  const skills = object(object(object(manifest.bindings).worker).resources);
  object(skills['/skills/0']).path = '../escape';
  await writeFile(
    join(folder, 'strategy.json'),
    JSON.stringify({ manifest, digest: digest(manifest) }),
  );
  await assert.rejects(
    start(independent, 'invalid-path', portable),
    /Invalid artifact file path/,
  );
  await writeFile(
    join(folder, 'strategy.json'),
    payload.replace('demo.versioned', 'demo.other'),
  );
  await assert.rejects(
    start(independent, 'tampered', portable),
    /digest mismatch/,
  );
});

test('an unknown business outcome blocks automatic replay and keeps the charge', async (t) => {
  let work = 0;
  const f = await managerFixture(
    async () => {
      work++;
      throw Object.assign(new Error('delivery not acknowledged'), {
        status: 'unknown',
      });
    },
    {
      reflection: true,
      plugins: [reflectionDefinition, editor(async () => {})],
      bindings: { editor: { plugin: 'agent.strategy', config: {} } },
    },
  );
  t.after(f.dispose);
  await assert.rejects(f.run(), /delivery not acknowledged/);
  const before = object((await f.manager.get('test')).usage);
  await assert.rejects(
    f.manager.run(join(f.manager.rootDirectory, 'recipe.yaml'), {
      id: 'test',
      resume: true,
    }),
    /unconfirmed outcome/,
  );
  assert.equal(work, 1);
  assert.equal(
    object((await f.manager.get('test')).usage).operations,
    before.operations,
  );
});

async function generatedProjection(t: TestContext) {
  const loaded: string[] = [];
  const worker: OperationDefinition = {
    id: 'test.resource',
    contract: defineContract({
      id: 'contract.resource',
      input_schema: {},
      output_schema: {},
    }),
    configSchema: {
      type: 'object',
      properties: { prompt: { type: 'string', 'x-rsi-path': 'file' } },
    },
    async create(config) {
      const text = await readFile(string(config.prompt), 'utf8');
      loaded.push(text);
      return {
        async execute() {
          if (loaded.length === 1) throw new Error('retry this call');
          return { text };
        },
        async dispose() {},
      };
    },
  };
  const f = await managerFixture(async () => ({}), {
    plugins: [
      worker,
      reflectionDefinition,
      editor(async (dir) => {
        await writeFile(join(dir, 'resources/worker/prompt'), 'new');
      }),
    ],
    bindings: {
      editor: { plugin: 'agent.strategy', config: {} },
      worker: { plugin: worker.id, config: { prompt: './instructions.md' } },
    },
    reflection: { configFile: './reflection.yaml' },
    policy: {
      steps: [invoke('observe', 'driver'), invoke('work', 'worker')],
      output: '${{ steps.work.output }}',
    },
  });
  t.after(f.dispose);
  const root = f.manager.rootDirectory;
  await writeFile(join(root, 'instructions.md'), 'old');
  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify({
      trigger: { on: 'before-step', step: 'work', every: 1 },
      targets: { include: { worker: ['prompt'] } },
    }),
  );
  await assert.rejects(f.run(), /retry this call/);
  const [run] = await f.manager.facts.list('evolution-runs');
  assert.equal(run?.status, 'activated', String(run?.reason));
  const dir = join(
    f.manager.directory,
    'experiments/test/revisions',
    string(run.reflectionRevisionRef),
    'resources',
  );
  const resume = (signal?: AbortSignal) =>
    f.manager.run(join(root, 'recipe.yaml'), {
      id: 'test',
      resume: true,
      signal,
    });
  return { root, dir, loaded, resume };
}

test('resume verifies generated prompts and restores a missing projection from its committed tree', async (t) => {
  const { root, dir, loaded, resume } = await generatedProjection(t);
  await writeFile(join(dir, 'resources/worker/prompt'), 'changed on disk');
  await assert.rejects(resume(), /differ from the committed snapshot/);
  await rm(dir, { recursive: true });
  const result = await resume();
  assert.deepEqual(result.output, { text: 'new' });
  assert.deepEqual(loaded, ['new', 'new']);
  assert.equal(await readFile(join(root, 'instructions.md'), 'utf8'), 'old');
});

for (const [scenario, expected, count] of [
  ['transient', undefined, 3],
  ['persistent', /busy projection/, 7],
  ['occupied', /Reflection revision destination changed/, 1],
  ['cancelled', /cancelled projection/, 1],
] as const) {
  test(`Reflection projection publication handles a busy destination (${scenario})`, async (t) => {
    const { dir, loaded, resume } = await generatedProjection(t);
    await rm(dir, { recursive: true });
    const controller = new AbortController();
    const rename = fs.promises.rename;
    const attempts: string[] = [];
    const mocked = t.mock.method(
      fs.promises,
      'rename',
      async (...args: Parameters<typeof rename>): Promise<void> => {
        if (args[1] === dir) {
          const staging = String(args[0]);
          attempts.push(staging);
          assert.equal(
            await readFile(join(staging, 'resources/worker/prompt'), 'utf8'),
            'new',
          );
          if (scenario === 'occupied' && attempts.length === 1)
            await mkdir(dir);
          if (scenario === 'cancelled')
            controller.abort(new Error('cancelled projection'));
          if (scenario === 'persistent' || attempts.length <= 2)
            throw Object.assign(new Error('busy projection'), {
              code: attempts.length === 1 ? 'EPERM' : 'EBUSY',
            });
        }
        await rename(...args);
      },
    );
    syncBuiltinESMExports();
    try {
      const result = resume(controller.signal);
      if (expected) {
        await assert.rejects(result, expected);
        assert.deepEqual(loaded, ['new']);
      } else {
        assert.deepEqual((await result).output, { text: 'new' });
        assert.deepEqual(loaded, ['new', 'new']);
      }
      assert.equal(attempts.length, count);
      assert.equal(new Set(attempts).size, 1);
      if (scenario === 'occupied') assert.deepEqual(await readdir(dir), []);
      assert.deepEqual(
        await readdir(dirname(dir)),
        expected && scenario !== 'occupied' ? [] : ['resources'],
      );
    } finally {
      mocked.mock.restore();
      syncBuiltinESMExports();
    }
  });
}

test('a lost State artifact and local copy fall back to previous progress without repeating later effects', async (t) => {
  let calls = 0;
  const saved = 'x'.repeat(7000);
  const f = await managerFixture(
    async () => {
      calls++;
      if (calls === 3) throw new Error('stop before completion');
      return { label: saved };
    },
    {
      reflection: true,
      plugins: [reflectionDefinition, editor(async () => {})],
      bindings: { editor: { plugin: 'agent.strategy', config: {} } },
      policy: {
        state_schema: {
          type: 'object',
          properties: { value: { type: 'string' } },
        },
        state: { value: '' },
        steps: [
          invoke('prior', 'driver'),
          {
            type: 'state',
            id: 'remember',
            state: { value: '${{ steps.prior.output.label }}' },
          },
          invoke('committed', 'driver'),
          invoke('later', 'driver'),
        ],
        output: '${{ state }}',
      },
    },
  );
  t.after(f.dispose);
  await assert.rejects(f.run(), /stop before completion/);
  const before = object((await f.manager.get('test')).usage);
  const experiment = join(f.manager.directory, 'experiments/test');
  const entries = join(experiment, 'runtime/checkpoints/entries');
  let lost = '';
  for (const file of await readdir(entries)) {
    const entry = await read(entries, file);
    if (entry.path === 'steps/remember') {
      lost = file;
      await rm(join(entries, file));
      await rm(join(experiment, 'artifacts', digest(entry) + '.json'));
    }
  }
  assert.ok(lost);
  const result = await f.manager.run(
    join(f.manager.rootDirectory, 'recipe.yaml'),
    { id: 'test', resume: true },
  );
  assert.deepEqual(result.output, { value: saved });
  assert.equal(calls, 4);
  assert.equal(object(result.usage).operations, Number(before.operations) + 1);
  assert.equal((await read(entries, lost)).path, 'steps/remember');
  assert.match(
    await readFile(join(experiment, 'history.jsonl'), 'utf8'),
    /checkpoint.recovered/,
  );
});
