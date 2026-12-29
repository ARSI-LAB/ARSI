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
import test, { type TestContext } from 'node:test';
import { join } from 'node:path';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { stringify } from 'yaml';
import { memoryFixture } from '../helpers/memory-runtime.js';
import { measurementFixture } from '../helpers/manager-fixture.js';
import {
  messageData,
  submit,
  type AgentHandler,
} from '../helpers/memory-agent.js';
import {
  OperationRejectedError,
  type JsonObject,
  type RuntimeContext,
} from '../../src/contracts/index.js';
import { object, string } from '../../src/shared/json.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { SessionReader } from '../../src/runtime/evolution/session-reader.js';
import { candidatePatch } from '../../src/runtime/evolution/candidate-evidence.js';
import { saveIncident } from '../../src/runtime/watchdog/records.js';
import { watchdogMemory } from '../../src/runtime/evolution/memory-delivery.js';
import { activeTools } from '../../src/runtime/services/agent-execution/runtime-tools.js';
import { editLibrary } from '../../src/runtime/services/experience-library.js';
import { GlobalReader } from '../../src/runtime/evolution/global-reader.js';
import { MemoryHistory } from '../../src/runtime/evolution/memory-history.js';
import { parseLockedConfig } from '../../src/runtime/evolution/schema.js';
import {
  SessionStore,
  callReference,
  type SessionRow,
} from '../../src/runtime/storage/session-memory.js';

const source = (body: string) => `import {definePolicy} from 'arsi/policy';
export default definePolicy({
 id:'policy.memory-session',
 require:{driver:'contract.test-driver',backend:'contract.agent'},
 stateSchema:{type:'object'},outputSchema:true,
 async run(ctx){${body}}
});`;
async function setup(
  t: TestContext,
  body: string,
  execute: (ctx: RuntimeContext) => Promise<JsonObject> = async () => ({}),
  agent: AgentHandler = async () => ({ text: 'done' }),
  config: JsonObject | 'inherit' = { dreaming: false },
) {
  const f = await memoryFixture(
    t,
    execute,
    agent,
    config === 'inherit' ? {} : config,
  );
  const root = f.manager.rootDirectory;
  await writeFile(join(root, 'policy.ts'), source(body));
  await writeFile(
    join(root, 'recipe.yaml'),
    stringify({
      schemaVersion: 'rsi.recipe/v1',
      id: 'test',
      watchdog: false,
      policy: { path: '.' },
      policyExecution: { trust: 'strategy' },
      application: { plugin: 'test.application' },
      bindings: {
        driver: { plugin: 'test.driver' },
        backend: { plugin: 'test.backend', config: { model: 'original' } },
      },
      ...(config === 'inherit'
        ? {}
        : { memory: { configFile: './memory.yaml' } }),
      reflection: false,
      budget: { operations: 80 },
    }),
  );
  const records = f.manager.records('test');
  const sessionDir = (id: string) =>
    join(f.manager.directory, 'experiments/test/memory/sessions', id);
  const reader = async () => {
    const ctx = f.manager.experimentContext('test');
    const definition = await records.read('definitions', 'test');
    return SessionReader.open(
      new MemoryHistory(ctx, parseLockedConfig('memory', definition.memory!)),
    );
  };
  const resume = () =>
    f.manager.run(join(root, 'recipe.yaml'), { id: 'test', resume: true });
  return { ...f, records, sessionDir, reader, resume };
}

async function ask(ctx: RuntimeContext): Promise<JsonObject> {
  const cwd = await prepareAgentProject(ctx, 'Check receipts', {}, [], []);
  return {
    rationale: (
      await ctx.invokeAgent('backend', { cwd, message: 'Do the task.' })
    ).text,
  };
}

