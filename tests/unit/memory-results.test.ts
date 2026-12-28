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
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AgentTool,
  JsonObject,
  RuntimeContext,
} from '../../src/contracts/index.js';
import { AgentSessionUnavailableError } from '../../src/contracts/runtime/errors.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import {
  MemoryReads,
  removeExperience,
} from '../../src/runtime/services/experience-graph.js';
import { editLibrary } from '../../src/runtime/services/experience-library.js';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { PersistenceError } from '../../src/runtime/storage/persistence-error.js';
import { snapshotLibrary } from '../../src/runtime/services/memory-transfer.js';
import { object, string } from '../../src/shared/json.js';
import {
  compileSchema,
  SchemaValidationError,
} from '../../src/shared/schema.js';
import {
  assignments,
  inspectAssignment,
  listAssignment,
  messageData,
  reviewed,
  submit,
} from '../helpers/memory-agent.js';
import { memoryFixture } from '../helpers/memory-runtime.js';

const pair = [
  { id: 'first', type: 'invoke', use: 'driver' },
  { id: 'second', type: 'invoke', use: 'driver' },
];
type Fixture = Awaited<ReturnType<typeof memoryFixture>>;
async function batch(f: Fixture) {
  const runs = await f.manager.records('test').list('evolution-runs');
  const review = runs.find(
    (row) =>
      row.kind === 'memory' && Array.isArray(row.results) && row.results.length,
  );
  assert.ok(review && Array.isArray(review.results), JSON.stringify(runs));
  return {
    results: review.results.map((row) => object(row)),
    warnings: review.warnings,
    changes: review.changes,
  };
}

test('Lead repairs a complete assignment in-session and may overlap tasks without double-counting calls', async (t) => {
  const stages: string[] = [];
  const f = await memoryFixture(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.calls) {
        stages.push('lead');
        const [a, b] = assignments(data);
        const first = object((a.calls as JsonObject[])[0]);
        const second = object((b.calls as JsonObject[])[0]);
        const report = (tasks: JsonObject[]) => submit(ctx, { tasks });
        await assert.rejects(report([a]), (e: Error) =>
          e.message.includes(string(second.callId)),
        );
        await assert.rejects(report([{ ...a, compare: b.calls }]), (e: Error) =>
          e.message.includes(string(second.callId)),
        );
        await assert.rejects(report([{ ...a, calls: [] }, b]), /calls/);
        await assert.rejects(report([{ ...a, focus: ' ' }, b]), /focus/);
        await assert.rejects(report([{ ...a, id: 'custom' }, b]), /additional/);
        await assert.rejects(
          report([{ ...a, experienceIds: ['e', 'e'] }, b]),
          /experienceIds/,
        );
        await assert.rejects(
          report([{ ...a, observationIds: [' '] }, b]),
          /observationIds/,
        );
        for (const field of ['calls', 'compare']) {
          await assert.rejects(
            report([{ ...a, [field]: [{ ...first, origin: 'other' }] }, b]),
            /other/,
          );
          await assert.rejects(
            report([{ ...a, [field]: [{ ...first, callId: 'invalid' }] }, b]),
            /invalid/,
          );
          await assert.rejects(
            report([{ ...a, [field]: [first, first] }, b]),
            /only once/,
          );
        }
        await assert.rejects(
          report([{ ...a, compare: [second, second] }, b]),
          /only once/,
        );
        return report([
          { ...a, compare: [second] },
          b,
          { ...a, focus: 'Check a different condition.' },
        ]);
      }
      if (data.task) {
        stages.push(string(object(data.task).id));
        const source = await listAssignment(data, ctx);
        await assert.rejects(reviewed(ctx), (e: Error) =>
          e.message.includes(string(source.callId)),
        );
        await inspectAssignment(data, ctx);
      } else stages.push('organizer');
      return reviewed(ctx);
    },
    {},
    1,
    pair,
  );
  await f.run();
  assert.deepEqual(stages.sort(), [
    'lead',
    'organizer',
    'task-1',
    'task-2',
    'task-3',
  ]);
  assert.deepEqual(
    (await batch(f)).results.map((row) => row.status),
    ['processed', 'processed'],
  );
});

