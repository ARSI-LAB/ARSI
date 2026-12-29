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
import test from 'node:test';
import { join } from 'node:path';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';
import { GlobalReader } from '../../src/runtime/evolution/global-reader.js';
import { parseLockedConfig } from '../../src/runtime/evolution/schema.js';
import { memoryFixture } from '../helpers/memory-runtime.js';
import {
  messageData,
  registerMemory,
  scriptedAgent,
  submit,
} from '../helpers/memory-agent.js';
import { object, string } from '../../src/shared/json.js';
import type { AgentHandler } from '../helpers/memory-agent.js';
import type {
  AgentOutput,
  RuntimeContext,
  JsonObject,
} from '../../src/contracts/index.js';
import { AgentSessionUnavailableError } from '../../src/contracts/runtime/errors.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { editLibrary } from '../../src/runtime/services/experience-library.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import { backfillMemory } from '../../src/runtime/evolution/memory-backfill.js';

const readTools = [
  'session_index',
  'session_query',
  'global_index',
  'global_query',
];
const message = 'Optimize the batch.';
async function business(ctx: RuntimeContext): Promise<JsonObject> {
  const cwd = await prepareAgentProject(ctx, 'Work on this task', {}, [], []);
  const result = await ctx.invokeAgent('backend', { message, cwd });
  assert.ok(!result.toolCalls?.length);
  return {
    rationale: result.text,
    privateData: 'hidden',
    apiKey: 'not for delivery',
  };
}

test('manual replacement and cold resume keep Memory on the initial Agent while business calls use the new configuration', async (t) => {
  const calls: string[] = [];
  const f = await memoryFixture(
    t,
    async (ctx) => {
      await assert.rejects(
        ctx.invokeAgent('_memoryAgent', { cwd: ctx.directory, message }),
        /System binding/,
      );
      return business(ctx);
    },
    async (input, ctx, config) => {
      if (input.tools?.some((tool) => tool.name === 'submit_result')) {
        calls.push('memory-' + config.model);
        return submit(ctx, { findings: [], tasks: [] });
      }
      calls.push('business-' + config.model);
      return { text: 'ok' };
    },
    { trigger: { on: 'session-completed', every: 1 } },
    1,
    "await ctx.checkpoint();throw new Error('replace current strategy');",
  );
  await assert.rejects(f.run(), /replace current strategy/);
  const target = join(f.manager.rootDirectory, 'review');
  await f.manager.exportStrategy('test', target);
  const file = join(target, 'config.json');
  const config = object(JSON.parse(await readFile(file, 'utf8')));
  object(object(object(config.bindings).backend).config).model = 'revised';
  await writeFile(file, JSON.stringify(config));
  await writeFile(
    join(target, 'policy.ts'),
    `import {definePolicy} from 'arsi/policy';
    export default definePolicy({id:'test.policy',async run(ctx){
      await ctx.session.run('trial',async()=>{await ctx.invoke('driver',{});ctx.state.ran=Number(ctx.state.ran??0)+1});
      if(ctx.state.ran===1)throw new Error('interrupt after Memory');
      return {};
    }});`,
  );
  await assert.rejects(
    f.manager.run('', { id: 'test', resume: true, replaceStrategy: target }),
    /interrupt after Memory/,
  );
  assert.deepEqual(calls, ['business-revised', 'memory-original']);
  assert.equal(
    (await f.manager.run('', { id: 'test', resume: true })).status,
    'succeeded',
  );
  assert.deepEqual(calls, [
    'business-revised',
    'memory-original',
    'business-revised',
    'memory-original',
  ]);
});