test('A Reflection decision needs all source Sessions even with only local links in the index', async (t) => {
  const f = await setup(
    t,
    `
    await ctx.session.run('first', async () => { await ctx.invoke('driver',{}); });
    await ctx.session.run('second', async () => { await ctx.invoke('driver',{}); });
    return {};`,
  );
  await f.run();
  const sources = (await f.records.list('calls')).filter(
    (call) => call.bindingId === 'driver',
  );
  const callIds = sources.map((call) => string(call.callId));
  await f.records.write('evolution-runs', 'review', {
    kind: 'reflection',
    experimentId: 'test',
    evolutionId: 'review',
    status: 'submitted',
    callIds: [callIds[1]!],
    includedCallIds: callIds,
    reason: 'Decision from private result',
  });
  const head = await f.records.read('checkpoints', 'test');
  await f.records.write('checkpoints', 'test', {
    ...head,
    decisions: {
      review: {
        status: 'activated',
        id: 'review',
        revision: 'r1',
        parent: 'r0',
      },
    },
  });
  const all = await f.reader();
  const sessionId = string(sources[1]!.sessionId);
  const query = { sessionId, source: 'ReflectionMemory' };
  const allowed = JSON.stringify(all.search(query));
  assert.match(allowed, /Decision from private result/);
  assert.doesNotMatch(allowed, /policySources/);
  const limited = await SessionReader.open(all.history, {
    callIds: [callIds[1]!],
  });
  assert.deepEqual(limited.search(query).items, []);
});

test('TS carries an open Session and stable Policy note across checkpoint recovery. A later Session resolves the earlier measurement.', async (t) => {
  let calls = 0,
    reads = 0;
  let first = '',
    second = '';
  const f = await setup(
    t,
    `
    if(!ctx.session.resumable){
      const base=await ctx.invoke('driver',{parent:ctx.application.initialCandidate});
      if (!base||Array.isArray(base)||typeof base!=='object'||typeof base.measurementRef!=='string')throw new Error('missing baseline');
      await ctx.session.start('round-4');
      const note={id:'comparison-base',text:'Use this measurement',refs:[ctx.application.initialCandidate,String(base.measurementRef)]};
      await ctx.memory.write(note);
      await ctx.memory.write(note);
      await ctx.checkpoint('next');throw new Error('Restart after checkpoint');
    }
    await ctx.session.resume(ctx.session.resumable.id);
    await ctx.invoke('driver',{});
    await ctx.session.end();
    await ctx.session.start('round-5');
    await ctx.invoke('driver',{});
    await ctx.session.end();
    return ctx.invoke('driver',{});
  `,
    async (ctx) => {
      if (++calls !== 1) return ask(ctx);
      const candidateRef = string((await ctx.facts.list('candidates'))[0].ref);
      const measurement = await measurementFixture(ctx);
      measurement.candidateRef = candidateRef;
      return {
        candidateRef,
        measurementRef: await ctx.recordMeasurement(measurement),
      };
    },
    async (_request, ctx) => {
      const index = object(await ctx.callAgentTool('session_index', {}));
      if (reads === 0) first = string(index.sessionId);
      if (reads === 1) second = string(index.sessionId);
      assert.equal(index.sessionId, [first, second, 'default'][reads++]);
      const query = async (id: string) =>
        object(
          JSON.parse(
            string(
              object(
                await ctx.callAgentTool('session_query', {
                  sessionId: first,
                  id,
                }),
              ).text,
            ),
          ),
        );
      const note = await query('K1');
      assert.deepEqual(note.links, ['C1', 'M1']);
      assert.equal(note.text, 'Use this measurement');
      const [candidate, measurement] = await Promise.all([
        query('C1'),
        query('M1'),
      ]);
      assert.equal(candidate.ref, measurement.candidateRef);
      assert.match(string(measurement.ref), /^measurement-/);
      await assert.rejects(
        ctx.callAgentTool('session_query', {
          sessionId: second || 'other',
          id: 'M1',
        }),
        /unavailable/,
      );
      return { text: 'verified' };
    },
  );
  await assert.rejects(f.run(), /Restart after checkpoint/);
  assert.equal(calls, 1);
  assert.equal((await f.resume()).status, 'succeeded');
  assert.deepEqual([calls, reads], [4, 3]);
  const sessions = (await f.records.list('calls'))
    .filter((c) => c.bindingId === 'driver')
    .map((c) => c.sessionId);
  assert.notEqual(first, second);
  assert.deepEqual(
    sessions.sort(),
    ['default', first, second, 'default'].sort(),
  );
  const attempts = await f.records.list('strategy-attempts');
  assert.equal(attempts.filter((a) => a.id === first).length, 2);
  const dir = f.sessionDir(first);
  const original = await readFile(join(dir, 'refs.json'), 'utf8');
  assert.equal(JSON.parse(original).status, 'closed');
  const index = await readFile(join(dir, 'index.md'), 'utf8');
  assert.equal(index.match(/Use this measurement/g)?.length, 1);
  await unlink(join(dir, 'index.md'));
  const view = await f.reader();
  assert.equal(view.entry(first, 'K1').data.noteId, 'comparison-base');
  assert.equal(await readFile(join(dir, 'index.md'), 'utf8'), index);
  assert.equal(await readFile(join(dir, 'refs.json'), 'utf8'), original);
  await unlink(join(dir, 'refs.json'));
  await assert.rejects(f.reader(), /references unavailable/);
});