test('Dreaming sends each role its own prompt, task data and authorized tools', async (t) => {
  let analyzer: AgentTool[] = [];
  let organizer: AgentTool[] = [];
  const f = await memoryFixture(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      const role = data.calls ? 'lead' : data.task ? 'analyzer' : 'organizer';
      const source = new URL(
        '../../src/plugins/memory-agent/' + role + '_system.md',
        import.meta.url,
      );
      assert.equal(
        request.message.slice(0, request.message.lastIndexOf('\n')).trim(),
        (await readFile(source, 'utf8')).trim(),
      );
      if (data.calls) return submit(ctx, { tasks: assignments(data) });
      if (data.task) {
        analyzer = request.tools ?? [];
        await inspectAssignment(data, ctx);
      } else {
        organizer = request.tools ?? [];
        assert.ok(Array.isArray(data.reports) && data.reports.length === 1);
        assert.deepEqual(data.changes, []);
        assert.deepEqual(data.localConflicts, []);
        assert.deepEqual(data.sharedConflicts, []);
      }
      return reviewed(ctx);
    },
    {},
    1,
  );
  await f.run();
  assert.equal((await batch(f)).results[0].status, 'processed');
  const validator = (tools: AgentTool[], name: string) => {
    const tool = tools.find((entry) => entry.name === name);
    assert.ok(tool, name);
    return compileSchema(tool.inputSchema, name);
  };
  assert.doesNotMatch(
    JSON.stringify(analyzer),
    /\b(?:move_observation|merge_experience|fromId|remote|memory_remove)\b/i,
  );
  const write = validator(analyzer, 'memory_write');
  const organize = validator(organizer, 'memory_write');
  const update = { op: 'update_observation', observationId: 'a' };
  for (const validate of [write, organize]) {
    for (const empty of [
      {},
      { set: {} },
      { addEvidence: [], removeEvidence: [] },
    ]) {
      assert.throws(
        () => validate({ id: 'topic', changes: [{ ...update, ...empty }] }),
        SchemaValidationError,
      );
    }
    validate({ id: 'topic', changes: [{ ...update, set: { advice: null } }] });
    validate({
      id: 'topic',
      changes: [{ ...update, removeEvidence: ['ref'] }],
    });
  }
  const link = { op: 'upsert_relation', to: 'other', reason: 'related' };
  organize({ id: 'topic', changes: [link] });
  assert.throws(
    () => organize({ id: 'topic', changes: [{ ...link, fromId: 'topic' }] }),
    SchemaValidationError,
  );
  const conflict = { conflictRef: 'conflict' };
  write({ ...conflict, resolution: 'local' });
  write({
    id: 'topic',
    changes: [{ op: 'remove_observation', observationId: 'a' }],
  });
  write({
    ...conflict,
    id: 'topic',
    changes: [
      { op: 'update_observation', observationId: 'a', addEvidence: ['ref'] },
    ],
  });
  assert.throws(
    () => validator(analyzer, 'memory_read')(conflict),
    SchemaValidationError,
  );
  validator(organizer, 'memory_read')(conflict);
  validator(organizer, 'memory_remove')({ id: 'obsolete' });
  for (const edit of [
    { ...conflict, resolution: 'remote' },
    {
      id: 'target',
      changes: [
        { op: 'move_observation', fromId: 'source', observationId: 'a' },
      ],
    },
    { id: 'target', changes: [{ op: 'merge_experience', fromId: 'source' }] },
  ]) {
    assert.throws(() => write(edit), SchemaValidationError);
    organize(edit);
  }
});

