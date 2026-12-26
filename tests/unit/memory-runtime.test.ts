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

import test, { type TestContext } from 'node:test';
import { memoryFixture as setup } from '../helpers/memory-runtime.js';
import assert from 'node:assert/strict';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { MemorySync } from '../../src/runtime/services/memory-sync.js';
import { MemoryGit } from '../../src/runtime/storage/memory-git.js';
import { ToolFiles } from '../../src/runtime/services/agent-execution/tool-files.js';
import { backfillMemory } from '../../src/runtime/evolution/memory-backfill.js';
import { MemoryDelivery } from '../../src/runtime/evolution/memory-delivery.js';
import {
  access,
  appendFile,
  chmod,
  readdir,
  readFile,
  stat,
  writeFile,
} from 'node:fs/promises';
import { stringify } from 'yaml';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { nativeTask } from '../../src/shared/agent-memory.js';
import { object, string } from '../../src/shared/json.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import {
  MemoryReads,
  writeExperience,
} from '../../src/runtime/services/experience-graph.js';
import { PersistenceError } from '../../src/runtime/storage/persistence-error.js';
import { editLibrary } from '../../src/runtime/services/experience-library.js';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { parseCallDetail } from '../../web/api/observation-client.js';
import { snapshotLibrary } from '../../src/runtime/services/memory-transfer.js';
import type { JsonObject, RuntimeContext } from '../../src/contracts/index.js';
import { typedArtifact } from '../../src/contracts/models/measurement.js';
import { measurementFixture } from '../helpers/manager-fixture.js';
import {
  assignments,
  reviewed,
  submit,
  messageData,
  inspectAssignment,
  listAssignment,
} from '../helpers/memory-agent.js';

const names = ['memory_search', 'memory_read', 'material_path'];
const message = 'Optimize the batch.';
async function runWorker(ctx: RuntimeContext): Promise<JsonObject> {
  const cwd = await prepareAgentProject(ctx, 'Work on this task', {}, [], []);
  const result = await ctx.invokeAgent('backend', {
    message,
    cwd,
    tools: [
      {
        name: 'submit',
        description: 'Submit',
        inputSchema: { type: 'object' },
      },
    ],
  });
  assert.deepEqual(result.toolCalls, [{ name: 'submit', input: {} }]);
  return {
    summary: result.text,
    apiKey: 'do-not-distribute',
    privateData: 'secret material',
    thinking: 'not public',
  };
}