test('TS calls without markers use one Session and concurrent siblings share only delivered history', async (t) => {
  const counts: number[] = [];
  const f = await setup(
    t,
    `
    await ctx.once('first',()=>ctx.invoke('driver',{}));
    await Promise.all([ctx.invoke('driver',{id:1}),ctx.invoke('driver',{id:2})]);
    return ctx.invoke('driver',{});
  `,
    ask,
    async (_request, ctx) => {
      const result = object(
        await ctx.callAgentTool('session_query', { binding: 'driver' }),
      );
      assert.ok(Array.isArray(result.items));
      counts.push(result.items.length);
      return { text: 'ok' };
    },
  );
  await f.run();
  assert.deepEqual(counts, [0, 1, 1, 3]);
  assert.deepEqual([...(await f.reader()).sessions.keys()], ['default']);
});
test('Concurrent TypeScript Steps can only inspect earlier delivered history', async (t) => {
  const counts: number[] = [];
  const f = await memoryFixture(
    t,
    ask,
    async (_request, ctx) => {
      const result = object(
        await ctx.callAgentTool('session_query', { binding: 'driver' }),
      );
      assert.ok(Array.isArray(result.items));
      counts.push(result.items.length);
      return { text: 'okay' };
    },
    { dreaming: false },
    1,
    `await ctx.invoke('driver',{});
     await Promise.all([1,2,3].map(i=>ctx.step('parallel'+i,()=>ctx.invoke('driver',{}))));
     return ctx.invoke('driver',{});`,
  );
  await f.run();
  assert.deepEqual(counts, [0, 1, 1, 1, 4]);
});