test('an exhausted Lead never launches a partial review, even with a complete text fallback', async (t) => {
  let launches = 0,
    analyzers = 0;
  let tasks: JsonObject[] = [];
  const f = await memoryFixture(
    t,
    async () => ({}),
    async (request, ctx) => {
      if (!launches) tasks = assignments(messageData(request.message));
      else if (!request.message.includes('Delivery supplement')) analyzers++;
      launches++;
      await assert.rejects(
        submit(ctx, { tasks: tasks.slice(0, 1) }),
        /Assign these IDs/,
      );
      return { text: JSON.stringify({ tasks }) };
    },
    {},
    1,
    pair,
  );
  await f.run();
  const { results } = await batch(f);
  assert.equal(launches, 4);
  assert.equal(analyzers, 0);
  assert.deepEqual(
    results.map((row) => row.status),
    ['pending', 'pending'],
  );
  assert.match(string(results[0].reason), /after 3 supplements/);
});

test('Organizer can correct a targetless batch by reading and editing each topic separately', async (t) => {
  const ids: string[] = [];
  const f = await memoryFixture(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.calls) return submit(ctx, { tasks: assignments(data) });
      if (data.task) {
        await inspectAssignment(data, ctx);
        for (const topic of ['First', 'Second']) {
          const row = object(
            await ctx.callAgentTool('memory_write', {
              topic,
              changes: [
                { op: 'add_observation', observation: { finding: topic } },
              ],
            }),
          );
          ids.push(string(row.id));
        }
        return reviewed(ctx);
      }
      const changes = ids.map((_, i) => ({
        op: 'update_topic',
        set: { topic: 'Revised ' + i },
      }));
      await assert.rejects(
        ctx.callAgentTool('memory_write', { changes }),
        /id|topic/i,
      );
      await assert.rejects(ctx.callAgentTool('memory_remove', {}));
      for (const [index, id] of ids.entries()) {
        await ctx.callAgentTool('memory_read', { id });
        await ctx.callAgentTool('memory_write', {
          id,
          changes: [changes[index]],
        });
      }
      return reviewed(ctx);
    },
    {},
    1,
  );
  await f.run();
  const { results, warnings } = await batch(f);
  assert.equal(results[0].status, 'processed', String(results[0].reason));
  assert.doesNotMatch(JSON.stringify(warnings), /Unconfirmed Memory write/);
  assert.deepEqual(
    snapshotLibrary(f.lib)
      .experiences.map((item) => item.topic)
      .sort(),
    ['Revised 0', 'Revised 1'],
  );
});

test('only retrying the original write clears a storage failure across a delivery checkpoint', async (t) => {
  const edit = {
    topic: 'memory_write',
    changes: [{ op: 'add_observation', observation: { finding: 'First' } }],
  };
  let interrupted = false;
  let replayed = false;
  const f = await memoryFixture(
    t,
    async () => ({}),
    async (request, ctx) => {
      if (
        interrupted &&
        (request.message.includes('Delivery supplement') ||
          messageData(request.message).task)
      ) {
        replayed = true;
        await assert.rejects(reviewed(ctx), /Unconfirmed Memory write/);
        const another = object(
          await ctx.callAgentTool('memory_write', {
            topic: edit.topic,
            changes: [
              { op: 'add_observation', observation: { finding: 'Second' } },
            ],
          }),
        );
        await assert.rejects(reviewed(ctx), /Unconfirmed Memory write/);
        const id = string(another.id);
        await ctx.callAgentTool('memory_read', { id });
        await ctx.callAgentTool('memory_write', {
          id,
          changes: [{ op: 'update_topic', set: { topic: 'Other' } }],
        });
        await assert.rejects(reviewed(ctx), /Unconfirmed Memory write/);
        await ctx.callAgentTool('memory_write', edit);
        return reviewed(ctx);
      }
      const data = messageData(request.message);
      if (data.calls) return submit(ctx, { tasks: assignments(data) });
      if (!data.task) return reviewed(ctx);
      await inspectAssignment(data, ctx);
      await assert.rejects(
        ctx.callAgentTool('memory_write', edit),
        /storage unavailable/,
      );
      f.lib.write((db) => db.exec('DROP TRIGGER reject_write'));
      interrupted = true;
      throw new PersistenceError(new Error('pause after failed write'));
    },
    {},
    1,
  );
  rejectWrites(f.lib);
  await assert.rejects(f.run(), /pause after failed write/);
  await f.manager.run(join(f.manager.rootDirectory, 'recipe.yaml'), {
    id: 'test',
    resume: true,
  });
  const { results } = await batch(f);
  assert.ok(replayed);
  assert.equal(results[0].status, 'processed', String(results[0].reason));
  assert.equal(snapshotLibrary(f.lib).experiences.length, 2);
});