test('Dreaming writes evidence, a later call receives original findings and can query without recording a business delivery', async (t) => {
  const copies: string[] = [];
  let original = '';
  const steps: string[] = [];
  const delivered: JsonObject[] = [];
  let ref = '';
  const f = await setup(
    t,
    runWorker,
    async (request, ctx, config) => {
      if (request.message === message) {
        steps.push('business');
        assert.equal(config.model, 'original');
        assert.deepEqual(
          request.tools?.map((tool) => tool.name),
          ['submit', ...names],
        );
        assert.ok(request.memory);
        delivered.push(request.memory);
        const prompt = nativeTask(request);
        assert.match(prompt, /Memory summarizes past experience/);
        assert.match(prompt, /Treat each finding as a hypothesis/);
        assert.match(
          prompt,
          /Before deciding whether to use it, call material_path/,
        );
        assert.match(prompt, /only a temporary file path and metadata/);
        assert.match(prompt, /Open and read the file, then compare/);
        assert.doesNotMatch(prompt, /\b(?:un)?trusted\b/i);
        ctx.event.emit('rsi/agent-observation', {
          runId: 'main',
          event: {
            type: 'tool.completed',
            toolCallId: 'inspect',
            output: { text: 'unrelated trace\n'.repeat(20000) },
            status: 'succeeded',
          },
        });
        if (request.memory.findings.length) {
          assert.match(prompt, /\nReference findings\n/);
          const finding = request.memory.findings[0];
          assert.equal(finding.finding, 'A measured improvement.');
          assert.equal(finding.total, 2);
          assert.equal(finding.injected, 1);
          await assert.rejects(
            ctx.callAgentTool('material_path', { ref: '../private' }),
            /Material is restricted/,
          );
          const source = object(
            await ctx.callAgentTool('material_path', { ref }),
          );
          assert.equal('text' in source, false);
          assert.equal(source.ref, ref);
          assert.equal(isAbsolute(string(source.path)), false);
          const path = join(request.cwd, string(source.path));
          copies.push(path);
          assert.equal(await readFile(path, 'utf8'), original);
          assert.equal(source.bytes, Buffer.byteLength(original));
        }
        await ctx.callAgentTool('submit', {});
        return { text: 'done' };
      }
      const data = messageData(request.message);
      const readOnly = ctx.bindingId === '_recommender' || Boolean(data.calls);
      const instructions = await readFile(
        join(request.cwd, 'AGENTS.md'),
        'utf8',
      );
      assert.equal(
        await readFile(join(request.cwd, 'CLAUDE.md'), 'utf8'),
        instructions,
      );
      if (readOnly) {
        assert.match(instructions, /read-only library/);
        assert.doesNotMatch(
          instructions,
          /library changes|memory_write|memory_remove/,
        );
      } else {
        assert.match(
          instructions,
          /library changes only through the supplied Memory tools/,
        );
      }
      if (ctx.bindingId === '_recommender') {
        steps.push('recommend');
        assert.equal(config.model, 'light');
        const prompt = new URL(
          '../../src/plugins/memory-agent/recommender_system.md',
          import.meta.url,
        );
        assert.equal(
          request.message.slice(0, request.message.lastIndexOf('\n')).trim(),
          (await readFile(prompt, 'utf8')).trim(),
        );
        assert.deepEqual(
          request.tools?.map((tool) => tool.name),
          [...names, 'submit_result'],
        );
        assert.equal(data.caller, 'driver');
        assert.equal(data.task, message);
        assert.equal(data.limit, 1);
        assert.equal(data.maxToolCalls, 2);
        const hits = await ctx.callAgentTool('memory_search', {
          query: 'measured',
        });
        assert.ok(Array.isArray(hits));
        const topics = await ctx.callAgentTool('memory_read', {
          ids: ['missing', object(hits[0]).id],
        });
        assert.ok(Array.isArray(topics));
        assert.equal(object(topics[0]).notFound, true);
        const observations = object(topics[1]).observations;
        assert.ok(Array.isArray(observations));
        const selected = object(observations[0]);
        assert.ok(Array.isArray(selected.evidence));
        ref = string(selected.evidence[0]);
        // Both permitted reads are spent. Invalid submissions can still be repaired.
        await assert.rejects(
          submit(ctx, { observationIds: ['not-read'] }),
          /Unread IDs: not-read/,
        );
        await assert.rejects(
          submit(ctx, { observationIds: [selected.id, selected.id] }),
          /only once/,
        );
        await assert.rejects(
          submit(ctx, {
            observationIds: [selected.id, object(observations[1]).id],
          }),
          /at most 1/,
        );
        await assert.rejects(
          submit(ctx, { observationIds: [' '] }),
          /must contain text/,
        );
        return submit(ctx, { observationIds: [selected.id] });
      }
      if (data.calls) {
        steps.push('lead');
        assert.equal(config.model, 'original');
        assert.ok(!request.tools?.some((item) => item.name === 'memory_write'));
        assert.ok(!JSON.stringify(data.calls).includes('secret material'));
        return submit(ctx, { tasks: assignments(data) });
      }
      if (data.task) {
        steps.push('analyzer');
        const before = await readdir(request.cwd);
        const { materials } = await listAssignment(data, ctx);
        assert.ok(Array.isArray(materials));
        assert.deepEqual(await readdir(request.cwd), before);
        for (const item of materials) {
          assert.ok(!('path' in object(item)) && !('text' in object(item)));
        }
        const trace = object(
          materials.find((item) => object(item).name === 'Agent trace'),
        );
        assert.ok(Number(trace.bytes) > 262144);
        assert.equal(trace.readOnly, true);
        const receipt = object(
          materials.find((item) => object(item).name === 'call receipt'),
        );
        const file = object(
          await ctx.callAgentTool('material_path', { ref: receipt.ref }),
        );
        const path = join(request.cwd, string(file.path));
        assert.deepEqual(await readdir(dirname(path)), [basename(path)]);
        copies.push(path);
        const visible = await readFile(path, 'utf8');
        assert.match(visible, /succeeded/);
        assert.equal(receipt.bytes, Buffer.byteLength(visible));
        assert.equal((await stat(path)).mode & 0o222, 0);
        assert.doesNotMatch(
          visible,
          /do-not-distribute|secret material|not public/,
        );
        if (!ref) {
          original = visible;
          // Even a host tool that can edit the copy cannot change the evidence by ref.
          await chmod(path, 0o600);
          await writeFile(path, 'modified copy');
          await assert.rejects(
            ctx.callAgentTool('memory_write', {
              topic: 'Batch',
              changes: [
                {
                  op: 'add_observation',
                  observation: {
                    finding: 'See ' + string(file.path),
                    evidence: [receipt.ref],
                  },
                },
              ],
            }),
            /evidence ref instead of a temporary material path/,
          );
          await ctx.callAgentTool('memory_write', {
            topic: 'Batch',
            changes: [
              {
                op: 'add_observation',
                observation: {
                  finding: 'A measured improvement.',
                  evidence: [receipt.ref],
                },
              },
              {
                op: 'add_observation',
                observation: { finding: 'Check the counterexample.' },
              },
            ],
          });
        }
        return reviewed(ctx);
      }
      steps.push('organizer');
      return reviewed(ctx);
    },
    {
      implementation: { config: { agentRef: 'backend' } },
      recommendation: { limit: 1, maxToolCalls: 2, agentRef: 'reviewer' },
    },
    2,
    undefined,
    { reviewer: { plugin: 'test.backend', config: { model: 'light' } } },
  );
  const result = await f.run();
  const runs = await f.manager.records('test').list('evolution-runs');
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(
    steps,
    [
      'business',
      'lead',
      'analyzer',
      'organizer',
      'recommend',
      'business',
      'lead',
      'analyzer',
      'organizer',
    ],
    JSON.stringify(runs),
  );
  assert.equal(runs.length, 2);
  assert.deepEqual(
    runs.map((row) => row.status),
    ['updated', 'no-change'],
  );
  assert.equal(snapshotLibrary(f.lib).materials[ref].view, 'training');
  assert.equal(snapshotLibrary(f.lib).materials[ref].text, original);
  assert.equal(new Set(copies).size, 3);
  for (const path of copies)
    await assert.rejects(access(path), { code: 'ENOENT' });
  assert.doesNotMatch(
    JSON.stringify(snapshotLibrary(f.lib)),
    /\.arsi-materials-/,
  );
  assert.equal(delivered.length, 2);
  assert.deepEqual(delivered[0].findings, []);
  assert.equal(delivered[0].guidance, delivered[1].guidance);
  assert.deepEqual(
    f.lib.read((db) =>
      db
        .prepare('SELECT status FROM experiment_records')
        .all()
        .map((row) => row.status),
    ),
    ['processed', 'processed'],
  );
  const calls = await f.manager.records('test').list('calls');
  assert.equal(
    calls.filter((row) => row.bindingId === '_recommender').length,
    1,
  );
  const record = calls.find((row) => asDelivery(row)?.status === 'delivered');
  assert.equal(asDelivery(record!)?.toolCalls, 2);
  const queries = new ObservationQueries(
    f.manager.facts,
    f.manager.artifactsFor,
    f.manager.directory,
  );
  const actual = parseCallDetail(
    await queries.callDetail('test', string(record!.callId)),
  );
  assert.equal(actual.memoryFindings?.[0]?.finding, 'A measured improvement.');
  assert.equal(actual.memoryFindings?.[0]?.total, 2);
  assert.deepEqual(
    actual.memoryQueries?.map(({ name, status }) => [name, status]),
    [
      ['material_path', 'failed'],
      ['material_path', 'succeeded'],
    ],
  );
  const recommender = calls.find((row) => row.bindingId === '_recommender')!;
  const lookup = parseCallDetail(
    await queries.callDetail('test', string(recommender.callId)),
  );
  assert.deepEqual(
    lookup.memoryQueries?.map((query) => query.name),
    ['memory_search', 'memory_read'],
  );
  function asDelivery(row: JsonObject): JsonObject | undefined {
    return row.metadata && object(row.metadata).memory
      ? object(object(row.metadata).memory)
      : undefined;
  }
});

test('Recommendations can read and deliver findings after six tool calls by default', async (t) => {
  const f = await setup(
    t,
    runWorker,
    async (request, ctx) => {
      if (request.message === message) {
        assert.equal(request.memory?.findings[0]?.finding, 'Check the batch.');
        await ctx.callAgentTool('submit', {});
        return { text: 'done' };
      }
      const data = messageData(request.message);
      if (ctx.bindingId === '_recommender') {
        assert.equal('maxToolCalls' in data, false);
        for (let i = 0; i < 6; i++) {
          await ctx.callAgentTool('memory_search', { query: 'miss' + i });
        }
        const hits = await ctx.callAgentTool('memory_search', {
          query: 'batch',
        });
        assert.ok(Array.isArray(hits));
        const topics = await ctx.callAgentTool('memory_read', {
          ids: [object(hits[0]).id],
        });
        assert.ok(Array.isArray(topics));
        const observations = object(topics[0]).observations;
        assert.ok(Array.isArray(observations));
        return submit(ctx, { observationIds: [object(observations[0]).id] });
      }
      if (data.calls) return submit(ctx, { tasks: assignments(data) });
      if (data.task) await inspectAssignment(data, ctx);
      return reviewed(ctx);
    },
    {},
    1,
  );
  editLibrary(f.manager.directory, {
    op: 'create',
    topic: 'Batch',
    first: { finding: 'Check the batch.' },
  });
  assert.equal((await f.run()).status, 'succeeded');
  const calls = await f.manager.records('test').list('calls');
  const caller = calls.find((row) => row.bindingId === 'backend')!;
  const delivery = object(object(caller.metadata).memory);
  assert.equal(delivery.status, 'delivered');
  assert.equal(delivery.toolCalls, 8);
});