for (const [name, operations, error] of [
  [
    'nested',
    "await ctx.session.start('R');await ctx.session.start('S');",
    /nest/,
  ],
  ['unmatched', 'await ctx.session.end();', /No open Session/],
  [
    'conflict',
    "await ctx.memory.write({id:'K',text:'One'});await ctx.memory.write({id:'K',text:'Two'});",
    /Conflicting PolicyMemory/,
  ],
  [
    'scope',
    "await ctx.memory.write({id:'K',text:'One',refs:['C1']});",
    /candidate or measurement/,
  ],
] as const) {
  test('TS rejects ' + name + ' Session operations', async (t) => {
    const f = await setup(t, operations + 'return {};');
    await assert.rejects(f.run(), error);
    assert.equal((await f.records.list('evolution-runs')).length, 0);
  });
}
test('Invalid Policy notes can be corrected and free text inherits each delivered call even without a citation', async (t) => {
  const f = await setup(
    t,
    `const baseline = {id:'base',text:'Before work',refs:[ctx.application.initialCandidate]};
    try {
      await ctx.memory.write({...baseline,refs:['measurement-missing']});
      throw new Error('Missing measurement accepted');
    } catch (error) {
      if (!String(error).includes('measurement-missing')) throw error;
    }
    await ctx.memory.write(baseline);
    const value = await ctx.step('private',()=>ctx.invoke('driver',{}));
    await ctx.memory.write(baseline);
    await ctx.memory.write({id:'unlinked',text:JSON.stringify(value)});
    await ctx.memory.write({...baseline,id:'linked',text:JSON.stringify(value)});
    return {};`,
    async () => ({ result: 'withheld' }),
    undefined,
    { dreaming: false, evidence: { excludeSteps: ['private'] } },
  );
  assert.equal((await f.run()).status, 'succeeded');
  const view = await f.reader();
  const search = view.search({ source: 'PolicyMemory' });
  assert.ok(Array.isArray(search.items));
  assert.equal(search.items.length, 1);
  assert.equal(object(search.items[0]).text, 'Before work');
  assert.doesNotMatch(JSON.stringify(view.index({})), /withheld/);
  const visible = string(object(search.items[0]).id);
  const pinned = await SessionReader.open(view.history, { pin: view.pin() });
  for (const id of ['K1', 'K2', 'K3']) {
    if (id === visible) continue;
    await assert.rejects(
      view.detail({ sessionId: 'default', id }),
      /unavailable/,
    );
    await assert.rejects(
      pinned.detail({ sessionId: 'default', id }),
      /unavailable/,
    );
  }
  const all = await SessionReader.open(
    new MemoryHistory(view.history.context, {
      ...view.history.config,
      observe: {},
    }),
  );
  const unrestricted = all.search({ source: 'PolicyMemory' });
  assert.ok(Array.isArray(unrestricted.items));
  assert.equal(unrestricted.items.length, 3);
});

test('Policy notes inherit the visibility of a caught business rejection', async (t) => {
  const f = await setup(
    t,
    `try {
      await ctx.step('private', () => ctx.invoke('driver', {}));
    } catch (error) {
      await ctx.memory.write({id:'rejected', text:String(error)});
    }
    return {};`,
    async () => {
      throw new OperationRejectedError('withheld');
    },
    undefined,
    { dreaming: false, evidence: { excludeSteps: ['private'] } },
  );
  assert.equal((await f.run()).status, 'succeeded');
  const view = await f.reader();
  assert.doesNotMatch(
    JSON.stringify(view.search({ source: 'PolicyMemory' })),
    /withheld/,
  );
  const all = await SessionReader.open(
    new MemoryHistory(view.history.context, {
      ...view.history.config,
      observe: {},
    }),
  );
  assert.match(
    JSON.stringify(all.search({ source: 'PolicyMemory' })),
    /withheld/,
  );
});

for (const outcome of ['written', 'absent', 'unrelated']) {
  test(
    'Only the matching note confirms an interrupted Policy write: ' + outcome,
    async (t) => {
      const f = await setup(
        t,
        `
      try { await ctx.memory.write({id:'test',text:'Original'}) } catch {}
      return {};`,
      );
      const rename = fs.promises.rename;
      const notes = join(f.sessionDir('default'), 'notes');
      let interrupted = 0;
      const mock = t.mock.method(
        fs.promises,
        'rename',
        async (...args: Parameters<typeof rename>) => {
          if (!String(args[1]).startsWith(notes)) return rename(...args);
          interrupted++;
          if (outcome === 'unrelated') {
            const body = JSON.parse(await readFile(string(args[0]), 'utf8'));
            await writeFile(
              string(args[0]),
              JSON.stringify({ ...body, policySources: ['steps/other'] }),
            );
          }
          if (outcome !== 'absent') await rename(...args);
          throw new Error('Lost note acknowledgement');
        },
      );
      syncBuiltinESMExports();
      try {
        if (outcome === 'written')
          assert.equal((await f.run()).status, 'succeeded');
        else await assert.rejects(f.run(), /Unconfirmed Session note: test/);
        assert.equal(interrupted, 1);
      } finally {
        mock.mock.restore();
        syncBuiltinESMExports();
      }
      if (outcome === 'absent')
        assert.equal((await f.resume()).status, 'succeeded');
      const view = await f.reader();
      if (outcome === 'unrelated')
        assert.throws(() => view.entry('default', 'K1'), /unavailable/);
      else assert.equal(view.entry('default', 'K1').data.text, 'Original');
    },
  );
}

