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
  assignments,
  inspectAssignment,
  messageData,
  registerMemory,
  reviewed,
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
        assert.equal(ctx.bindingId, 'backend');
        assert.equal(config.model, 'original');
        assert.equal(request.memory, undefined);
        if (data.calls) return submit(ctx, { tasks: assignments(data) });
        if (data.task) {
          await inspectAssignment(data, ctx);
          reviews++;
          await ctx.charge('modelTokens', 10);
        }
        return reviewed(ctx);
      }),
    ],
    register: registerMemory,
    bindings: {
      backend: { plugin: 'test.backend', config: { model: 'original' } },
    },
    policy: {
      defaults: { memory: enabled ? { configFile: './memory.yaml' } : false },
      steps: [
        { id: 'first', type: 'invoke', use: 'driver' },
        { id: 'second', type: 'invoke', use: 'driver' },
      ],
      output: {},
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
  assert.ok(Array.isArray(preview.pending));
  assert.deepEqual(
    preview.pending.map((row) => object(row).callId),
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
  assert.deepEqual(first.processedRefs, [{ origin: 'test', callId: calls[1] }]);
  assert.deepEqual(
    lib.read((db) =>
      db
        .prepare('SELECT callId FROM experiment_records')
        .all()
        .map((row) => row.callId),
    ),
    [calls[1]],
  );
  const all = await cli('backfill', 'test');
  assert.deepEqual(all.usage, first.usage);
  assert.deepEqual(all.processedRefs, [{ origin: 'test', callId: calls[0] }]);
  assert.equal((await cli('backfill', 'test')).status, 'skipped');
  assert.deepEqual(counts(), { business: 2, reviews: 2, agents: 6 });
  await writeFile(
    path,
    'library: other\ntargets: {include: []}\ntrigger: {every: 100}\n',
  );
  const other = await cli('backfill', 'test', '--config', path);
  assert.equal(other.library, 'other');
  assert.ok(Array.isArray(other.processedRefs));
  assert.equal(other.processedRefs.length, 2);
  assert.equal(counts().business, 2);
  assert.equal(counts().reviews, 4);
  assert.deepEqual(await facts.read('budgets', 'test'), budget);
  assert.deepEqual(await manager.get('test'), record);
});

test('A failed batch commit rolls back all completion flags and reuses the reviews on retry', async (t) => {
  const { manager, calls, counts } = await setup(
    t,
    false,
    async (ctx, data) => {
      if (data.task && object(data.task).id === 'task-1')
        await ctx.callAgentTool('memory_write', {
          topic: 'Backfill',
          changes: [
            {
              op: 'add_observation',
              observation: { finding: 'Committed once.' },
            },
          ],
        });
    },
  );
  const lib = new ExperienceLibrary(manager.directory);
  lib.write((db) =>
    db.exec(`
      CREATE TRIGGER fail_second BEFORE UPDATE OF status ON experiment_records
      WHEN NEW.status='processed' AND EXISTS (SELECT 1 FROM experiment_records WHERE status='processed')
      BEGIN SELECT RAISE(ABORT,'Interrupted backfill settlement'); END;
    `),
  );
  await assert.rejects(
    backfillMemory(manager, 'test', { callIds: calls }),
    /Interrupted backfill settlement/,
  );
  assert.equal(
    lib.read(
      (db) =>
        db
          .prepare(
            "SELECT count(*) AS n FROM experiment_records WHERE status='pending'",
          )
          .get()?.n,
    ),
    2,
  );
  lib.write((db) => db.exec('DROP TRIGGER fail_second'));
  const prior = (await manager.records('test').list('evolution-runs')).find(
    (run) => run.status === 'prepared',
  );
  assert.ok(prior);
  const result = await backfillMemory(manager, 'test', {
    callIds: [...calls].reverse(),
  });
  assert.equal(result.evolutionId, prior.evolutionId);
  assert.equal(result.status, 'updated');
  assert.ok(
    Array.isArray(result.processedRefs) && result.processedRefs.length === 2,
  );
  assert.deepEqual(counts(), { business: 2, agents: 4, reviews: 2 });
  assert.equal(snapshotLibrary(lib).experiences[0].observations.length, 1);
  assert.equal(
    (await backfillMemory(manager, 'test', { callIds: calls })).status,
    'skipped',
  );
});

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