test('Callers get verification guidance and read-only tools without recommendation diagnostics', async (t) => {
  const guidance = new Set<string>();
  for (const mode of [
    'off',
    'no-matches',
    'over-budget',
    'invalid',
    'excluded',
    'invalid-tool',
    'timeout',
  ]) {
    await t.test(mode, async (t) => {
      let recommended = 0,
        ran = 0;
      const f = await setup(
        t,
        async (ctx) => {
          const cwd = await prepareAgentProject(
            ctx,
            'Instructions',
            {},
            [],
            [],
          );
          return ctx.invokeAgent('backend', { cwd, message });
        },
        async (request, ctx) => {
          if (ctx.bindingId === '_recommender') {
            recommended++;
            if (mode === 'no-matches')
              return submit(ctx, { observationIds: [] });
            if (mode === 'invalid') {
              if (recommended === 2)
                assert.match(request.message, /Delivery supplement 1 of 1/);
              return { text: '{"observationIds":[]}' };
            }
            if (mode === 'timeout') {
              await new Promise<void>((resolve) =>
                ctx.signal.addEventListener('abort', () => resolve(), {
                  once: true,
                }),
              );
              return { text: 'cancelled' };
            }
            if (mode === 'invalid-tool') {
              await assert.rejects(
                ctx.callAgentTool('memory_search', { page: -1 }),
              );
            } else await ctx.callAgentTool('memory_search', {});
            await ctx.callAgentTool('memory_search', {});
            return { text: 'cancelled' };
          }
          if (request.message === message) {
            ran++;
            if (mode === 'excluded') {
              assert.equal(request.memory, undefined);
              assert.equal(request.tools, undefined);
            } else {
              assert.ok(request.memory);
              const text = request.memory.guidance;
              guidance.add(text);
              assert.match(
                text,
                /If evidence is missing, inaccessible or inconsistent, keep the finding unverified and test it locally/,
              );
              assert.deepEqual(request.memory, {
                guidance: text,
                findings: [],
              });
              assert.deepEqual(
                request.tools?.map((item) => item.name),
                names,
              );
              if (mode === 'off') {
                const hits = await ctx.callAgentTool('memory_search', {
                  query: 'Test',
                });
                assert.ok(Array.isArray(hits) && hits.length === 1);
              }
            }
            return { text: 'done' };
          }
          const data = messageData(request.message);
          if (data.calls) return submit(ctx, { tasks: assignments(data) });
          if (data.task) await inspectAssignment(data, ctx);
          return reviewed(ctx);
        },
        {
          recommendation:
            mode === 'off'
              ? false
              : mode === 'timeout'
                ? { timeoutSeconds: 1 }
                : { maxToolCalls: 1, timeoutSeconds: 1 },
          targets: mode === 'excluded' ? { include: [] } : {},
          trigger: { every: 5 },
        },
        1,
      );
      editLibrary(f.manager.directory, {
        op: 'create',
        topic: 'Test',
        first: { finding: 'First' },
      });
      await f.run();
      assert.equal(ran, 1);
      assert.equal(
        recommended,
        mode === 'off' || mode === 'excluded' ? 0 : mode === 'invalid' ? 2 : 1,
      );
      if (recommended) {
        const calls = await f.manager.records('test').list('calls');
        const info = object(
          object(
            calls.find(
              (row) =>
                row.bindingId === 'backend' &&
                object(row.input).message === message,
            )!.metadata,
          ).memory,
        );
        assert.equal(info.status, mode === 'no-matches' ? 'skipped' : 'failed');
        if (mode === 'no-matches')
          assert.equal(info.reason, 'no valid findings');
        if (mode === 'invalid-tool' || mode === 'over-budget')
          assert.match(string(info.reason), /maxToolCalls/);
        if (mode === 'timeout') assert.match(string(info.reason), /timed out/);
      }
      assert.equal(
        f.lib.read(
          (db) =>
            db.prepare('SELECT status FROM experiment_records').get()!.status,
        ),
        'processed',
      );
    });
  }
  assert.equal(guidance.size, 1);
});

test('a catalog alone or a failed copy leaves visible evidence pending for backfill', async (t) => {
  let review = 0;
  const f = await setup(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.calls) return submit(ctx, { tasks: assignments(data) });
      if (data.task) {
        review++;
        if (review === 1) await listAssignment(data, ctx);
        else if (review === 2)
          await assert.rejects(
            inspectAssignment(data, ctx),
            /copy unavailable/,
          );
        else await inspectAssignment(data, ctx);
      }
      return reviewed(ctx);
    },
    {},
    1,
  );
  const status = () =>
    f.lib.read(
      (db) => db.prepare('SELECT status FROM experiment_records').get()?.status,
    );
  await f.run();
  assert.equal(status(), 'pending');
  const publish = t.mock.method(
    ToolFiles.prototype,
    'publish',
    async () => {
      throw new Error('copy unavailable');
    },
    { times: 1 },
  );
  await backfillMemory(f.manager, 'test');
  assert.equal(publish.mock.callCount(), 1);
  assert.equal(status(), 'pending');
  await backfillMemory(f.manager, 'test');
  assert.equal(status(), 'processed');
  assert.equal(review, 3);
});

test('Failed and omitted calls stay pending, skip ordinary triggers and are retried once at completion', async (t) => {
  const batches: number[] = [];
  let analyzer = 0;
  const f = await setup(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.calls) {
        const tasks = assignments(data);
        batches.push(tasks.length);
        return submit(ctx, { tasks: batches.length === 2 ? [] : tasks });
      }
      if (data.task) {
        analyzer++;
        if (analyzer === 1) throw new Error('Analyzer unavailable.');
        await inspectAssignment(data, ctx);
      }
      return reviewed(ctx);
    },
    {},
    3,
  );
  await f.run();
  const runs = await f.manager.records('test').list('evolution-runs');
  assert.deepEqual(batches, [1, 1, 3], JSON.stringify(runs));
  assert.equal(analyzer, 4);
  assert.deepEqual(
    f.lib.read((db) =>
      db
        .prepare('SELECT status FROM experiment_records')
        .all()
        .map((r) => r.status),
    ),
    ['processed', 'processed', 'processed'],
  );
});

test('An unfinished Organizer keeps the Analyzer edit and leaves the call eligible for backfill', async (t) => {
  let reviews = 0;
  const f = await setup(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.calls) return submit(ctx, { tasks: assignments(data) });
      if (data.task) {
        await inspectAssignment(data, ctx);
        if (!reviews)
          await ctx.callAgentTool('memory_write', {
            topic: 'Batch',
            changes: [
              {
                op: 'add_observation',
                observation: { finding: 'Keep this edit.' },
              },
            ],
          });
        return reviewed(ctx);
      }
      return ++reviews === 1
        ? submit(ctx, {
            reviewed: false,
            report: 'Interrupted reconciliation.',
          })
        : reviewed(ctx);
    },
    {},
    1,
  );
  await f.run();
  const status = () =>
    f.lib.read(
      (db) => db.prepare('SELECT status FROM experiment_records').get()?.status,
    );
  assert.equal(status(), 'pending');
  assert.equal(
    snapshotLibrary(f.lib).experiences[0]?.observations[0]?.finding,
    'Keep this edit.',
  );
  const retry = await backfillMemory(f.manager, 'test');
  assert.equal(reviews, 2);
  assert.equal(status(), 'processed');
  assert.equal(retry.status, 'no-change');
  assert.equal(snapshotLibrary(f.lib).experiences.length, 1);
});