test('Retry, reordered writes and rebuilding preserve every allocated ID, even for locally repeated C1 and M1', async (t) => {
  const f = await setup(t, 'return {};');
  const store = new SessionStore(f.manager.directory, 'test');
  const call = (attemptId?: string): SessionRow => ({
    ref: callReference({
      callId: 'evaluation',
      ...(attemptId ? { attemptId } : {}),
    }),
    data: {
      callStatus: attemptId ? 'succeeded' : 'failed',
      inputCount: 1,
      bindingId: 'evaluator',
    },
    links: [
      { type: 'candidate', candidateRef: 'candidate-one' },
      ...(attemptId
        ? [{ type: 'measurement', measurementRef: 'measurement-' + attemptId }]
        : []),
    ],
  });
  const refresh = (a: ReturnType<typeof call>[]) =>
    store.refresh(new Map([['round-1', a]]));
  await refresh([call()]);
  await Promise.all([
    refresh([call('second'), call()]),
    refresh([call(), call('second')]),
  ]);
  const view = (await refresh([call('third'), call('second'), call()])).get(
    'round-1',
  )!;
  assert.equal(view.entries.get('E1')!.ref.attemptId, undefined);
  assert.equal(view.entries.get('E1')!.data.callStatus, 'failed');
  assert.equal(view.entries.get('E2')!.ref.attemptId, 'second');
  assert.equal(
    view.entries.get('M1')!.ref.measurementRef,
    'measurement-second',
  );
  assert.equal(view.entries.get('M2')!.ref.measurementRef, 'measurement-third');
  assert.deepEqual(view.entries.get('E3')!.links, ['C1', 'M2']);
});

test('An authorized later experiment can search the rejected decision, even when its output was detached', async (t) => {
  let replay = false;
  const f = await setup(
    t,
    `return ctx.invoke('driver',{});`,
    async (ctx) =>
      replay
        ? ask(ctx)
        : {
            accepted: false,
            reason: 'P99 failed for short inputs',
            other: 'hidden'.repeat(100_000),
          },
    async (_input, ctx) => {
      const query = { source: 'history', keyword: 'P99', outcome: 'rejected' };
      const visible = object(await ctx.callAgentTool('global_query', query));
      assert.ok(Array.isArray(visible.items));
      assert.equal(visible.items.length, 1);
      const item = object(visible.items[0]);
      assert.equal(item.experimentId, 'test');
      assert.equal(item.preview, 'P99 failed for short inputs');
      assert.ok(!('other' in item));
      const { experimentId, id, sessionId } = item;
      const detail = object(
        await ctx.callAgentTool('global_query', {
          source: 'history',
          experimentId,
          id,
          sessionId,
        }),
      );
      assert.match(string(detail.text), /P99 failed/);
      assert.deepEqual(
        object(
          await ctx.callAgentTool('global_query', {
            ...query,
            experimentId: 'unapproved',
          }),
        ).items,
        [],
      );
      return { text: 'retrieved' };
    },
  );
  await f.run();
  replay = true;
  const root = f.manager.rootDirectory;
  await writeFile(
    join(root, 'memory.yaml'),
    stringify({ dreaming: false, history: ['test'] }),
  );
  const next = await f.manager.run(join(root, 'recipe.yaml'), {
    id: 'follow-up',
  });
  assert.deepEqual(next.output, { rationale: 'retrieved' });
  const config = parseLockedConfig(
    'memory',
    (await f.manager.records('follow-up').read('definitions', 'follow-up'))
      .memory!,
  );
  const previous = (await f.records.list('calls')).find(
    (r) => r.bindingId === 'driver',
  )!;
  await f.records.write('calls', 'repeat', {
    ...previous,
    callId: 'repeat',
    path: 'steps/recheck',
    output: { accepted: true, reason: 'P99 passed on repeat' },
  });
  const raw = { source: 'history', keyword: 'P99' };
  const before = await GlobalReader.open(
    f.manager.experimentContext('follow-up'),
    config,
  );
  const after = await GlobalReader.open(
    f.manager.experimentContext('new-reader'),
    config,
  );
  const updated = await after.query(raw);
  assert.ok(Array.isArray(updated.items));
  assert.equal(updated.items.length, 2);
  assert.match(JSON.stringify(updated), /P99 passed/);
  const frozen = await before.query(raw);
  assert.ok(Array.isArray(frozen.items));
  assert.equal(frozen.items.length, 1);
  assert.doesNotMatch(JSON.stringify(frozen), /P99 passed/);
  assert.match(
    await readFile(join(f.sessionDir('default'), 'calls.jsonl'), 'utf8'),
    /P99 passed/,
  );
});

