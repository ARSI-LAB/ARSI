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
import { execFileSync } from 'node:child_process';
import test, { type TestContext } from 'node:test';
import {
  access,
  readFile,
  rm,
  writeFile,
  truncate,
  stat,
  mkdtemp,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import {
  evidenceReadLimit,
  projectEvidence,
} from '../../src/runtime/services/facts/evidence.js';
import type { JsonObject, RuntimeContext } from '../../src/contracts/index.js';
import { measurementReference } from '../../src/runtime/manager/facts.js';
import { runCommand } from '../../src/entries/cli/commands.js';
import { object, string } from '../../src/shared/json.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import { editLibrary } from '../../src/runtime/services/experience-library.js';
import { MemorySync } from '../../src/runtime/services/memory-sync.js';
import { snapshotLibrary } from '../../src/runtime/services/memory-transfer.js';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';
import { MemoryHistory } from '../../src/runtime/evolution/memory-history.js';
import { backfillMemory } from '../../src/runtime/evolution/memory-backfill.js';
import { MemoryMaterials } from '../../src/runtime/evolution/memory-materials.js';
import { parseLockedConfig } from '../../src/runtime/evolution/schema.js';
import { validateMeasurement } from '../../src/contracts/models/measurement.js';
import {
  messageData,
  registerMemory,
  submit,
  scriptedAgent,
} from '../helpers/memory-agent.js';

async function setup(
  t: TestContext,
  enabled = false,
  beforeAgent?: (ctx: RuntimeContext, data: JsonObject) => Promise<void>,
) {
  let business = 0,
    reviews = 0,
    agents = 0;
  const fixture = await managerFixture(async () => ({ work: ++business }), {
    ...(beforeAgent ? { budget: { cleanupReserveMs: 500 } } : {}),
    plugins: [
      scriptedAgent(async (request, ctx, config) => {
        agents++;
        const data = messageData(request.message);
        await beforeAgent?.(ctx, data);
        assert.equal(config.model, 'original');
        assert.ok(!('memory' in request));
        if (data.overview)
          return submit(ctx, {
            tasks: [
              {
                id: 'inspect',
                question: 'Verify earlier work.',
                sessions: ['default'],
              },
            ],
            findings: [],
          });
        if (data.task) {
          reviews++;
          await ctx.charge('modelTokens', 10);
          const selected = object(
            await ctx.callAgentTool('session_query', { binding: 'driver' }),
          );
          assert.ok(Array.isArray(selected.items) && selected.items.length);
          const { id, sessionId } = object(selected.items[0]);
          const detail = object(
            await ctx.callAgentTool('session_query', { sessionId, id }),
          );
          return submit(ctx, {
            findings: [
              {
                finding: 'Committed once.',
                conditions: { scope: 'fixture' },
                evidence: [detail.evidence],
              },
            ],
          });
        }
        assert.ok(Array.isArray(data.findings));
        return submit(ctx, {
          report: 'Checked.',
          topics: [
            {
              id: 'T1',
              topic: 'Backfill',
              summary: 'An earlier task',
              category: 'Testing',
              findings: data.findings.map((item) => object(item).id!),
            },
          ],
        });
      }),
    ],
    register: registerMemory,
    bindings: {
      backend: { plugin: 'test.backend', config: { model: 'original' } },
    },
    policy: {
      defaults: { memory: enabled ? { configFile: './memory.yaml' } : false },
      body: `for(const name of ['first','second'])await ctx.step(name,()=>ctx.invoke('driver',{}));return {}`,
    },
  });
  t.after(() => fixture.dispose());
  const { manager } = fixture;
  const path = join(manager.rootDirectory, 'memory.yaml');
  if (enabled)
    await writeFile(
      path,
      'library: prior\nevidence: {includeSteps: [first]}\ntargets: {include: []}\n',
    );
  const record = await fixture.run();
  const calls = (await manager.records('test').list('calls'))
    .filter((row) => row.bindingId === 'driver')
    .map((row) => string(row.callId));
  assert.equal(calls.length, 2);
  const command = (signal: AbortSignal, ...argv: string[]) =>
    runCommand(['memory', ...argv], {
      signal,
      async openRuntime() {
        return {
          manager,
          registry: manager.options.registry,
          context: manager.context,
          dispose: fixture.dispose,
        };
      },
      async releaseRuntime() {},
    });
  const cli = async (...argv: string[]) => {
    const report = await command(t.signal, ...argv);
    assert.equal(report.exitCode, 0, report.stdout);
    return object(JSON.parse(string(report.stdout)));
  };
  return {
    manager,
    record,
    calls,
    cli,
    command,
    path,
    counts: () => ({ business, agents, reviews }),
  };
}

test('backfill validates and previews before writes, scopes each run and leaves the saved business result and budget intact', async (t) => {
  const { manager, record, calls, cli, path, counts } = await setup(t);
  const facts = manager.records('test');
  const budget = await facts.read('budgets', 'test');
  const lib = new ExperienceLibrary(manager.directory);
  await writeFile(
    path,
    'library: preview\nshared: git@github.com:example/no-remote.git\n',
  );
  const preview = await cli(
    'backfill',
    'test',
    '--call',
    calls[0],
    '--call',
    calls[1],
    '--config',
    path,
    '--dry-run',
  );
  assert.equal(preview.source, path);
  assert.equal(preview.library, 'preview');
  assert.equal(preview.shared, 'git@github.com:example/no-remote.git');
  assert.equal(preview.sharedBranch, 'arsi-memory');
  assert.deepEqual(preview.agent, {
    ref: 'backend',
    plugin: 'test.backend',
    model: 'original',
  });
  assert.ok(Array.isArray(preview.sources));
  assert.deepEqual(
    preview.sources.map((row) => object(row).callId),
    calls,
  );
  await assert.rejects(
    cli('backfill', 'test', '--call', calls[0], '--call', 'foreign'),
    /business call/,
  );
  await assert.rejects(
    cli('backfill', 'test', '--config', path + '.missing'),
    /configFile/,
  );
  await writeFile(path, 'library: "../outside"');
  await assert.rejects(cli('backfill', 'test', '--config', path), /library/i);
  await assert.rejects(access(join(manager.directory, 'memory')), {
    code: 'ENOENT',
  });
  assert.deepEqual(await facts.list('evolution-runs'), []);
  assert.deepEqual(counts(), { agents: 0, reviews: 0, business: 2 });
  const first = await cli('backfill', 'test', '--call', calls[1]);
  assert.equal(first.source, 'default');
  assert.equal(first.shared, null);
  assert.equal(first.sharedBranch, null);
  assert.equal(first.library, 'default');
  assert.equal(object(first.usage).operations, 4);
  assert.equal(object(first.usage).modelTokens, 10);
  assert.deepEqual(await facts.read('budgets', 'test'), budget);
  assert.equal(first.status, 'updated');
  assert.equal(first.processedRefs, undefined);
  assert.equal(first.globalMemoryVersion, lib.head().version);
  assert.ok(Array.isArray(first.sources));
  assert.deepEqual(
    first.sources.map((row) => object(row).callId),
    [calls[1]],
  );
  const all = await cli('backfill', 'test');
  assert.deepEqual(all.usage, first.usage);
  assert.notEqual(first.sourceSnapshot, all.sourceSnapshot);
  assert.ok(Array.isArray(all.sources) && all.sources.length === 2);
  const repeated = await cli('backfill', 'test');
  assert.equal(
    repeated.status,
    'no-change',
    'Explicit backfill may re-read an unchanged snapshot',
  );
  assert.equal(repeated.globalMemoryVersion, all.globalMemoryVersion);
  assert.deepEqual(counts(), { business: 2, reviews: 3, agents: 9 });
  await writeFile(
    path,
    'library: other\ntargets: {include: []}\ntrigger: {every: 100}\n',
  );
  const other = await cli('backfill', 'test', '--config', path);
  assert.equal(other.library, 'other');
  assert.ok(Array.isArray(other.sources));
  assert.equal(other.sources.length, 2);
  assert.equal(counts().business, 2);
  assert.equal(counts().reviews, 4);
  assert.deepEqual(await facts.read('budgets', 'test'), budget);
  assert.deepEqual(await manager.get('test'), record);
});

for (const point of ['before', 'after']) {
  test(
    'Retry reconciles a failure ' +
      point +
      ' the Global Memory version switch without repeating stages',
    async (t) => {
      const { manager, calls, counts } = await setup(t);
      const lib = new ExperienceLibrary(manager.directory);
      const records = manager.records('test');
      let interrupt = true;
      if (point === 'after') {
        const write = records.write.bind(records);
        t.mock.method(
          records,
          'write',
          async (kind: string, id: string, value: JsonObject) => {
            if (
              interrupt &&
              kind === 'evolution-runs' &&
              value.status === 'updated'
            ) {
              interrupt = false;
              throw new Error('Interrupted backfill settlement');
            }
            return write(kind, id, value);
          },
        );
      } else {
        const original = ExperienceLibrary.prototype.write;
        t.mock.method(
          ExperienceLibrary.prototype,
          'write',
          function (
            this: ExperienceLibrary,
            ...args: Parameters<typeof original>
          ) {
            if (interrupt && this.root === lib.root && args[1]) {
              interrupt = false;
              throw Object.assign(
                new Error('Interrupted backfill settlement'),
                { code: 'EIO' },
              );
            }
            return original.apply(this, args);
          },
        );
      }
      await assert.rejects(
        backfillMemory(manager, 'test', { callIds: calls }),
        /Interrupted backfill settlement/,
      );
      const prior = (await records.list('evolution-runs')).find(
        (run) => run.status === 'prepared',
      );
      assert.ok(prior);
      assert.equal(!!lib.head().version, point === 'after');
      const result = await backfillMemory(manager, 'test', {
        callIds: [...calls].reverse(),
      });
      assert.equal(result.evolutionId, prior.evolutionId);
      assert.equal(result.status, 'updated', JSON.stringify(result));
      assert.deepEqual(counts(), { business: 2, agents: 3, reviews: 1 });
      assert.equal(snapshotLibrary(lib).experiences[0].observations.length, 1);
      assert.equal(Object.keys(lib.head().receipts).length, 1);
    },
  );
}

test('backfill previews a custom shared branch and rejects invalid targets before opening a library', async (t) => {
  const { manager, cli, path, counts } = await setup(t);
  const preview = async (config: JsonObject) => {
    await writeFile(path, JSON.stringify(config));
    return cli('backfill', 'test', '--config', path, '--dry-run');
  };
  const shared = 'git@github.com:example/no-remote.git';
  const sharedBranch = 'memory/team-a';
  const report = await preview({ shared, sharedBranch });
  assert.equal(report.shared, shared);
  assert.equal(report.sharedBranch, sharedBranch);
  await assert.rejects(preview({ sharedBranch }), /shared.*sharedBranch/);
  for (const branch of ['', 'bad:name', 'refs/heads/main', 'a//b', 42])
    await assert.rejects(
      preview({ shared, sharedBranch: branch }),
      /sharedBranch/,
    );
  await assert.rejects(access(join(manager.directory, 'memory')), {
    code: 'ENOENT',
  });
  assert.deepEqual(counts(), { business: 2, agents: 0, reviews: 0 });
});

test('backfill refuses a different branch before reviewing any calls', async (t) => {
  const { manager, path, counts } = await setup(t);
  const shared = join(manager.rootDirectory, 'shared.git');
  execFileSync('git', ['init', '--bare', '-q', shared], { windowsHide: true });
  const lib = new ExperienceLibrary(manager.directory);
  editLibrary(manager.directory, {
    op: 'create',
    topic: 'Original',
    first: { finding: 'Keep this finding.' },
  });
  const sync = new MemorySync(lib, shared, 262144, 'team-a');
  await sync.pull();
  assert.equal(await sync.publish(), 'pushed');
  const before = snapshotLibrary(lib);
  const records = () => Object.keys(lib.head().receipts);
  assert.deepEqual(records(), []);
  await writeFile(path, JSON.stringify({ shared, sharedBranch: 'team-b' }));
  const options = { config: path };
  const preview = await backfillMemory(manager, 'test', {
    ...options,
    dryRun: true,
  });
  assert.match(
    JSON.stringify(preview.warnings),
    /different shared repository or branch/,
  );
  assert.deepEqual(preview.sources, []);
  await assert.rejects(
    backfillMemory(manager, 'test', options),
    /different shared repository or branch/,
  );
  assert.deepEqual(counts(), { business: 2, agents: 0, reviews: 0 });
  assert.deepEqual(records(), []);
  assert.deepEqual(snapshotLibrary(lib), before);
  await sync.pull();
  assert.equal(await sync.publish(), 'unchanged');
  const peer = new ExperienceLibrary(manager.directory, 'peer');
  await new MemorySync(peer, shared, 262144, 'team-a').pull();
  assert.deepEqual(snapshotLibrary(peer), before);
});

test('backfill reads the locked definition after source removal, and --config replaces it', async (t) => {
  const { manager, cli, path, counts } = await setup(t, true);
  assert.equal(counts().reviews, 1);
  for (const name of ['recipe.yaml', 'policy.ts', 'memory.yaml'])
    await rm(join(manager.rootDirectory, name));
  const preview = await cli('backfill', 'test', '--dry-run');
  assert.equal(preview.source, 'experiment');
  assert.equal(preview.library, 'prior');
  assert.ok(Array.isArray(preview.sources) && preview.sources.length === 1);
  assert.equal((await cli('backfill', 'test')).status, 'no-change');
  await writeFile(path, '{}');
  const report = await cli('backfill', 'test', '--config', path);
  assert.equal(report.library, 'default');
  assert.equal(report.shared, null);
  assert.equal(counts().reviews, 3);
});

test('backfill restores the sealed control Agent and its resources without applying defaults again', async (t) => {
  let unregister!: () => void;
  const prompts: string[] = [];
  const agent = scriptedAgent(async (_request, ctx, config) => {
    assert.equal(config.model, undefined);
    prompts.push(await readFile(string(config.prompt), 'utf8'));
    return submit(ctx, { tasks: [], findings: [] });
  });
  agent.configSchema = {
    type: 'object',
    properties: {
      prompt: { type: 'string', 'x-rsi-path': 'file' },
      model: { type: 'string', default: 'unused' },
    },
  };
  const fixture = await managerFixture(async () => ({ observed: true }), {
    register(registry) {
      registerMemory(registry);
      unregister = registry.registerOperation(agent);
    },
    bindings: { backend: { plugin: agent.id, config: {} } },
    policy: { defaults: { memory: { dreaming: false } } },
  });
  t.after(fixture.dispose);
  const { manager } = fixture;
  const root = manager.rootDirectory;
  await writeFile(join(root, 'instructions.md'), 'Initial agent prompt');
  await writeFile(
    join(root, 'config.json'),
    JSON.stringify({
      policy: {},
      bindings: {
        driver: { plugin: 'test.driver', config: {} },
        backend: { plugin: agent.id, config: { prompt: './instructions.md' } },
      },
    }),
  );
  const result = await fixture.run();
  const facts = manager.records('test');
  const definition = await facts.read('definitions', 'test');
  for (const file of [
    'recipe.yaml',
    'policy.ts',
    'config.json',
    'instructions.md',
  ])
    await rm(join(root, file));
  await rm(join(manager.directory, 'experiments', 'test', 'resources'), {
    recursive: true,
  });
  const review = await backfillMemory(manager, 'test');
  assert.equal(review.status, 'no-change', JSON.stringify(review));
  assert.deepEqual(prompts, ['Initial agent prompt']);
  assert.deepEqual(await manager.get('test'), result);
  assert.deepEqual(await facts.read('definitions', 'test'), definition);
  unregister();
  manager.options.registry.registerOperation({
    ...agent,
    implementationDigest: 'replacement',
  });
  await assert.rejects(
    backfillMemory(manager, 'test', { dryRun: true }),
    /Locked plugin implementation changed: test.backend/,
  );
});

for (const interrupt of ['deadline', 'Ctrl+C'])
  test(
    `Backfill releases the lock when an Agent ignores ${interrupt}`,
    { timeout: 25000 },
    async (t) => {
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const controller = new AbortController();
      const { manager, path, calls, command } = await setup(
        t,
        false,
        async () => {
          if (interrupt === 'Ctrl+C')
            controller.abort(new Error('Cancelled by user'));
          await blocked;
        },
      );
      await writeFile(path, 'budget: {timeoutSeconds: 2}\n');
      const fallback = setTimeout(release, 12000);
      try {
        const result = await command(
          controller.signal,
          'backfill',
          'test',
          ...(interrupt === 'deadline' ? ['--config', path] : []),
          '--call',
          calls[0],
        );
        const report = object(JSON.parse(string(result.stdout)));
        assert.equal(result.exitCode, interrupt === 'Ctrl+C' ? 130 : 1);
        assert.equal(
          report.status,
          interrupt === 'Ctrl+C' ? 'cancelled' : 'rejected',
        );
        assert.equal(report.cleanupStatus, 'unconfirmed');
        const records = await manager.records('test').list('calls');
        assert.ok(
          records.some(
            (call) => call.bindingId === 'backend' && call.status === 'unknown',
          ),
        );
        release();
        const retry = await backfillMemory(manager, 'test', {
          callIds: [calls[0]],
        });
        assert.equal(retry.status, 'updated');
        assert.ok(Array.isArray(retry.sources) && retry.sources.length === 1);
        assert.equal(object(retry.sources[0]).callId, calls[0]);
      } finally {
        clearTimeout(fallback);
        release();
      }
    },
  );

test('Backfill does not resolve online trigger steps or recipients', async (t) => {
  const { cli, path, counts } = await setup(t);
  await writeFile(
    path,
    [
      'trigger: {on: session-completed, every: 3}',
      'targets: {include: [anotherConsumer]}',
      'evidence: {includeSteps: [first]}',
    ].join('\n'),
  );
  const report = await cli('backfill', 'test', '--config', path);
  assert.ok(Array.isArray(report.sources));
  assert.equal(report.sources.length, 1);
  assert.equal(counts().reviews, 1);
});

test('Backfill previews abandoned calls without reviewing or completing them', async (t) => {
  const { manager, cli, counts } = await setup(t);
  const facts = manager.records('test');
  const callId = 'interrupted';
  const receipt = {
    experimentId: 'test',
    callId,
    parentCallId: 'root',
    path: 'steps/exited',
    bindingId: 'driver',
    status: 'running',
    input: {},
  };
  await facts.write('calls', callId, receipt);
  const args = ['backfill', 'test', '--call', callId];
  const preview = await cli(...args, '--dry-run');
  assert.ok(Array.isArray(preview.sources));
  assert.equal(object(preview.sources[0]).callStatus, 'unknown');
  await assert.rejects(access(join(manager.directory, 'memory')), {
    code: 'ENOENT',
  });
  const result = await backfillMemory(manager, 'test', { callIds: [callId] });
  assert.equal(result.status, 'rejected');
  assert.equal((await facts.read('calls', callId)).status, 'running');
  assert.deepEqual(counts(), { business: 2, reviews: 0, agents: 0 });
  assert.equal(new ExperienceLibrary(manager.directory).head().version, null);
  await facts.write('calls', callId, { ...receipt, status: 'failed' });
  assert.equal((await cli(...args)).status, 'updated');
});

test('An SDK receipt store exposes owned measurements independently of list order', async (t) => {
  const { manager } = await setup(t, true);
  const saved = await manager.records('test').read('definitions', 'test');
  const config = parseLockedConfig('memory', saved.memory!);
  config.library = 'sdk';
  config.evidenceView = 'training-summary';
  config.observe = {};
  const base = manager.experimentContext('test').extend({
    callId: 'evaluate',
    signal: t.signal,
  });
  const measurement = await measurementFixture(base);
  validateMeasurement(measurement);
  const interrupted = {
    ...measurement,
    ref: measurementReference('evaluate', measurement),
  };
  const callOnly = { ...measurement, ref: 'measurement-from-sdk' };
  const otherCallOnly = { ...measurement, ref: 'measurement-from-sdk-z' };
  const second = {
    ...measurement,
    ref: measurementReference('evaluate-second', measurement),
  };
  let reverse = false;
  const receipt = {
    experimentId: 'test',
    callId: 'evaluate',
    parentCallId: 'root',
    path: 'steps/measure',
    bindingId: 'evaluator',
    contractId: 'contract.agentbench',
    input: { taskIds: ['train'] },
    status: 'succeeded',
    output: { measurementRef: measurement.ref },
  };
  const peer = { ...receipt, callId: 'peer', output: null };
  const context = base.extend({
    facts: {
      async read() {
        throw new Error('Unexpected fact read');
      },
      async write() {
        throw new Error('Read-only store');
      },
      async list(kind) {
        if (kind === 'call-attempts')
          return [{ ...receipt, status: 'running', output: null }];
        if (kind === 'calls')
          return [
            { ...receipt, attemptId: 'second' },
            peer,
            {
              ...receipt,
              callId: 'grading',
              bindingId: '_official',
              path: 'steps/grading',
              output: null,
            },
            {
              ...receipt,
              callId: 'validation',
              path: 'steps/validation',
              input: { taskIds: ['validation'] },
              output: null,
            },
            {
              ...receipt,
              callId: 'derived',
              contractId: 'contract.proposer',
              bindingId: 'worker',
              path: 'steps/derived',
              policySources: ['steps/grading'],
              output: null,
            },
          ];
        if (kind === 'measurements') {
          const rows = [
            measurement,
            interrupted,
            callOnly,
            otherCallOnly,
            second,
            { ...measurement, ref: 'foreign', experimentId: 'other' },
            { ...measurement, ref: 'unrelated', callId: 'other' },
          ];
          reverse = !reverse;
          return reverse ? rows.reverse() : rows;
        }
        return [];
      },
    },
    async readMeasurement(ref) {
      if (ref === interrupted.ref) return interrupted;
      if (ref === callOnly.ref) return callOnly;
      if (ref === otherCallOnly.ref) return otherCallOnly;
      if (ref === second.ref) return second;
      assert.equal(ref, measurement.ref);
      return measurement;
    },
  });
  const history = new MemoryHistory(context, config, {
    trainTaskIds: ['train'],
    validationTaskIds: ['validation'],
  });
  const selected = await history.select('backfill');
  assert.deepEqual([...selected.keys()].sort(), ['evaluate', 'peer']);
  assert.deepEqual(
    [...(await history.select('session-completed')).keys()].sort(),
    ['evaluate', 'peer'],
  );
  await assert.rejects(
    history.select('backfill', ['validation']),
    /business call/,
  );
  assert.doesNotThrow(await history.verify(selected, ['evaluate']));
  const catalog = await new MemoryMaterials(context, config, selected).list(
    'test',
    'evaluate',
  );
  assert.ok(Array.isArray(catalog.materials));
  assert.deepEqual(
    catalog.materials.map(({ material, attemptId }) => [
      material.name,
      attemptId,
    ]),
    [
      ['measurement ' + interrupted.ref, 'evaluate'],
      ['measurement ' + second.ref, 'evaluate-second'],
      ['measurement ' + measurement.ref, 'evaluate-second'],
      ['measurement ' + callOnly.ref, null],
      ['measurement ' + otherCallOnly.ref, null],
    ],
  );
  peer.status = 'failed';
  assert.throws(
    await history.verify(selected, ['evaluate', 'peer']),
    /Source material changed/,
  );
  assert.doesNotThrow(await history.verify(selected, ['evaluate']));
  assert.deepEqual([...(await history.select('backfill')).keys()].sort(), [
    'evaluate',
    'peer',
  ]);
});

test('CLI transfers a named library offline without exporting processing state', async (t) => {
  const { manager, cli } = await setup(t);
  const from = new ExperienceLibrary(manager.directory, 'source');
  const to = new ExperienceLibrary(manager.directory, 'target');
  const file = join(manager.rootDirectory, 'offline.json');
  editLibrary(manager.directory, {
    op: 'create',
    library: from.name,
    topic: 'Portable',
    first: { finding: 'One finding.' },
  });

  const report = await cli('export', file, '--library', 'source');
  assert.equal(report.topics, 1);
  assert.doesNotMatch(
    await readFile(file, 'utf8'),
    /private-origin|experiment_records/,
  );
  assert.equal(
    (await cli('import', file, '--library', 'target', '--replace')).changed,
    true,
  );
  assert.equal(
    (await cli('import', file, '--library', 'target')).changed,
    false,
  );
  assert.deepEqual(snapshotLibrary(from), snapshotLibrary(to));
  assert.deepEqual(to.head().receipts, {});
});

test('Memory catalogs share a file budget across measurements and preserve oversized references', async (t) => {
  const { manager } = await setup(t, true);
  const config = parseLockedConfig(
    'memory',
    (await manager.records('test').read('definitions', 'test')).memory!,
  );
  config.evidenceView = 'execution';
  config.budget.evidenceBytes = 5;
  const root = await mkdtemp(join(tmpdir(), 'memory-catalog-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new FileArtifacts(root);
  // An invalid sparse body would fail JSON parsing if the file were opened without a limit.
  const large = await artifacts.putJson('placeholder');
  const file = join(root, large.slice(9) + '.json');
  await truncate(file, evidenceReadLimit + 1);
  const small = await artifacts.putJson('hello');
  const index = await artifacts.putJson({
    entries: [large, small].map((artifactRef) => ({
      kind: 'delivery',
      access: 'delivery',
      artifactRef,
      integrity: 'complete',
    })),
  });
  const context = manager.experimentContext('test').extend({
    artifacts,
    signal: t.signal,
    async readMeasurement(ref: string) {
      return {
        schemaVersion: 'rsi.measurement/v1',
        experimentId: 'test',
        callId: 'c',
        ref,
        evidenceIndexRef: index,
      };
    },
  });
  const source = {
    callId: 'c',
    summary: {},
    attempts: [],
    fingerprint: 'test',
    callMeasurements: new Map([
      ['m1', 'c'],
      ['m2', 'c'],
    ]),
  };
  const { materials } = await new MemoryMaterials(
    context,
    config,
    new Map([['c', source]]),
  ).list('test', 'c');
  const indexes = materials.filter((row) =>
    row.material.name.includes('files omitted by evidence budget'),
  );
  assert.equal(indexes.length, 2);
  assert.ok(indexes[0]?.material.text.includes(large));
  assert.match(indexes[0]!.material.text, /uninspected/);
  assert.equal(
    materials.filter((row) => row.material.text === 'hello').length,
    1,
  );
  assert.equal((await stat(file)).size, evidenceReadLimit + 1);
  await assert.rejects(
    projectEvidence({
      artifacts,
      view: 'delivery',
      measurements: [await context.readMeasurement('m1')],
    }),
    /Cannot compare candidate deliveries/,
  );
});