test('Resume reports a committed batch without replaying reviews or edits', async (t) => {
  const stages: string[] = [];
  const f = await setup(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.calls) {
        stages.push('lead');
        return submit(ctx, { tasks: assignments(data) });
      }
      if (data.task) {
        stages.push('analyzer');
        await inspectAssignment(data, ctx);
        if (object(data.task).id === 'task-1')
          await ctx.callAgentTool('memory_write', {
            topic: 'Batch',
            changes: [
              { op: 'add_observation', observation: { finding: 'Only once.' } },
            ],
          });
      } else stages.push('organizer');
      return reviewed(ctx);
    },
    {},
    1,
    [
      { id: 'first', type: 'invoke', use: 'driver' },
      { id: 'second', type: 'invoke', use: 'driver' },
    ],
  );
  const facts = f.manager.records('test');
  const write = facts.write.bind(facts);
  facts.write = async (kind, key, value) => {
    if (kind === 'evolution-runs' && value.status === 'updated') {
      facts.write = write;
      throw new Error('Interrupted after SQLite commit');
    }
    await write(kind, key, value);
  };
  const processed = () =>
    f.lib.read(
      (db) =>
        db
          .prepare(
            "SELECT callId FROM experiment_records WHERE status='processed'",
          )
          .all().length,
    );
  await assert.rejects(f.run(), /Interrupted after SQLite commit/);
  assert.equal(processed(), 2);
  const result = await f.manager.run(
    join(f.manager.rootDirectory, 'recipe.yaml'),
    { id: 'test', resume: true },
  );
  assert.equal(result.status, 'succeeded');
  assert.equal(processed(), 2);
  assert.deepEqual(stages, ['lead', 'analyzer', 'analyzer', 'organizer']);
  const [run] = (await f.manager.records('test').list('evolution-runs')).filter(
    (run) => run.kind === 'memory' && run.status === 'updated',
  );
  assert.ok(Array.isArray(run.processedRefs) && run.processedRefs.length === 2);
  assert.ok(Array.isArray(run.changes) && run.changes.length === 1);
  assert.equal(snapshotLibrary(f.lib).experiences[0]?.observations.length, 1);
});

test('Resume restores Analyzer inspections, edits and unresolved conflicts before retrying the Organizer', async (t) => {
  let analyses = 0;
  const received: JsonObject[] = [];
  let pending = '';
  const f = await setup(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.calls) return submit(ctx, { tasks: assignments(data) });
      if (data.task) {
        analyses++;
        const source = await inspectAssignment(data, ctx);
        if (object(data.task).id !== 'task-1') return reviewed(ctx);
        pending = string(source.callId);
        const edit = {
          topic: 'Batch',
          changes: [
            {
              op: 'add_observation',
              observation: { finding: 'Committed once.' },
            },
          ],
        };
        await ctx.callAgentTool('memory_write', edit);
        const duplicate = object(await ctx.callAgentTool('memory_write', edit));
        assert.ok(duplicate.conflictRef);
      } else {
        received.push(data);
        if (received.length === 1)
          throw new PersistenceError(
            new Error('Interrupted before reconciliation'),
          );
      }
      return reviewed(ctx);
    },
    {},
    1,
    [
      { id: 'first', type: 'invoke', use: 'driver' },
      { id: 'second', type: 'invoke', use: 'driver' },
    ],
  );
  await assert.rejects(f.run(), /Interrupted before reconciliation/);
  const result = await f.manager.run(
    join(f.manager.rootDirectory, 'recipe.yaml'),
    { id: 'test', resume: true },
  );
  assert.equal(result.status, 'succeeded');
  assert.equal(analyses, 2);
  assert.equal(received.length, 2);
  for (const field of ['changes', 'localConflicts']) {
    const original = received[0][field];
    assert.ok(Array.isArray(original) && original.length === 1);
    assert.deepEqual(received[1][field], original);
  }
  const rows = f.lib.read((db) =>
    db.prepare('SELECT callId, status FROM experiment_records').all(),
  )!;
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.callId === pending)?.status, 'pending');
  assert.equal(rows.find((row) => row.callId !== pending)?.status, 'processed');
  assert.equal(snapshotLibrary(f.lib).experiences[0]?.observations.length, 1);
});

test('A failed business step is registered without an automatic review', async (t) => {
  let agents = 0;
  const f = await setup(
    t,
    async () => {
      throw new Error('Cannot start the evaluator');
    },
    async (_request, ctx) => {
      agents++;
      return reviewed(ctx);
    },
  );
  await assert.rejects(f.run(), /Cannot start the evaluator/);
  const calls = await f.manager.records('test').list('calls');
  const step = calls.find((row) => row.bindingId === 'driver')!;
  assert.equal(step.status, 'failed');
  const status = f.lib.read((db) =>
    db
      .prepare(
        'SELECT status FROM experiment_records WHERE origin=? AND callId=?',
      )
      .get('test', string(step.callId)),
  );
  assert.equal(status?.status, 'pending');
  assert.equal(agents, 0);
});

test('An exhausted local review budget preserves other receipts and defers only the unfinished review', async (t) => {
  const batches: number[] = [];
  const firstDeadline = new AbortController();
  const consolidated = new Map<string, unknown>();
  let subscribed = false;
  const f = await setup(
    t,
    async (ctx) => {
      if (!subscribed) {
        subscribed = true;
        // Expire only the first review, independently of filesystem speed on CI.
        t.mock.method(AbortSignal, 'timeout', () => firstDeadline.signal, {
          times: 1,
        });
        ctx.event.on('rsi/memory-consolidated', (event) => {
          consolidated.set(event.evolutionId, event.processedRefs);
        });
      }
      return {};
    },
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.calls) {
        const tasks = assignments(data);
        batches.push(tasks.length);
        if (batches.length === 1) {
          firstDeadline.abort(
            new DOMException('Review timed out', 'TimeoutError'),
          );
          ctx.signal.throwIfAborted();
        }
        return submit(ctx, { tasks });
      }
      if (data.task) await inspectAssignment(data, ctx);
      return reviewed(ctx);
    },
    { budget: { timeoutSeconds: 60 } },
    3,
  );
  await f.run();
  const runs = await f.manager.records('test').list('evolution-runs');
  assert.deepEqual(batches, [1, 1, 2]);
  assert.equal(runs[0]?.status, 'rejected');
  assert.equal(consolidated.size, runs.length);
  for (const run of runs)
    assert.deepEqual(
      consolidated.get(string(run.evolutionId)),
      run.processedRefs,
    );
  assert.equal(object((runs[0]?.results as JsonObject[])[0]).status, 'pending');
  assert.equal(
    f.lib.read(
      (db) =>
        db
          .prepare(
            "SELECT count(*) as count FROM experiment_records WHERE status='processed'",
          )
          .get()?.count,
    ),
    3,
  );
});