test('Session previews redact secrets before truncation and exclude private decisions for inline and detached outputs', async (t) => {
  let index = 0;
  const f = await setup(
    t,
    `for(let i=0;i<4;i++) await ctx.invoke('driver',{}); return {};`,
    async (): Promise<JsonObject> => {
      const n = index++;
      return n % 2 === 0
        ? {
            reason: 'public observation with secret-3456',
            apiKey: 'secret-3456',
            other: 'z'.repeat(n > 1 ? 100000 : 1),
          }
        : {
            visibility: 'private',
            accepted: false,
            reason: 'private decision',
            other: 'z'.repeat(n > 1 ? 100000 : 1),
          };
    },
  );
  assert.equal((await f.run()).status, 'succeeded');
  const search = (await f.reader()).search({ binding: 'driver' });
  const rows = JSON.stringify(search);
  assert.doesNotMatch(rows, /secret-3456|private decision|accepted/);
  assert.equal(rows.match(/public observation with \[REDACTED\]/g)?.length, 2);
  assert.doesNotMatch(
    await readFile(join(f.sessionDir('default'), 'index.md'), 'utf8'),
    /secret-3456|private decision/,
  );
});

test('TS defaults run Dreaming once without a Memory file and delegate five of twenty Sessions', async (t) => {
  const tasks = [
    {
      id: 'compare',
      question: 'Compare the first two rounds',
      sessions: ['round-1', 'round-2'],
    },
    { id: 'repair', question: 'Check the retry', sessions: ['round-4'] },
    {
      id: 'effect',
      question: 'Check subsequent use',
      sessions: ['round-4', 'round-5', 'round-6'],
    },
  ];
  let ids: string[] = [];
  const visited: string[] = [];
  const f = await setup(
    t,
    `for(let i=1;i<=20;i++){await ctx.session.start('round-'+i);await ctx.invoke('driver',{});await ctx.session.end();} return {};`,
    async () => ({ reason: 'full call content' }),
    async (request, ctx) => {
      const data = messageData(request.message);
      assert.doesNotMatch(request.message, /full call content/);
      if (Array.isArray(data.overview)) {
        visited.push('lead');
        assert.equal(data.overview.length, 20);
        ids = data.overview.map((item) => string(object(item).sessionId));
        for (const task of tasks)
          task.sessions = task.sessions.map(
            (name) => ids[Number(name.slice(6)) - 1]!,
          );
        for (const row of data.overview)
          assert.deepEqual(Object.keys(object(row)).sort(), [
            'calls',
            'incidents',
            'revisions',
            'sessionId',
          ]);
        return submit(ctx, { tasks, findings: [] });
      }
      if (data.task) {
        const task = object(data.task);
        const target = tasks.find((x) => x.id === task.id)!;
        visited.push(target.id);
        assert.deepEqual(data, { task: target });
        const visible = object(
          await ctx.callAgentTool('session_index', { list: true }),
        ).items;
        assert.ok(Array.isArray(visible));
        assert.deepEqual(
          visible.map((s) => object(s).sessionId).sort(),
          [...target.sessions].sort(),
        );
        const { items } = object(
          await ctx.callAgentTool('session_query', {
            sessionId: target.sessions[0],
            binding: 'driver',
          }),
        );
        assert.ok(Array.isArray(items) && items.length === 1);
        const id = string(object(items[0]).id);
        const denied = target.id === 'repair' ? ids[0]! : ids[19]!;
        assert.deepEqual(
          object(
            await ctx.callAgentTool('session_query', { sessionId: denied }),
          ).items,
          [],
        );
        await assert.rejects(
          ctx.callAgentTool('session_query', { sessionId: denied, id }),
          /unavailable/,
        );
        if (target.id === 'effect') return submit(ctx, { findings: [] });
        const proof = object(
          await ctx.callAgentTool('session_query', {
            sessionId: target.sessions[0],
            id,
          }),
        );
        return submit(ctx, {
          findings: [
            {
              finding: target.question,
              conditions: { model: 'sample' },
              evidence: [proof.evidence!],
            },
          ],
        });
      }
      visited.push('organizer');
      assert.ok(Array.isArray(data.findings));
      assert.equal(data.findings.length, 2);
      return submit(ctx, {
        report: 'Recorded two observations.',
        topics: [
          {
            id: 'T01',
            category: 'Runtime',
            topic: 'Decisions',
            summary: 'Verify the outcomes',
            findings: data.findings.map((x) => object(x).id!),
          },
        ],
      });
    },
    'inherit',
  );
  await unlink(join(f.manager.rootDirectory, 'memory.yaml'));
  assert.equal((await f.run()).status, 'succeeded');
  const runs = await f.records.list('evolution-runs');
  assert.equal(runs.length, 1);
  const run = runs[0];
  assert.equal(run.status, 'updated', String(run.reason));
  assert.deepEqual(
    [run.trigger, run.taskCount, run.findingCount],
    ['policy-completed', 3, 2],
  );
  assert.deepEqual(visited, [
    'lead',
    'compare',
    'repair',
    'effect',
    'organizer',
  ]);
});