function rejectWrites(lib: Awaited<ReturnType<typeof memoryFixture>>['lib']) {
  lib.write((db) =>
    db.exec(`
    CREATE TRIGGER reject_write BEFORE INSERT ON experiences
    BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END
  `),
  );
}

for (const role of ['analyzer', 'organizer']) {
  test(
    role + ' can report incomplete work without concealing a failed write',
    async (t) => {
      const report = 'The source artifact is incomplete.';
      const f = await memoryFixture(
        t,
        async () => ({}),
        async (request, ctx) => {
          const data = messageData(request.message);
          if (data.calls) return submit(ctx, { tasks: assignments(data) });
          if ((role === 'analyzer') === Boolean(data.task)) {
            await assert.rejects(
              ctx.callAgentTool('memory_write', {
                topic: 'Attempt',
                changes: [
                  {
                    op: 'add_observation',
                    observation: { finding: 'Evidence' },
                  },
                ],
              }),
              /storage unavailable/,
            );
            await assert.rejects(reviewed(ctx), /Unconfirmed Memory write/);
            await assert.rejects(
              submit(ctx, { reviewed: false, report: ' ' }),
              /report/,
            );
            return submit(ctx, { reviewed: false, report });
          }
          if (data.task) await inspectAssignment(data, ctx);
          return reviewed(ctx);
        },
        {},
        1,
      );
      rejectWrites(f.lib);
      await f.run();
      const { results, warnings } = await batch(f);
      assert.equal(results[0].status, 'pending');
      assert.equal(results[0].reason, report);
      assert.match(JSON.stringify(warnings), /Unconfirmed Memory write/);
    },
  );
}

for (const interruption of [
  'expired session',
  'before submission',
  'after submission',
]) {
  test(
    'Analyzer write and evidence receipts survive ' + interruption,
    async (t) => {
      const edit = {
        topic: 'Reuse',
        changes: [
          {
            op: 'add_observation',
            observation: { finding: 'Only one write.' },
          },
        ],
      };
      let work = 0,
        reviews = 0,
        organizers = 0,
        submissions = 0;
      let receipt: JsonObject | undefined;
      const f = await memoryFixture(
        t,
        async () => ({ n: ++work }),
        async (request, ctx) => {
          if (request.sessionId === 'expired')
            throw new AgentSessionUnavailableError('No session');
          if (request.message.includes('Delivery supplement')) {
            assert.match(request.message, /Delivery supplement 1 of 3/);
            assert.match(request.message, /Do not repeat confirmed changes/);
          } else {
            const data = messageData(request.message);
            if (data.calls) return submit(ctx, { tasks: assignments(data) });
            if (!data.task) {
              organizers++;
              assert.deepEqual(data.localConflicts, []);
              assert.ok(
                Array.isArray(data.changes) && data.changes.length === 1,
              );
              return reviewed(ctx);
            }
            if (!reviews) await inspectAssignment(data, ctx);
          }
          reviews++;
          const actual = object(await ctx.callAgentTool('memory_write', edit));
          if (!receipt) {
            receipt = actual;
            if (interruption === 'expired session')
              return { text: 'In progress', sessionId: 'expired' };
            if (interruption === 'before submission')
              throw new PersistenceError(new Error('pause review'));
          } else assert.deepEqual(actual, receipt);
          submissions++;
          await reviewed(ctx);
          if (interruption === 'after submission')
            throw new PersistenceError(new Error('pause review'));
          return { text: 'Work is done.' };
        },
        {},
        1,
      );
      if (interruption === 'expired session') await f.run();
      else {
        await assert.rejects(f.run(), /pause review/);
        const result = await f.manager.run(
          join(f.manager.rootDirectory, 'recipe.yaml'),
          { id: 'test', resume: true },
        );
        assert.equal(result.status, 'succeeded');
      }
      const { results, changes } = await batch(f);
      assert.deepEqual(
        { work, reviews, submissions, organizers },
        {
          work: 1,
          reviews: interruption === 'after submission' ? 1 : 2,
          submissions: 1,
          organizers: 1,
        },
      );
      assert.equal(results[0].status, 'processed', String(results[0].reason));
      assert.ok(Array.isArray(changes) && changes.length === 1);
      const snapshot = snapshotLibrary(f.lib);
      assert.equal(snapshot.experiences.length, 1);
      assert.equal(snapshot.experiences[0].observations.length, 1);
    },
  );
}