type Route = 'empty' | 'direct' | 'delegated' | 'insufficient' | 'combined';
function stages(route: Route, events: string[]): AgentHandler {
  return async (request, ctx) => {
    assert.deepEqual(
      request.tools?.map((t) => t.name),
      [...readTools, 'submit_result'],
    );
    assert.match(request.message, /Memory tools are available/);
    assert.doesNotMatch(request.message, /write_session_note/);
    const data = messageData(request.message);
    if (Array.isArray(data.findings)) {
      events.push('organizer');
      const ids = data.findings.map((f) => object(f).id!);
      await assert.rejects(
        ctx.callAgentTool('submit_result', {
          topics: [
            {
              id: 'I09',
              category: 'Test',
              topic: 'Latency',
              summary: 'Check P99',
              findings: ['forged'],
            },
          ],
          report: 'Invalid',
        }),
        /finding/,
      );
      return submit(ctx, {
        topics: [
          {
            id: 'I09',
            category: 'Evaluation',
            topic: 'Latency',
            summary: 'Check P99',
            findings: ids,
          },
        ],
        report: 'Recorded.',
      });
    }
    const lead = Array.isArray(data.overview);
    events.push(lead ? 'lead' : 'analyzer');
    if (lead) {
      assert.equal(data.calls, undefined);
      assert.doesNotMatch(request.message, /call-|steps\/looping/);
    } else {
      assert.deepEqual(object(data.task).sessions, ['default']);
    }
    const tasks =
      lead && ['delegated', 'combined', 'insufficient'].includes(route)
        ? [
            { id: 'T1', question: 'Check latency.', sessions: ['default'] },
            { id: 'T2', question: 'Check correctness.', sessions: ['default'] },
          ]
        : [];
    const findings: JsonObject[] = [];
    if (
      route === 'combined' ||
      route === 'direct' ||
      (route === 'delegated' && !lead)
    ) {
      const results = object(
        await ctx.callAgentTool('session_query', { binding: 'driver' }),
      );
      assert.ok(Array.isArray(results.items) && results.items.length);
      const { id, sessionId } = object(results.items[0]);
      const proof = object(
        await ctx.callAgentTool('session_query', { sessionId, id }),
      );
      assert.ok(proof.evidence);
      const finding = {
        finding: lead
          ? 'Check short requests'
          : 'Confirm ' + string(object(data.task).id),
        conditions: { model: 'HSTU' },
        evidence: [proof.evidence],
      };
      findings.push(finding);
      await assert.rejects(
        ctx.callAgentTool('submit_result', {
          ...(lead ? { tasks } : {}),
          findings: [{ ...finding, evidence: ['unknown'] }],
        }),
        /supporting/,
      );
    }
    return submit(ctx, { ...(lead ? { tasks } : {}), findings });
  };
}

for (const [route, expected, count] of [
  ['empty', ['lead'], 0],
  ['direct', ['lead', 'organizer'], 1],
  ['delegated', ['lead', 'analyzer', 'analyzer', 'organizer'], 2],
  ['combined', ['lead', 'analyzer', 'analyzer', 'organizer'], 3],
  ['insufficient', ['lead', 'analyzer', 'analyzer'], 0],
] as const) {
  test('policy completion uses the ' + route + ' path once', async (t) => {
    const events: string[] = [];
    const f = await memoryFixture(
      t,
      async () => ({ avg: 1 }),
      stages(route, events),
      {},
      3,
    );
    const result = await f.run();
    const runs = await f.manager.records('test').list('evolution-runs');
    assert.equal(result.status, 'succeeded');
    assert.equal(runs.length, 1, JSON.stringify(runs));
    const run = runs[0]!;
    assert.equal(
      run.status,
      count ? 'updated' : 'no-change',
      JSON.stringify(run),
    );
    assert.deepEqual(events, expected);
    assert.equal(run.findingCount, count);
    assert.ok(run.sourceSnapshot);
    assert.equal(run.processedRefs, undefined);
    const snapshot = f.lib.snapshot();
    assert.deepEqual(snapshot.categories, count ? ['Evaluation'] : []);
    assert.equal(snapshot.topics[0]?.observations.length ?? 0, count);
    if (count) {
      const root = join(
        f.lib.root,
        'versions',
        string(run.globalMemoryVersion),
      );
      assert.match(
        await readFile(join(root, 'index.md'), 'utf8'),
        /Evaluation[\s\S]*I09/,
      );
      assert.match(
        await readFile(join(root, 'topics/I09.md'), 'utf8'),
        /Evidence: E01/,
      );
      const sources = object(
        JSON.parse(await readFile(join(root, 'sources.json'), 'utf8')),
      );
      assert.equal(object(sources['I09/E01']).experimentId, 'test');
      assert.match(
        string(object(object(sources['I09/E01']).reference).callId),
        /^call-/,
      );
    } else assert.equal(f.lib.head().version, null);
  });
}