test('A candidate diff identifies edited files without returning the unchanged lines between distant edits', async (t) => {
  const f = await setup(t, 'return {};');
  await f.run();
  const context = f.manager.experimentContext('test');
  const tree = (body: string) =>
    context.artifacts.putJson({
      kind: 'file-tree',
      files: [
        {
          path: 'model.py',
          mode: 420,
          base64: Buffer.from(body).toString('base64'),
        },
      ],
    });
  const middle = Array.from(
    { length: 300 },
    (_, i) => 'unchanged ' + i + '\n',
  ).join('');
  const a = await tree('old\n' + middle + 'tail');
  const b = await tree('new\nextra\n' + middle + 'end\n');
  const reader = context.extend({
    async readCandidate(ref) {
      return {
        ref,
        experimentId: 'test',
        parentRef: ref === 'after' ? 'before' : null,
        artifactRef: ref === 'after' ? b : a,
      };
    },
  });
  const files: string[] = [];
  const patch = string(await candidatePatch(reader, 'after', undefined, files));
  assert.deepEqual(files, ['model.py']);
  assert.equal(patch.match(/^@@ /gm)?.length, 2);
  assert.match(patch, /-old\n\+new\n\+extra/);
  assert.match(patch, /-tail\n\\ No newline at end of file\n\+end/);
  assert.doesNotMatch(patch, /unchanged 150/);
});

test('A Policy with markers also runs with Memory disabled and writes no Memory directory', async (t) => {
  const f = await setup(
    t,
    `await ctx.session.start('first');
    await ctx.memory.write({id:'scope',text:'test'});
    await ctx.invoke('driver',{});
    await ctx.session.end();
    return {};`,
  );
  const recipe = join(f.manager.rootDirectory, 'recipe.yaml');
  const settings = await readFile(recipe, 'utf8');
  await writeFile(
    recipe,
    settings.replace(/memory:\n  configFile: .+/, 'memory: false'),
  );
  assert.equal((await f.run()).status, 'succeeded');
  await assert.rejects(readFile(join(f.sessionDir('first'), 'session.json')), {
    code: 'ENOENT',
  });
  assert.equal((await f.records.list('evolution-runs')).length, 0);
});