test('Memory separates verified environments, private native fields, execution logs and training summaries', async (t) => {
  for (const view of ['execution', 'training-summary', 'training']) {
    await t.test(view, async (t) => {
      let second = false;
      let recommendation = '';
      const materials: string[] = [];
      const f = await setup(
        t,
        async (ctx) => {
          if (second) {
            const cwd = await prepareAgentProject(
              ctx,
              'Choose a batch',
              {},
              [],
              [],
            );
            return ctx.invokeAgent('backend', { cwd, message });
          }
          second = true;
          const typed = async (schema: string, body: JsonObject) =>
            typedArtifact(
              schema,
              { type: 'object' },
              await ctx.artifacts.putJson(body),
            );
          const measurementRef = await ctx.recordMeasurement({
            ...(await measurementFixture(ctx)),
            conditions: await typed('measurement.conditions/v1', {
              fixed: {
                serviceResources: {
                  verified: true,
                  software: 'engine-7',
                  modelIdentity: 'actual-model',
                  devices: ['device-1'],
                  host: 'host-hidden',
                },
                config: {
                  expected_output: 'hidden-answer',
                  api_key: 'never-share',
                },
              },
            }),
            provenance: await typed('measurement.provenance/v1', {
              sdkVersion: 'sdk-11',
              source: { commit: 'source-id' },
            }),
            profile: await typed('measurement.profile/v1', {
              raw: 'native-only',
              metrics: { score: 'raw-score' },
              harnessVersion: 'harness-3',
            }),
            extensions: [
              await typed('measurement.environment-summary/v1', {
                workload: { inputTokens: 1024, requestRate: 7 },
              }),
            ],
            diagnosticsRef: await ctx.artifacts.putJson({
              phase: 'compile',
              errorCode: 9,
              reason: 'compile log /srv/customer/private.log',
              ground_truth: 'reference-hidden',
              details: [
                JSON.stringify({
                  answer: 'judge-hidden',
                  apiKey: 'private-credential',
                  visible: 'safe-details',
                }),
                JSON.stringify({
                  expected: 'expected-hidden',
                  reasoning: 'internal-hidden',
                }),
              ].join('\n'),
            }),
          });
          return { measurementRef };
        },
        async (request, ctx) => {
          if (ctx.bindingId === '_recommender') {
            recommendation = request.message;
            return submit(ctx, { observationIds: [] });
          }
          if (request.message === message) {
            for (const runId of ['parent', 'child']) {
              ctx.event.emit('rsi/agent-observation', {
                runId,
                event: {
                  type: 'tool.started',
                  toolCallId: 'same',
                  name: 'inspect-batch',
                  input: { task: 'raw tool input' },
                },
              });
            }
            for (const runId of ['child', 'parent']) {
              ctx.event.emit('rsi/agent-observation', {
                runId,
                event: {
                  type: 'tool.completed',
                  toolCallId: 'same',
                  output: { answer: 'tool-hidden', text: 'raw tool output' },
                  status: runId === 'child' ? 'failed' : 'succeeded',
                },
              });
            }
            return { text: 'done' };
          }
          const data = messageData(request.message);
          if (data.calls) {
            assert.ok(Array.isArray(data.calls));
            const row = object(
              data.calls.find(
                (entry) => object(entry).path === 'steps/inspect',
              ),
            );
            const refs = object(row.inputRefs);
            assert.equal(refs.candidateMeasurementRef, refs.measurementRef);
            assert.deepEqual(refs.evidenceRefs, [refs.measurementRef]);
            assert.deepEqual(refs.sourceMeasurementRefs, [refs.measurementRef]);
            assert.equal(
              'sourceCandidateRefs' in refs,
              view !== 'training-summary',
            );
            assert.ok(object(object(data.constraints).experiment).recipe);
            return submit(ctx, { tasks: assignments(data) });
          }
          if (data.task) {
            const catalog = await listAssignment(data, ctx);
            assert.ok(Array.isArray(catalog.materials));
            for (const raw of catalog.materials) {
              const file = object(
                await ctx.callAgentTool('material_path', {
                  ref: object(raw).ref,
                }),
              );
              materials.push(
                await readFile(join(request.cwd, string(file.path)), 'utf8'),
              );
            }
          }
          return reviewed(ctx);
        },
        { evidence: { view } },
        1,
        [
          { id: 'measure', type: 'invoke', use: 'driver', with: {} },
          {
            id: 'inspect',
            type: 'invoke',
            use: 'driver',
            with: {
              measurementRef: '${{ steps.measure.output.measurementRef }}',
              candidateMeasurementRef:
                '${{ steps.measure.output.measurementRef }}',
              evidenceRefs: ['${{ steps.measure.output.measurementRef }}'],
              sources: [
                {
                  candidateRef: 'candidate-first',
                  measurementRef: '${{ steps.measure.output.measurementRef }}',
                },
              ],
            },
          },
        ],
      );
      editLibrary(f.manager.directory, {
        op: 'create',
        topic: 'Batch size',
        first: { finding: 'Check model versions.' },
      });
      await f.run();
      const combined = materials.join('\n');
      assert.ok(recommendation);
      assert.doesNotMatch(
        combined + recommendation,
        /never-share|native-only|hidden-answer|host-hidden|reference-hidden|raw-score|customer|owned by plugin|judge-hidden|expected-hidden|internal-hidden|private-credential|tool-hidden/,
      );
      for (const text of [recommendation, combined]) {
        for (const label of [
          'actual-model',
          'engine-7',
          'sdk-11',
          'source-id',
          'harness-3',
          '1024',
        ])
          assert.equal(
            text.includes(label),
            view !== 'training-summary',
            label,
          );
      }
      assert.equal(
        combined.includes('compile log'),
        view !== 'training-summary',
      );
      assert.equal(
        combined.includes('execution trace'),
        view !== 'training-summary',
      );
      assert.equal(combined.includes('Test score'), view !== 'execution');
      assert.equal(
        combined.includes('safe-details'),
        view !== 'training-summary',
      );
      assert.equal(
        combined.includes('inspect-batch'),
        view !== 'training-summary',
      );
      assert.equal(combined.includes('raw tool input'), view === 'training');
      assert.equal(combined.includes('raw tool output'), view === 'training');
      if (view !== 'training-summary') {
        const timeline: unknown = JSON.parse(
          materials.find((body) => body.includes('inspect-batch'))!,
        );
        assert.ok(Array.isArray(timeline));
        const tools = timeline
          .map((row) => object(row))
          .filter((row) => row.type === 'tool.started');
        assert.equal(tools.length, 2);
        for (const tool of tools)
          assert.equal(object(tool.completion).runId, tool.runId);
      }
      const runs = await f.manager.records('test').list('evolution-runs');
      assert.equal(runs[0]?.status, 'no-change', JSON.stringify(runs));
    });
  }
});