test('Lead sees the experiment goal but receives no bulk Policy inputs or long descriptions', async (t) => {
  const f = await memoryFixture(
    t,
    async () => ({}),
    async (input, ctx) => {
      const data = messageData(input.message);
      const experiment = object(object(data.constraints).experiment);
      assert.equal(experiment.goal, 'Reduce latency');
      assert.equal(string(experiment.description).length, 512);
      assert.doesNotMatch(input.message, /unrelated task|private sample/);
      return submit(ctx, { tasks: [], findings: [] });
    },
  );
  const file = join(f.manager.rootDirectory, 'recipe.yaml');
  const recipe = object(parse(await readFile(file, 'utf8')));
  recipe.description = 'a'.repeat(600) + 'unrelated task';
  object(recipe.policy).input = {
    goal: 'Reduce latency',
    dataset: ['private sample'.repeat(1000)],
  };
  await writeFile(file, stringify(recipe));
  await f.run();
  const [run] = await f.manager.records('test').list('evolution-runs');
  assert.equal(run.status, 'no-change', String(run.reason));
});

test('downstream Policy categories seed an empty library once and respect restricted views', async (t) => {
  const indexes: string[] = [];
  const f = await managerFixture(business, {
    register: registerMemory,
    plugins: [
      scriptedAgent(async (_input, ctx) => {
        indexes.push(
          string(object(await ctx.callAgentTool('global_index', {})).index),
        );
        return { text: 'done' };
      }),
    ],
    bindings: { backend: { plugin: 'test.backend', config: {} } },
    policy: {
      defaults: {
        memory: {
          categories: ['Local checks', 'Review'],
          evidence: { view: 'execution' },
          dreaming: false,
        },
      },
    },
  });
  t.after(f.dispose);
  const lib = new ExperienceLibrary(f.manager.directory);
  assert.equal((await f.run()).status, 'succeeded');
  assert.deepEqual(lib.snapshot(), {
    categories: ['Local checks', 'Review'],
    topics: [],
  });
  assert.match(indexes[0], /Local checks[\s\S]*Review/);
  lib.write((state) => {
    state.categories = ['Local checks', 'Restricted heading'];
  });
  const edited = lib.head().version;
  await f.manager.run(join(f.manager.rootDirectory, 'recipe.yaml'), {
    id: 'later',
  });
  assert.equal(lib.head().version, edited);
  assert.match(indexes[1], /Local checks/);
  assert.doesNotMatch(indexes[1], /Review|Restricted heading/);
});

test('disabled Memory leaves a business tool with the same name and the task untouched', async (t) => {
  const tool = {
    name: 'global_query',
    description: 'Look up a product.',
    inputSchema: { type: 'object' },
  };
  let calls = 0;
  const f = await managerFixture(
    async (ctx) => {
      const cwd = await prepareAgentProject(
        ctx,
        'Work on this task',
        {},
        [],
        [],
      );
      return ctx.invokeAgent('backend', { cwd, message, tools: [tool] });
    },
    {
      plugins: [
        scriptedAgent(async (input) => {
          calls++;
          assert.equal(input.message, message);
          assert.deepEqual(input.tools, [tool]);
          return { text: 'done' };
        }),
      ],
      bindings: { backend: { plugin: 'test.backend', config: {} } },
    },
  );
  t.after(f.dispose);
  await f.run();
  assert.equal(calls, 1);
});