test('backfill refuses a different branch before reviewing or registering pending calls', async (t) => {
  const { manager, path, counts } = await setup(t, false, async (ctx, data) => {
    if (data.task)
      await ctx.callAgentTool('memory_write', { topic: 'Wrong branch' });
  });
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
  const records = () =>
    lib.read((db) => db.prepare('SELECT * FROM experiment_records').all());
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
  assert.deepEqual(preview.pending, []);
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
  for (const name of ['recipe.yaml', 'policy.yaml', 'memory.yaml'])
    await rm(join(manager.rootDirectory, name));
  const preview = await cli('backfill', 'test', '--dry-run');
  assert.equal(preview.source, 'experiment');
  assert.equal(preview.library, 'prior');
  assert.deepEqual(preview.pending, []);
  assert.equal((await cli('backfill', 'test')).status, 'skipped');
  await writeFile(path, 'recommendation: false\n');
  const report = await cli('backfill', 'test', '--config', path);
  assert.equal(report.library, 'default');
  assert.equal(report.shared, null);
  assert.equal(counts().reviews, 3);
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
        assert.deepEqual(retry.processedRefs, [
          { origin: 'test', callId: calls[0] },
        ]);
      } finally {
        clearTimeout(fallback);
        release();
      }
    },
  );

test('Backfill does not resolve online trigger steps, recipients or recommendation bindings', async (t) => {
  const { cli, path, counts } = await setup(t);
  await writeFile(
    path,
    [
      'trigger: {on: after-step, step: anotherPolicyStep}',
      'targets: {include: [anotherConsumer]}',
      'recommendation: {agentRef: anotherAgent}',
      'evidence: {includeSteps: [first]}',
    ].join('\n'),
  );
  const report = await cli('backfill', 'test', '--config', path);
  assert.ok(Array.isArray(report.processedRefs));
  assert.equal(report.processedRefs.length, 1);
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
  assert.ok(Array.isArray(preview.pending));
  assert.equal(object(preview.pending[0]).callStatus, 'unknown');
  await assert.rejects(access(join(manager.directory, 'memory')), {
    code: 'ENOENT',
  });
  const result = await backfillMemory(manager, 'test', { callIds: [callId] });
  assert.equal(result.status, 'rejected');
  assert.deepEqual(result.processedRefs, []);
  assert.ok(Array.isArray(result.results));
  assert.equal(object(result.results[0]).status, 'pending');
  assert.equal((await facts.read('calls', callId)).status, 'running');
  assert.deepEqual(counts(), { business: 2, reviews: 0, agents: 0 });
  const lib = new ExperienceLibrary(manager.directory);
  assert.equal(
    lib.read(
      (db) =>
        db
          .prepare('SELECT status FROM experiment_records WHERE callId=?')
          .get(callId)?.status,
    ),
    'pending',
  );
  await facts.write('calls', callId, { ...receipt, status: 'failed' });
  assert.deepEqual((await cli(...args)).processedRefs, [
    { origin: 'test', callId },
  ]);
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
  assert.deepEqual([...(await history.select('loop')).keys()].sort(), [
    'evaluate',
    'peer',
  ]);
  await assert.rejects(
    history.select('backfill', ['validation']),
    /Not a business call/,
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
  // A changed receipt stays pending without blocking an unchanged peer.
  peer.status = 'failed';
  const errors = await history.complete(selected, ['evaluate', 'peer']);
  assert.deepEqual([...errors.keys()], ['peer']);
  assert.deepEqual([...(await history.select('backfill')).keys()], ['peer']);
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
  from.write((db) =>
    db
      .prepare("INSERT INTO experiment_records VALUES(?,?,'pending')")
      .run('private-origin', 'call'),
  );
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
  assert.deepEqual(
    to.read((db) => db.prepare('SELECT * FROM experiment_records').all()),
    [],
  );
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