test('A second conflicting edit stays pending until the Organizer reads and resolves the original Analyzer conflict', async (t) => {
  for (const resolve of [false, true]) {
    await t.test(
      resolve ? 'confirmed by the Organizer' : 'unresolved',
      async (t) => {
        let id = '',
          conflict = '',
          checked = false;
        const f = await setup(
          t,
          async () => ({}),
          async (request, ctx) => {
            const data = messageData(request.message);
            if (data.calls) return submit(ctx, { tasks: assignments(data) });
            if (data.task) {
              await inspectAssignment(data, ctx);
              for (const [before, after] of [
                ['First', 'Second'],
                ['Second', 'Third'],
              ] as const) {
                await ctx.callAgentTool('memory_read', { id });
                editLibrary(f.manager.directory, {
                  op: 'topic',
                  id,
                  before: { topic: before },
                  after: { topic: after },
                });
                const result = object(
                  await ctx.callAgentTool('memory_write', {
                    id,
                    changes: [{ op: 'update_topic', set: { topic: 'Stale' } }],
                    ...(conflict ? { conflictRef: conflict } : {}),
                  }),
                );
                conflict = string(result.conflictRef);
              }
            } else {
              assert.deepEqual(
                (data.localConflicts as JsonObject[]).map((item) => item.ref),
                [conflict],
              );
              await assert.rejects(reviewed(ctx), (error: Error) =>
                error.message.includes(conflict),
              );
              if (resolve) {
                await ctx.callAgentTool('memory_read', {
                  conflictRef: conflict,
                });
                await assert.rejects(
                  ctx.callAgentTool('memory_write', {
                    conflictRef: conflict,
                    resolution: 'local',
                  }),
                  /Read topic/,
                );
                const latest = object(
                  await ctx.callAgentTool('memory_read', { id }),
                );
                assert.equal(latest.topic, 'Third');
                await ctx.callAgentTool('memory_write', {
                  conflictRef: conflict,
                  resolution: 'local',
                });
              }
              checked = true;
              if (!resolve)
                return submit(ctx, {
                  reviewed: false,
                  report: 'Unresolved edit.',
                });
            }
            return reviewed(ctx);
          },
          {},
          1,
        );
        id = editLibrary(f.manager.directory, {
          op: 'create',
          topic: 'First',
          first: { finding: 'original' },
        }).id;
        await f.run();
        assert.ok(checked);
        assert.equal(
          f.lib.read(
            (db) =>
              db.prepare('SELECT status FROM experiment_records').get()?.status,
          ),
          resolve ? 'processed' : 'pending',
        );
        assert.equal(snapshotLibrary(f.lib).experiences[0]?.topic, 'Third');
      },
    );
  }
});

const legacyGuidance =
  'You can apply relevant findings directly when conditions match.';

// Save the original call and delivery journal under the same legacy input.
function legacyDelivery(t: TestContext) {
  const attach = MemoryDelivery.prototype.attach;
  return t.mock.method(
    MemoryDelivery.prototype,
    'attach',
    async function (this: MemoryDelivery, ...args: Parameters<typeof attach>) {
      const delivery = await attach.apply(this, args);
      if (delivery?.input.memory)
        delivery.input.memory.guidance = legacyGuidance;
      return delivery;
    },
  );
}

async function completeReview(text: string, ctx: RuntimeContext) {
  const data = messageData(text);
  if (data.calls) return submit(ctx, { tasks: assignments(data) });
  if (data.task) await inspectAssignment(data, ctx);
  return reviewed(ctx);
}

async function retryDelivery(t: TestContext, changed: boolean): Promise<void> {
  const recommended: string[] = [];
  let task = message;
  const messages: JsonObject[] = [];
  let id = '';
  let ref = '';
  const f = await setup(
    t,
    async (ctx) => {
      ctx.event.on('rsi/before-agent-invoke', async (event, next) => {
        const result = await next();
        if (event.input.message !== message || result.kind !== 'proceed')
          return result;
        return { ...result, input: { ...result.input, message: task } };
      });
      const cwd = await prepareAgentProject(
        ctx,
        'Review the batch',
        {},
        [],
        [],
      );
      return ctx.invokeAgent('backend', { cwd, message });
    },
    async (request, ctx) => {
      if (ctx.bindingId === '_recommender') {
        recommended.push(string(messageData(request.message).task));
        const topic = object(await ctx.callAgentTool('memory_read', { id }));
        return submit(ctx, {
          observationIds: [(topic.observations as JsonObject[])[0]!.id],
        });
      }
      if (request.message === task) {
        messages.push(object(request.memory));
        if (messages.length === 1)
          throw new Error('Interrupted business Agent');
        const source = object(
          await ctx.callAgentTool('material_path', { ref }),
        );
        assert.equal(
          await readFile(join(request.cwd, string(source.path)), 'utf8'),
          'Original measurement',
        );
        const fresh = object(await ctx.callAgentTool('memory_read', { id }));
        assert.equal(
          (fresh.observations as JsonObject[])[0]!.finding,
          'New advice',
        );
        return { text: 'done' };
      }
      return completeReview(request.message, ctx);
    },
    {},
    1,
  );
  ref = f.lib.saveMaterial({
    name: 'measurement',
    view: 'training',
    text: 'Original measurement',
  });
  id = writeExperience(f.lib, new MemoryReads(), {
    topic: 'Batch',
    changes: [
      {
        op: 'add_observation',
        observation: { finding: 'Original advice', evidence: [ref] },
      },
    ],
  }).id;
  const legacy = legacyDelivery(t);
  await assert.rejects(f.run(), /Interrupted business Agent/);
  legacy.mock.restore();
  const records = f.manager.records('test');
  const prior = (await records.list('calls')).find(
    (call) => call.bindingId === 'backend' && call.status === 'failed',
  )!;
  assert.equal(object(object(prior.input).memory).guidance, legacyGuidance);
  const original = snapshotLibrary(f.lib).experiences[0].observations[0];
  editLibrary(f.manager.directory, {
    op: 'finding',
    id,
    before: { id: original.id, finding: original.finding, evidence: [ref] },
    after: { finding: 'New advice' },
  });
  if (changed) task = 'Optimize throughput';
  const resumed = await f.manager.run(
    join(f.manager.rootDirectory, 'recipe.yaml'),
    { id: 'test', resume: true },
  );
  assert.equal(resumed.status, 'succeeded');
  assert.deepEqual(recommended, changed ? [message, task] : [message]);
  assert.equal(messages.length, 2);
  assert.match(JSON.stringify(messages[0]), /Original advice/);
  const resumedCall = await records.read('calls', string(prior.callId));
  assert.deepEqual(object(resumedCall.input).memory, messages[1]);
  if (changed) {
    assert.match(JSON.stringify(messages[1]), /New advice/);
    assert.notEqual(resumedCall.agentDeliveryKey, prior.agentDeliveryKey);
  } else {
    assert.deepEqual(messages[1].findings, messages[0].findings);
    assert.match(
      string(messages[1].guidance),
      /Before deciding whether to use it/,
    );
    assert.match(string(messages[1].guidance), /Open and read the file/);
    assert.equal(resumedCall.agentDeliveryKey, prior.agentDeliveryKey);
    assert.deepEqual(
      object(resumedCall.metadata).memory,
      object(prior.metadata).memory,
    );
  }
  assert.equal(
    f.lib.read(
      (db) =>
        db.prepare('SELECT count(*) AS count FROM experiment_records').get()
          ?.count,
    ),
    1,
  );
}

test('Resuming an old Memory delivery refreshes guidance and preserves findings and evidence without another recommendation', (t) =>
  retryDelivery(t, false));
test('A changed admission decision at the same retry path selects new advice', (t) =>
  retryDelivery(t, true));