test('a text-only worker receives no Memory tools or guidance alongside a regular Agent', async (t) => {
  const seen: string[] = [];
  const f = await managerFixture(
    async (ctx) => {
      const cwd = await prepareAgentProject(ctx, 'Edit', {}, [], []);
      await ctx.invokeAgent('plain', { cwd, message });
      await ctx.invokeAgent('backend', { cwd, message });
      return {};
    },
    {
      register: registerMemory,
      bindings: {
        plain: { plugin: 'agent.pi', config: { textOnly: true } },
        backend: { plugin: 'test.backend', config: {} },
      },
      plugins: [
        {
          ...scriptedAgent(async (input) => {
            seen.push('plain');
            assert.equal(input.message, message);
            assert.equal(input.tools, undefined);
            return { text: 'done' };
          }),
          id: 'agent.pi',
          configSchema: {
            type: 'object',
            properties: { textOnly: { type: 'boolean' } },
          },
        },
        scriptedAgent(async (input) => {
          seen.push('backend');
          assert.deepEqual(
            input.tools?.map((tool) => tool.name),
            readTools,
          );
          assert.match(input.message, /Memory tools are available/);
          return { text: 'done' };
        }),
      ],
      policy: { defaults: { memory: { configFile: './memory.yaml' } } },
    },
  );
  t.after(f.dispose);
  await writeFile(
    join(f.manager.rootDirectory, 'memory.yaml'),
    'dreaming: false\n',
  );
  await f.run();
  assert.deepEqual(seen, ['plain', 'backend']);
});

test('an excluded caller receives neither Memory tools nor guidance', async (t) => {
  let calls = 0;
  const f = await memoryFixture(
    t,
    business,
    async (input) => {
      calls++;
      assert.equal(input.message, message);
      assert.equal(input.tools, undefined);
      return { text: 'done' };
    },
    { dreaming: false, targets: { exclude: ['driver'] } },
    1,
  );
  await f.run();
  assert.equal(calls, 1);
});

test('an expired session gets one fresh Memory introduction on fallback', async (t) => {
  const prompts: string[] = [];
  const f = await memoryFixture(
    t,
    async (ctx) => {
      const cwd = await prepareAgentProject(
        ctx,
        'Work on this task',
        {},
        [],
        [],
      );
      return ctx.invokeAgent(
        'backend',
        { cwd, message },
        {
          maxSupplements: 1,
          missingDelivery: (_, text) =>
            text === 'done' ? undefined : 'Finish the task.',
        },
      );
    },
    async (input): Promise<AgentOutput> => {
      prompts.push(input.message);
      if (prompts.length === 1)
        return { text: 'partial', sessionId: 'expired' };
      if (input.sessionId) throw new AgentSessionUnavailableError('expired');
      return { text: 'done' };
    },
    { dreaming: false },
    1,
  );
  await f.run();
  assert.equal(prompts.length, 3);
  assert.ok(prompts[0]!.endsWith(message));
  assert.doesNotMatch(prompts[1]!, /global_query|Memory tools/);
  assert.match(prompts[1]!, /Delivery supplement 1 of 1/);
  assert.ok(prompts[2]!.startsWith(prompts[0]! + '\n\n'));
  assert.equal(prompts[2]!.split('global_query').length, 2);
});