test('Watchdog opens the interrupted Session before the retry decision and never injects a matching past failure', async (t) => {
  const f = await setup(
    t,
    `await ctx.session.start('round-4');await ctx.invoke('driver',{});await ctx.session.end();return {};`,
  );
  const message = 'Lost connection during evaluation';
  editLibrary(f.manager.directory, {
    library: 'default',
    op: 'create',
    topic: message,
    first: { finding: 'Confirm the previous replay receipt' },
  });
  await f.run();
  const id = 'test',
    ctx = f.manager.experimentContext(id);
  const definition = await f.records.read('definitions', id);
  const original = (await f.records.list('calls')).find(
    (r) => r.bindingId === 'driver',
  )!;
  const sid = string(original.sessionId);
  const incident = {
    id: 'incident-4',
    detail: message,
    trigger: 'experiment-failed',
    interruptedCalls: [string(original.callId)],
    outcome: 'diagnosing',
  };
  const input = { message, cwd: f.manager.rootDirectory };
  const attachment = await watchdogMemory(ctx, input, definition, incident);
  const { tools, ...task } = attachment.input;
  assert.deepEqual(task, input);
  assert.deepEqual(
    tools?.map((item) => item.name),
    ['session_index', 'session_query', 'global_index', 'global_query'],
  );
  assert.equal(object(attachment.metadata.memory).sessionId, sid);
  const read = activeTools(attachment.context)!;
  assert.ok(!read.handles('write_session_note'));
  const empty = await watchdogMemory(
    ctx,
    input,
    {
      ...definition,
      memory: { ...object(definition.memory), library: 'empty' },
    },
    incident,
  );
  assert.deepEqual(empty.input, attachment.input);
  const answer = await read.execute(
    'global_query',
    { keyword: message },
    () => {},
    t.signal,
    async () => {
      throw new Error('Unexpected file');
    },
  );
  assert.match(JSON.stringify(answer), /Confirm the previous replay receipt/);
  const persist = (outcome: string) =>
    saveIncident(f.records, id, {
      ...incident,
      outcome,
      decision: 'retry',
      replayProgress: 'unconfirmed',
    });
  for (const status of ['failed', 'failed', 'cancelled', 'unknown'])
    await persist(status);
  const view = await f.reader();
  const result = JSON.parse(
    (await view.detail({ sessionId: sid, id: 'W1' })).text,
  );
  assert.equal(result.detail, message);
  assert.equal(result.outcome, 'unknown');
  assert.deepEqual(
    result.updates.map((step: JsonObject) => step.outcome),
    ['failed', 'cancelled', 'unknown'],
  );
  assert.equal(result.links.length, 1);
  assert.ok(!view.sessions.get(sid)!.entries.has('W2'));
  const global = await GlobalReader.open(f.manager.experimentContext('next'), {
    ...parseLockedConfig('memory', definition.memory!),
    history: ['test'],
  });
  const prior = {
    source: 'history',
    experimentId: 'test',
    sessionId: sid,
    id: 'W1',
  };
  await persist('succeeded');
  assert.equal(
    JSON.parse(string((await global.query(prior)).text)).outcome,
    'unknown',
  );
  assert.equal(
    JSON.parse((await (await f.reader()).detail(prior)).text).outcome,
    'succeeded',
  );
  const authorized = await watchdogMemory(
    ctx,
    input,
    {
      ...definition,
      memory: { ...object(definition.memory), writers: { watchdog: true } },
    },
    incident,
  );
  const writer = activeTools(authorized.context)!;
  assert.ok(writer.handles('write_session_note'));
  await writer.execute(
    'write_session_note',
    { text: 'Verify connectivity before resuming.' },
    () => {},
    t.signal,
    async () => {
      throw new Error('Unexpected file');
    },
  );
  const revised = await f.reader();
  assert.equal(revised.entry(sid, 'W1').data.outcome, 'succeeded');
  assert.equal(revised.entry(sid, 'W2').data.source, 'WatchDogMemory');
  assert.deepEqual(revised.entry(sid, 'W2').links, result.links);
});