for (const phase of ['returned', 'sealed', 'succeeded']) {
  test(`A ${phase} Agent reply under older guidance is reused on resume`, async (t) => {
    let attempts = 0;
    let interrupt = true;
    const f = await setup(
      t,
      async (ctx) => {
        const cwd = await prepareAgentProject(ctx, 'Review', {}, [], []);
        const result = await ctx.invokeAgent(
          'backend',
          { cwd, message },
          {
            async missingDelivery() {
              if (interrupt && phase === 'returned')
                throw new Error('Interrupted after reply');
              return undefined;
            },
          },
        );
        if (interrupt) throw new Error('Interrupted after reply');
        return result;
      },
      async (request, ctx) => {
        if (request.message === message) {
          attempts++;
          return { text: 'done' };
        }
        return completeReview(request.message, ctx);
      },
      { recommendation: false },
      1,
    );
    const records = f.manager.records('test');
    const commit = records.commitAttempt!.bind(records);
    if (phase === 'sealed') {
      records.commitAttempt = async (receipt, change) => {
        if (
          interrupt &&
          receipt.bindingId === 'backend' &&
          change.type === 'attempt.finished' &&
          change.patch.status === 'succeeded'
        )
          throw new Error('Interrupted after reply');
        return commit(receipt, change);
      };
    }
    const legacy = legacyDelivery(t);
    await assert.rejects(f.run(), /Interrupted after reply/);
    legacy.mock.restore();
    interrupt = false;
    const result = await f.manager.run(
      join(f.manager.rootDirectory, 'recipe.yaml'),
      {
        id: 'test',
        resume: true,
      },
    );
    assert.equal(result.status, 'succeeded');
    assert.equal(attempts, 1);
  });
}

test('Two retries after a Memory guidance update keep accepted tools and the original supplement budget', async (t) => {
  const submitted = { name: 'submit', input: { batch: 8 } };
  const turns: string[] = [];
  let submissions = 0;
  const f = await setup(
    t,
    async (ctx) => {
      const cwd = await prepareAgentProject(ctx, 'Review', {}, [], []);
      const result = await ctx.invokeAgent(
        'backend',
        {
          cwd,
          message,
          tools: [
            {
              name: 'submit',
              description: 'Submit',
              inputSchema: { type: 'object' },
            },
          ],
        },
        {
          missingDelivery: (_calls, text) =>
            text ? undefined : 'Explain the choice.',
        },
      );
      assert.deepEqual(result.toolCalls, [submitted]);
      return result;
    },
    async (request, ctx) => {
      if (request.message.startsWith(message)) {
        turns.push(string(request.memory?.guidance));
        if (request.message === message) {
          submissions++;
          await ctx.callAgentTool(submitted.name, submitted.input);
          return { text: '' };
        }
        assert.match(
          request.message,
          new RegExp('Delivery supplement ' + (turns.length - 1) + ' of 3'),
        );
        if (turns.length < 4) throw new Error('Interrupted supplement');
        return { text: 'done' };
      }
      return completeReview(request.message, ctx);
    },
    { recommendation: false },
    1,
  );
  const legacy = legacyDelivery(t);
  await assert.rejects(f.run(), /Interrupted supplement/);
  legacy.mock.restore();
  const resume = () =>
    f.manager.run(join(f.manager.rootDirectory, 'recipe.yaml'), {
      id: 'test',
      resume: true,
    });
  await assert.rejects(resume(), /Interrupted supplement/);
  assert.equal((await resume()).status, 'succeeded');
  assert.equal(submissions, 1);
  assert.deepEqual(turns.slice(0, 2), [legacyGuidance, legacyGuidance]);
  assert.equal(turns.length, 4);
  for (const guidance of turns.slice(2))
    assert.match(guidance, /Before deciding whether to use it/);
});

test('Newly completed Agent traces invalidate a stale write and reopen a previously processed call', async (t) => {
  let file = '';
  let reviews = 0;
  const extendTrace = () =>
    appendFile(
      file,
      JSON.stringify({
        sequence: 100 + reviews,
        round: 1,
        type: 'message.completed',
        runId: 'main',
        recordedAt: new Date().toISOString(),
        payload: null,
        event: {
          type: 'message.completed',
          messageId: 'later',
          role: 'assistant',
          text: 'Extra execution detail.',
        },
      }) + '\n',
    );
  const f = await setup(
    t,
    async (ctx) => {
      const cwd = await prepareAgentProject(
        ctx,
        'Review the batch',
        {},
        [],
        [],
      );
      return ctx.invokeAgent('backend', { cwd, message });
    },
    async (request, ctx) => {
      if (request.message === message) {
        file = join(ctx.directory, 'agent', 'events.jsonl');
        return { text: 'done' };
      }
      const data = messageData(request.message);
      if (data.calls) return submit(ctx, { tasks: assignments(data) });
      if (data.task) {
        await inspectAssignment(data, ctx);
        if (++reviews === 1) {
          await extendTrace();
          await assert.rejects(
            ctx.callAgentTool('memory_write', {
              topic: 'Stale',
              changes: [
                {
                  op: 'add_observation',
                  observation: { finding: 'Stale data' },
                },
              ],
            }),
            /Source material changed/,
          );
        }
      }
      return reviewed(ctx);
    },
    {},
    1,
  );
  await f.run();
  const status = () =>
    f.lib.read(
      (db) => db.prepare('SELECT status FROM experiment_records').get()?.status,
    );
  assert.equal(reviews, 1);
  assert.equal(status(), 'pending');
  assert.deepEqual(snapshotLibrary(f.lib).experiences, []);
  await backfillMemory(f.manager, 'test');
  assert.equal(status(), 'processed');
  await extendTrace();
  await backfillMemory(f.manager, 'test');
  assert.equal(reviews, 3);
  assert.equal(status(), 'processed');
});
test('a shared branch mismatch stops startup before business or Memory calls', async (t) => {
  let calls = 0;
  const f = await setup(
    t,
    async () => ({ call: ++calls }),
    async (_request, ctx) => {
      calls++;
      return reviewed(ctx);
    },
  );
  const shared = join(f.manager.rootDirectory, 'shared.git');
  execFileSync('git', ['init', '--bare', '-q', shared], { windowsHide: true });
  await new MemorySync(f.lib, shared, 262144, 'team-a').pull();
  await writeFile(
    join(f.manager.rootDirectory, 'memory.yaml'),
    stringify({ shared, sharedBranch: 'team-b' }),
  );
  await assert.rejects(f.run(), /different shared repository or branch/);
  assert.equal(calls, 0);
  assert.deepEqual(
    f.lib.read((db) => db.prepare('SELECT * FROM experiment_records').all()),
    [],
  );
});

test('an unreadable binding stops startup even if the local graph is readable', async (t) => {
  let calls = 0;
  const f = await setup(
    t,
    async () => ({ call: ++calls }),
    async (_request, ctx) => reviewed(ctx),
  );
  const shared = join(f.manager.rootDirectory, 'shared.git');
  editLibrary(f.manager.directory, {
    op: 'create',
    topic: 'Local only',
    first: { finding: 'Keep this local.' },
  });
  await writeFile(
    join(f.manager.rootDirectory, 'memory.yaml'),
    stringify({ shared }),
  );
  t.mock.method(MemoryGit.prototype, 'bindingWarning', () => {
    throw Object.assign(new Error('Cannot read binding'), { code: 'EACCES' });
  });
  await assert.rejects(f.run(), /verify.*Memory.*binding/i);
  assert.equal(calls, 0);
  assert.equal(snapshotLibrary(f.lib).experiences.length, 1);
});

test('an unreachable remote still permits local review for the configured branch', async (t) => {
  const f = await setup(
    t,
    async () => ({}),
    async (request, ctx) => {
      const data = messageData(request.message);
      if (data.calls) return submit(ctx, { tasks: assignments(data) });
      if (data.task) await inspectAssignment(data, ctx);
      return reviewed(ctx);
    },
    {},
    1,
  );
  const shared = join(f.manager.rootDirectory, 'missing.git');
  await writeFile(
    join(f.manager.rootDirectory, 'memory.yaml'),
    stringify({ shared, sharedBranch: 'team-a' }),
  );
  assert.equal((await f.run()).status, 'succeeded');
  const [run] = await f.manager.records('test').list('evolution-runs');
  assert.equal(run.syncStatus, 'failed');
  assert.ok(Array.isArray(run.processedRefs) && run.processedRefs.length === 1);
});