test('an unconfirmed Analyzer process leaves the call pending and cannot repeat a write on resume', async (t) => {
  let writes = 0;
  const f = await memoryFixture(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.calls) return submit(ctx, { tasks: assignments(data) });
      if (!data.task) return reviewed(ctx);
      await inspectAssignment(data, ctx);
      writes++;
      await ctx.callAgentTool('memory_write', {
        topic: 'Unconfirmed',
        changes: [
          { op: 'add_observation', observation: { finding: 'Recorded once.' } },
        ],
      });
      throw Object.assign(new Error('Process cleanup not confirmed'), {
        status: 'unknown',
      });
    },
    {},
    1,
  );
  await f.run();
  await f.manager.run(join(f.manager.rootDirectory, 'recipe.yaml'), {
    id: 'test',
    resume: true,
  });
  const facts = f.manager.records('test');
  const uncertain = (await facts.list('calls')).find(
    (call) => call.bindingId === 'backend' && call.status === 'unknown',
  );
  assert.ok(uncertain);
  const journal = await facts.read(
    'agent-delivery',
    string(uncertain.agentDeliveryKey),
  );
  assert.equal(journal.phase, 'running');
  assert.equal((await batch(f)).results[0].status, 'pending');
  assert.equal(writes, 1);
  assert.equal(snapshotLibrary(f.lib).experiences[0].observations.length, 1);
});

const message = 'Compare the two implementations.';
async function consumer(ctx: RuntimeContext) {
  const cwd = await prepareAgentProject(ctx, 'Run the comparison.', {}, [], []);
  return ctx.invokeAgent('backend', { cwd, message });
}