test('read-only guidance allows zero queries and keeps the active call hidden and the library pinned', async (t) => {
  let calls = 0;
  const f = await memoryFixture(
    t,
    business,
    async (input, ctx) => {
      assert.ok(input.message.endsWith('\n\n' + message));
      for (const name of readTools)
        assert.equal(input.message.split(name).length, 2);
      assert.match(input.message, /decide whether, when, and how/i);
      assert.match(input.message, /hypotheses/);
      assert.doesNotMatch(
        input.message,
        /write_session_note|Original|Future|hidden|not for delivery/,
      );
      assert.ok(!('memory' in input));
      assert.deepEqual(
        input.tools?.map((tool) => tool.name),
        readTools,
      );
      assert.equal(ctx.bindingId, 'backend');
      if (++calls === 1) {
        editLibrary(ctx.dataDirectory, {
          library: 'default',
          op: 'create',
          topic: 'New',
          first: { finding: 'Future' },
        });
        return { text: 'earlier' };
      }
      const index = object(await ctx.callAgentTool('global_index', {}));
      assert.match(string(index.index), /Original/);
      assert.doesNotMatch(string(index.index), /Future|New/);
      const results = object(
        await ctx.callAgentTool('session_query', { binding: 'driver' }),
      );
      assert.ok(Array.isArray(results.items));
      assert.equal(results.items.length, 1);
      const first = object(results.items[0]);
      const detail = object(
        await ctx.callAgentTool('session_query', {
          sessionId: first.sessionId,
          id: first.id,
        }),
      );
      assert.match(string(detail.text), /earlier/);
      assert.doesNotMatch(string(detail.text), /not for delivery|hidden/);
      await assert.rejects(
        ctx.callAgentTool('session_query', { id: first.id }),
        /string/,
      );
      await assert.rejects(
        ctx.callAgentTool('write_session_note', { text: 'No permission' }),
        /Unknown/,
      );
      return { text: 'later' };
    },
    { dreaming: false },
  );
  editLibrary(f.manager.directory, {
    library: 'default',
    op: 'create',
    topic: 'Original',
    first: { finding: 'Check' },
  });
  assert.equal((await f.run()).status, 'succeeded');
  assert.equal(calls, 2);
  assert.equal(
    (await f.manager.records('test').list('evolution-runs')).length,
    0,
  );
  const dir = join(
    f.manager.directory,
    'experiments/test/memory/sessions/default',
  );
  const index = await readFile(join(dir, 'index.md'), 'utf8');
  assert.match(index, /driver/);
  assert.doesNotMatch(index, /earlier|hidden|not for delivery/);
  const records = await f.manager.records('test').list('calls');
  const agents = records.filter((c) => c.bindingId === 'backend');
  assert.equal(agents.length, 2);
  assert.deepEqual(object(agents[0]!.metadata).memoryQueries, []);
  const queries = object(agents[1]!.metadata).memoryQueries;
  assert.ok(Array.isArray(queries));
  assert.deepEqual(
    queries.map((q) => object(q).name),
    ['global_index', 'session_query', 'session_query', 'session_query'],
  );
});

test('explicit writers append an idempotent note while ordinary backfill can rebuild the directory', async (t) => {
  let n = 0;
  const f = await memoryFixture(
    t,
    business,
    async (input, ctx) => {
      if (input.tools?.some((tool) => tool.name === 'submit_result'))
        return submit(ctx, { findings: [], tasks: [] });
      assert.ok(input.message.includes(message));
      assert.equal(input.message.split('write_session_note').length, 2);
      assert.equal(input.message.split('global_query').length, 2);
      if (!n++) {
        const note = { text: 'Unverified hypothesis' };
        const a = await ctx.callAgentTool('write_session_note', note);
        assert.deepEqual(
          await ctx.callAgentTool('write_session_note', note),
          a,
        );
        await assert.rejects(
          ctx.callAgentTool('write_session_note', {
            ...note,
            source: 'WatchDogMemory',
          }),
        );
      } else {
        const result = object(
          await ctx.callAgentTool('session_query', { source: 'AgentMemory' }),
        );
        assert.ok(Array.isArray(result.items));
        assert.equal(result.items.length, 1);
      }
      return { text: 'finished' };
    },
    { dreaming: false, session: { writers: { bindings: ['driver'] } } },
  );
  await f.run();
  const dir = join(
    f.manager.directory,
    'experiments/test/memory/sessions/default',
  );
  const index = await readFile(join(dir, 'index.md'), 'utf8');
  assert.match(index, /Preview[\s\S]*Unverified hypothesis/);
  const refs = object(
    JSON.parse(await readFile(join(dir, 'refs.json'), 'utf8')),
  );
  await unlink(join(dir, 'index.md'));
  const config = join(f.manager.rootDirectory, 'backfill.yaml');
  await writeFile(
    config,
    stringify({
      library: 'other',
      implementation: { config: { agentRef: 'backend' } },
    }),
  );
  const result = await backfillMemory(f.manager, 'test', { config });
  assert.equal(result.status, 'no-change', JSON.stringify(result));
  assert.match(
    await readFile(join(dir, 'index.md'), 'utf8'),
    /Unverified hypothesis/,
  );
  const rebuilt = object(
    JSON.parse(await readFile(join(dir, 'refs.json'), 'utf8')),
  );
  assert.deepEqual(object(rebuilt.refs).A1, object(refs.refs).A1);
});