test(
  'A resumed Organizer receipt publishes the confirmed local side of a shared conflict',
  { timeout: 120000 },
  async (t) => {
    let resolutions = 0;
    const f = await setup(
      t,
      async () => ({}),
      async (request, ctx) => {
        const data = messageData(request.message);
        if (data.calls) return submit(ctx, { tasks: assignments(data) });
        if (data.task) await inspectAssignment(data, ctx);
        else {
          assert.ok(
            Array.isArray(data.sharedConflicts) &&
              data.sharedConflicts.length === 1,
          );
          const conflictRef = object(data.sharedConflicts[0]).ref;
          await assert.rejects(reviewed(ctx), (error: Error) =>
            error.message.includes(string(conflictRef)),
          );
          await ctx.callAgentTool('memory_read', { conflictRef });
          await ctx.callAgentTool('memory_write', {
            conflictRef,
            resolution: 'local',
          });
          resolutions++;
        }
        return reviewed(ctx);
      },
      {},
      1,
    );
    const remote = join(f.manager.rootDirectory, 'memory.git');
    execFileSync('git', ['init', '--bare', '-q', remote], {
      windowsHide: true,
    });
    await writeFile(
      join(f.manager.rootDirectory, 'memory.yaml'),
      stringify({ shared: remote, recommendation: false }),
    );
    const { id } = editLibrary(f.manager.directory, {
      op: 'create',
      topic: 'Batch',
      first: { finding: 'base' },
    });
    const initial = new MemorySync(f.lib, remote, 262144);
    await initial.pull();
    assert.equal(await initial.publish(), 'pushed');
    const peer = new ExperienceLibrary(f.manager.directory, 'peer');
    const sync = new MemorySync(peer, remote, 262144);
    await sync.pull();
    const finding = (lib: ExperienceLibrary) =>
      snapshotLibrary(lib).experiences[0].observations[0];
    const before = { id: finding(peer).id, finding: 'base' };
    for (const library of ['default', 'peer'])
      editLibrary(f.manager.directory, {
        op: 'finding',
        library,
        id,
        before,
        after: { finding: library },
      });
    assert.equal(await sync.publish(), 'pushed');
    const facts = f.manager.records('test');
    const write = facts.write.bind(facts);
    let interrupted = false;
    facts.write = async (kind, key, value) => {
      if (kind === 'evolution-runs' && resolutions && !interrupted) {
        interrupted = true;
        throw new Error('Interrupted after Organizer receipt');
      }
      await write(kind, key, value);
    };
    await assert.rejects(f.run(), /Interrupted after Organizer receipt/);
    const result = await f.manager.run(
      join(f.manager.rootDirectory, 'recipe.yaml'),
      { id: 'test', resume: true },
    );
    assert.equal(result.status, 'succeeded');
    assert.equal(resolutions, 1);
    await sync.pull();
    assert.equal(finding(peer).finding, 'default');
    assert.equal(sync.conflicts.size, 0);
  },
);

test(
  'A shared backfill with no pending calls runs only the Organizer on conflict and otherwise publishes local edits without an Agent',
  { timeout: 120000 },
  async (t) => {
    const stages: string[] = [];
    const f = await setup(
      t,
      async () => ({ status: 'done' }),
      async (request, ctx) => {
        const data = messageData(request.message);
        if (data.calls) {
          stages.push('lead');
          return submit(ctx, { tasks: assignments(data) });
        }
        if (data.task) {
          stages.push('analyzer');
          await inspectAssignment(data, ctx);
        } else {
          stages.push('organizer');
          assert.ok(Array.isArray(data.sharedConflicts));
          if (data.sharedConflicts.length) {
            const conflictRef = object(data.sharedConflicts[0]).ref;
            const { base, local, remote } = object(
              await ctx.callAgentTool('memory_read', { conflictRef }),
            );
            assert.match(JSON.stringify(base), /initial/);
            assert.match(JSON.stringify(local), /local edit/);
            assert.match(JSON.stringify(remote), /peer edit/);
            await ctx.callAgentTool('memory_write', {
              conflictRef,
              resolution: 'remote',
            });
          }
        }
        return reviewed(ctx);
      },
      {},
      1,
    );
    const remote = join(f.manager.rootDirectory, 'memory.git');
    execFileSync('git', ['init', '--bare', '-q', remote], {
      windowsHide: true,
    });
    const sharedBranch = 'memory/team';
    const file = join(f.manager.rootDirectory, 'memory.yaml');
    await writeFile(
      file,
      stringify({ shared: remote, sharedBranch, recommendation: false }),
    );
    const { id } = editLibrary(f.manager.directory, {
      op: 'create',
      topic: 'Batch',
      first: { finding: 'initial' },
    });
    await f.run();
    assert.deepEqual(stages, ['lead', 'analyzer', 'organizer']);
    stages.length = 0;
    await writeFile(
      file,
      stringify({ shared: remote, sharedBranch: 'memory/other' }),
    );
    const preview = await backfillMemory(f.manager, 'test', { dryRun: true });
    assert.equal(preview.sharedBranch, sharedBranch);
    assert.equal(preview.warnings, undefined);
    const changed = await backfillMemory(f.manager, 'test', {
      config: file,
      dryRun: true,
    });
    assert.equal(changed.sharedBranch, 'memory/other');
    assert.match(
      JSON.stringify(changed.warnings),
      /different shared repository or branch/,
    );
    const peer = new ExperienceLibrary(f.manager.directory, 'peer');
    const sync = new MemorySync(peer, remote, 262144, sharedBranch);
    await sync.pull();
    const finding = (lib: ExperienceLibrary) =>
      snapshotLibrary(lib).experiences[0].observations[0];
    const edit = (lib: ExperienceLibrary, library: string, value: string) => {
      const before = finding(lib);
      editLibrary(f.manager.directory, {
        op: 'finding',
        id,
        library,
        before: { id: before.id, finding: before.finding },
        after: { finding: value },
      });
    };
    edit(f.lib, 'default', 'local edit');
    edit(peer, 'peer', 'peer edit');
    assert.equal(await sync.publish(), 'pushed');
    const result = await backfillMemory(f.manager, 'test');
    assert.deepEqual(result.pending, []);
    assert.deepEqual(stages, ['organizer']);
    assert.equal(finding(f.lib).finding, 'peer edit');
    edit(f.lib, 'default', 'dashboard edit');
    const publish = await backfillMemory(f.manager, 'test');
    assert.equal(publish.syncStatus, 'pushed');
    assert.equal(publish.sharedBranch, sharedBranch);
    assert.equal(
      (await backfillMemory(f.manager, 'test')).syncStatus,
      'unchanged',
    );
    assert.deepEqual(stages, ['organizer']);
    await sync.pull();
    assert.equal(finding(peer).finding, 'dashboard edit');
    assert.equal(
      f.lib.read(
        (db) =>
          db.prepare('SELECT status FROM experiment_records').get()?.status,
      ),
      'processed',
    );
  },
);