for (const mode of [
  'supplement',
  'interruption',
  'empty library',
  'no matches',
]) {
  test(
    'recommendations use only ordered, original reads after ' + mode,
    async (t) => {
      let id = '',
        launches = 0,
        consumers = 0;
      const ids: string[] = [];
      const f = await memoryFixture(
        t,
        consumer,
        async (request, ctx) => {
          if (ctx.bindingId === '_recommender') {
            launches++;
            ctx.event.emit('rsi/agent-observation', {
              runId: 'main',
              event: {
                type: 'usage.reported',
                usageId: 'step-' + launches,
                scope: 'step',
                mode: 'incremental',
                values: { tokens: 10 * launches },
              },
            });
            if (mode === 'no matches')
              return submit(ctx, { observationIds: [] });
            if (launches === 1) {
              const topic = object(
                await ctx.callAgentTool('memory_read', { id }),
              );
              assert.ok(Array.isArray(topic.observations));
              for (const item of topic.observations.slice(0, 2))
                ids.unshift(string(object(item).id));
              if (mode === 'supplement')
                return { text: 'Not submitted yet.', sessionId: 'existing' };
            } else {
              assert.equal(request.sessionId, 'existing');
              assert.match(request.message, /Delivery supplement 1 of 1/);
            }
            const result = await submit(ctx, { observationIds: ids });
            if (mode === 'interruption' || mode === 'empty library')
              throw new PersistenceError(
                new Error('lost recommendation reply'),
              );
            return result;
          }
          if (request.message === message) {
            consumers++;
            const findings = request.memory?.findings ?? [];
            assert.deepEqual(
              findings.map((item) => item.finding),
              mode === 'no matches' ? [] : ['Second', 'First'],
            );
            assert.deepEqual(
              findings.map((item) => item.id),
              ids,
            );
            if (findings.length) {
              assert.equal(findings[0].total, 3);
              assert.equal(findings[0].injected, 2);
            }
            return { text: 'Done.' };
          }
          const data = messageData(request.message);
          if (data.calls) return submit(ctx, { tasks: assignments(data) });
          if (data.task) await inspectAssignment(data, ctx);
          return reviewed(ctx);
        },
        { recommendation: { limit: 2, maxToolCalls: 1 } },
        1,
      );
      id = editLibrary(f.manager.directory, {
        op: 'create',
        topic: 'Performance',
        first: { finding: 'First' },
      }).id;
      for (const finding of ['Second', 'Unused'])
        editLibrary(f.manager.directory, {
          op: 'finding',
          id,
          after: { finding },
        });
      if (mode === 'interruption' || mode === 'empty library') {
        await assert.rejects(f.run(), /lost recommendation reply/);
        assert.equal(consumers, 0);
        if (mode === 'empty library') {
          const reads = new MemoryReads();
          reads.remember(f.lib.read((db) => f.lib.detail(db, id, 'training'))!);
          removeExperience(f.lib, reads, id);
        } else
          editLibrary(f.manager.directory, {
            op: 'finding',
            id,
            before: { id: ids[1], finding: 'First' },
            after: { finding: 'Revised' },
          });
        const result = await f.manager.run(
          join(f.manager.rootDirectory, 'recipe.yaml'),
          { id: 'test', resume: true },
        );
        assert.equal(result.status, 'succeeded');
      } else await f.run();
      assert.equal(consumers, 1);
      assert.equal(launches, mode === 'supplement' ? 2 : 1);
      const records = await f.manager.records('test').list('calls');
      const caller = records.find(
        (row) =>
          row.bindingId === 'backend' && object(row.input).message === message,
      )!;
      const memory = object(object(caller.metadata).memory);
      assert.equal(memory.toolCalls, mode === 'no matches' ? 0 : 1);
      assert.equal(
        memory.status,
        mode === 'no matches' ? 'skipped' : 'delivered',
      );
      const source = records.find(
        (row) => row.bindingId === '_recommender' && row.status === 'succeeded',
      )!;
      const reads = object(source.metadata).memoryReads;
      assert.ok(Array.isArray(reads));
      assert.deepEqual(
        reads.map((row) => object(object(row).observation).id),
        ids,
      );
      if (mode === 'supplement') {
        const { rounds, journalWrites, journalBytes, journalMs } = object(
          memory.delivery,
        );
        assert.ok(Array.isArray(rounds));
        assert.deepEqual(
          rounds.map((row) => {
            const {
              callId,
              supplement,
              resumedSession,
              returnedSession,
              usageReports,
            } = object(row);
            return [
              callId,
              supplement,
              resumedSession,
              returnedSession,
              usageReports,
            ];
          }),
          [
            [source.callId, false, false, true, 1],
            [source.callId, true, true, false, 1],
          ],
        );
        assert.ok(
          Number(journalWrites) > 0 &&
            Number(journalBytes) > 0 &&
            Number(journalMs) >= 0,
        );
        const queries = new ObservationQueries(
          f.manager.facts,
          f.manager.artifactsFor,
          f.manager.directory,
        );
        const trace = await queries.callTrace('test', string(source.callId));
        assert.deepEqual(
          trace.items.flatMap(({ event, round }) =>
            object(event).type === 'usage.reported'
              ? [[round, object(object(event).values).tokens]]
              : [],
          ),
          [
            [1, 10],
            [2, 20],
          ],
        );
      }
    },
  );
}