test('A published evidence source resolves the exact measurement attempt. Only new authorized readers see a later recheck.', async (t) => {
  const f = await memoryFixture(
    t,
    async (ctx) => {
      const candidateRef = string((await ctx.facts.list('candidates'))[0]!.ref);
      const measure = await measurementFixture(ctx);
      measure.candidateRef = candidateRef;
      return {
        candidateRef,
        measurementRef: await ctx.recordMeasurement(measure),
        accepted: false,
        reason: 'short P99 failed',
      };
    },
    stages('direct', []),
    {},
    1,
  );
  await f.run();
  const records = f.manager.records('test');
  const settings = parseLockedConfig(
    'memory',
    (await records.read('definitions', 'test')).memory!,
  );
  const config = { ...settings, history: ['test'] };
  const open = (id: string) =>
    GlobalReader.open(f.manager.experimentContext(id), config);
  const original = (await records.list('measurements'))[0]!;
  const source = object(
    (await (await open('first')).query({ topicId: 'I09', evidenceId: 'E01' }))
      .source,
  );
  assert.deepEqual(source.evaluations, [
    {
      measurementRef: original.ref,
      candidateRef: original.candidateRef,
      evaluation: { type: 'call', callId: original.callId },
    },
  ]);
  const call = await records.read('calls', string(original.callId));
  await records.write('calls', 'recheck', {
    ...call,
    callId: 'recheck',
    path: 'steps/recheck',
    output: {
      candidateRef: original.candidateRef,
      measurementRef: 'measurement-repeat',
    },
  });
  await records.write('measurements', 'measurement-repeat', {
    ...original,
    ref: 'measurement-repeat',
    callId: 'recheck',
  });
  const query = { model: 'hstu', category: 'Evaluation' };
  const before = await (await open('first')).query(query);
  const after = await (await open('second')).query(query);
  assert.equal(before.version, after.version);
  assert.doesNotMatch(
    JSON.stringify(before),
    /pendingReview|measurement-repeat/,
  );
  assert.ok(Array.isArray(after.items));
  const item = object(after.items[0]);
  assert.equal(item.pendingReview, true);
  assert.equal(item.newMeasurementCount, 1);
  assert.match(JSON.stringify(item.newMeasurements), /measurement-repeat/);
  const unapproved = await GlobalReader.open(
    f.manager.experimentContext('other'),
    settings,
  );
  assert.doesNotMatch(
    JSON.stringify(await unapproved.query(query)),
    /pendingReview|measurement-repeat/,
  );
  assert.deepEqual(
    (await unapproved.query({ model: 'HSTU', hardware: 'unknown' })).items,
    [],
  );
  const restricted = await GlobalReader.open(
    f.manager.experimentContext('restricted'),
    { ...settings, evidenceView: 'execution' },
  );
  assert.doesNotMatch(
    JSON.stringify(restricted.index({})),
    /P99|Evaluation|Latency/,
  );
  await assert.rejects(
    restricted.query({ topicId: 'I09', evidenceId: 'E01' }),
    /unavailable/,
  );
  const file = join(
    f.lib.root,
    'evidence',
    f.lib.snapshot().topics[0]!.observations[0]!.evidence![0] + '.json',
  );
  await unlink(file);
  await assert.rejects(
    unapproved.query({ topicId: 'I09', evidenceId: 'E01' }),
    /Missing material/,
  );
});
