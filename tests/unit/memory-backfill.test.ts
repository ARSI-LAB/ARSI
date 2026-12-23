import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { access, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isExecutionActive } from '../../src/runtime/manager/execution-lock.js';
import type { JsonObject, RuntimeContext } from '../../src/contracts/index.js';
import { measurementReference } from '../../src/runtime/manager/facts.js';
import type { ScopedStore } from '../../src/runtime/storage/experiment-records.js';
import { PersistenceError } from '../../src/runtime/storage/persistence-error.js';
import { runCommand } from '../../src/entries/cli/commands.js';
import { object, string } from '../../src/shared/json.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import { editLibrary } from '../../src/runtime/services/experience-library.js';
import { snapshotLibrary } from '../../src/runtime/services/memory-transfer.js';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';
import { MemoryHistory } from '../../src/runtime/evolution/memory-history.js';
import { MemorySync } from '../../src/runtime/services/memory-sync.js';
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
  scriptedAgent,
} from '../helpers/memory-agent.js';

async function setup(
  t: TestContext,
  enabled = false,
  beforeAgent?: (ctx: RuntimeContext, data: JsonObject) => Promise<void>,
  cleanupReserveMs = 500,
) {
  let business = 0,
    reviews = 0,
    agents = 0;
  const fixture = await managerFixture(async () => ({ work: ++business }), {
    ...(beforeAgent ? { budget: { cleanupReserveMs } } : {}),
    plugins: [
      scriptedAgent(async (request, ctx, config) => {
        agents++;
        const data = messageData(request.message);
        await beforeAgent?.(ctx, data);
        assert.equal(ctx.bindingId, 'backend');
        assert.equal(config.model, 'original');
        assert.equal(request.memory, undefined);
        if (data.calls) return { text: JSON.stringify(assignments(data)) };
        if (data.task) {
          await inspectAssignment(data, ctx);
          reviews++;
          await ctx.charge('modelTokens', 10);
        }
        return reviewed;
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

for (const boundary of ['Organizer receipt', 'first settlement'])
  test(`Repeating an interrupted backfill after the ${boundary} reuses reviews and edits`, async (t) => {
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
    if (boundary === 'Organizer receipt') {
      const facts = manager.records('test');
      const write = facts.write.bind(facts);
      facts.write = async (kind, key, value) => {
        if (
          kind === 'evolution-runs' &&
          value.status === 'prepared' &&
          Array.isArray(value.sourceStamps) &&
          object(value.sourceStamps[0]).decision
        ) {
          facts.write = write;
          throw new Error('Interrupted backfill settlement');
        }
        await write(kind, key, value);
      };
    } else {
      const complete = MemoryHistory.prototype.complete;
      t.mock.method(
        MemoryHistory.prototype,
        'complete',
        async function (
          this: MemoryHistory,
          ...args: Parameters<typeof complete>
        ) {
          await complete.apply(this, args);
          throw new PersistenceError(
            new Error('Interrupted backfill settlement'),
          );
        },
        { times: 1 },
      );
    }
    await assert.rejects(
      backfillMemory(manager, 'test', { callIds: calls }),
      /Interrupted backfill settlement/,
    );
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
    const lib = new ExperienceLibrary(manager.directory);
    assert.equal(snapshotLibrary(lib).experiences[0].observations.length, 1);
    assert.equal(
      (await backfillMemory(manager, 'test', { callIds: calls })).status,
      'skipped',
    );
  });

test('Cancellation reports only committed calls, independently of Git publication', async (t) => {
  const { command, path, calls } = await setup(t);
  const first = new AbortController();
  const complete = MemoryHistory.prototype.complete;
  let committed: string | undefined;
  t.mock.method(
    MemoryHistory.prototype,
    'complete',
    async function (this: MemoryHistory, ...args: Parameters<typeof complete>) {
      const changed = await complete.apply(this, args);
      committed = args[1];
      first.abort(new Error('Stopped after first call'));
      return changed;
    },
    { times: 1 },
  );
  const interrupted = await command(first.signal, 'backfill', 'test');
  assert.equal(interrupted.exitCode, 130);
  const report = object(JSON.parse(string(interrupted.stdout)));
  assert.deepEqual(report.processedRefs, [
    { origin: 'test', callId: committed },
  ]);

  const publication = new AbortController();
  await writeFile(
    path,
    'library: shared-test\nshared: https://example.invalid/team.git\n',
  );
  t.mock.method(MemorySync.prototype, 'pull', async () => {});
  t.mock.method(MemorySync.prototype, 'publish', async () => {
    publication.abort(new Error('Stopped during Git push'));
    throw publication.signal.reason;
  });
  const shared = await command(
    publication.signal,
    'backfill',
    'test',
    '--config',
    path,
  );
  assert.equal(shared.exitCode, 130);
  const saved = object(JSON.parse(string(shared.stdout)));
  assert.ok(Array.isArray(saved.processedRefs));
  assert.deepEqual(
    saved.processedRefs.map((ref) => object(ref).callId).sort(),
    [...calls].sort(),
  );
  assert.equal(saved.syncStatus, 'unknown');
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

test(
  'Backfill records unknown calls and releases the lock when an Agent ignores cancellation',
  { timeout: 25000 },
  async (t) => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { manager, path, calls } = await setup(t, false, () => blocked);
    await writeFile(path, 'budget: {timeoutSeconds: 2}\n');
    const fallback = setTimeout(release, 12000);
    try {
      const result = await backfillMemory(manager, 'test', {
        config: path,
        callIds: [calls[0]],
      });
      assert.equal(result.status, 'rejected');
      assert.equal(result.cleanupStatus, 'unconfirmed');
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

function stallUnknownReceipt(facts: ScopedStore, barrier: Promise<void>) {
  const commit = facts.commitAttempt!.bind(facts);
  const stalled: { id?: string; write?: Promise<void> } = {};
  facts.commitAttempt = async (receipt, change) => {
    if (
      receipt.bindingId === 'backend' &&
      change.type === 'attempt.finished' &&
      change.patch.status === 'unknown'
    ) {
      stalled.id = string(receipt.callId);
      stalled.write = barrier.then(() => commit(receipt, change));
      return stalled.write;
    }
    await commit(receipt, change);
  };
  return stalled;
}

test(
  'Backfill releases the lock and identifies a stalled terminal receipt',
  { timeout: 25000 },
  async (t) => {
    let releaseAgent!: () => void;
    const agent = new Promise<void>((resolve) => {
      releaseAgent = resolve;
    });
    let releaseWrite!: () => void;
    const barrier = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const { manager, path, calls } = await setup(t, false, () => agent);
    await writeFile(path, 'budget: {timeoutSeconds: 2}\n');
    const facts = manager.records('test');
    const stalled = stallUnknownReceipt(facts, barrier);
    const fallback = setTimeout(releaseWrite, 12000);
    try {
      const result = await backfillMemory(manager, 'test', {
        config: path,
        callIds: [calls[0]],
      });
      assert.equal(result.status, 'rejected');
      assert.equal(result.cleanupStatus, 'unconfirmed');
      assert.ok(stalled.id);
      assert.ok(
        Array.isArray(result.pendingReceiptIds) &&
          result.pendingReceiptIds.includes(stalled.id),
      );
      assert.equal((await facts.read('calls', stalled.id)).status, 'running');
      releaseAgent();
      const retry = await backfillMemory(manager, 'test', {
        callIds: [calls[1]],
      });
      assert.deepEqual(retry.processedRefs, [
        { origin: 'test', callId: calls[1] },
      ]);
    } finally {
      clearTimeout(fallback);
      releaseAgent();
      releaseWrite();
      await stalled.write;
    }
    assert.equal((await facts.read('calls', stalled.id)).status, 'unknown');
  },
);

test(
  'Cancelled backfill reports outstanding writes on the CLI within one cleanup reserve',
  { timeout: 15000 },
  async (t) => {
    const controller = new AbortController();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reserve = 1500;
    let cancelled = 0;
    const { manager, command } = await setup(
      t,
      false,
      async () => {
        cancelled = performance.now();
        controller.abort(new Error('Interrupted by user'));
        await barrier;
      },
      reserve,
    );
    const facts = manager.records('test');
    const stalled = stallUnknownReceipt(facts, barrier);
    const fallback = setTimeout(release, 9000);
    try {
      const result = await command(controller.signal, 'backfill', 'test');
      assert.equal(result.exitCode, 130);
      const report = object(JSON.parse(string(result.stdout)));
      assert.equal(report.status, 'cancelled');
      assert.match(string(report.reason), /Interrupted by user/);
      assert.equal(report.cleanupStatus, 'unconfirmed');
      assert.ok(
        stalled.id &&
          Array.isArray(report.pendingReceiptIds) &&
          report.pendingReceiptIds.includes(stalled.id),
      );
      // Allow for scheduling and releasing the filesystem lock, but not a second reserve.
      assert.ok(performance.now() - cancelled < reserve * 1.75);
    } finally {
      clearTimeout(fallback);
      release();
      await stalled.write;
    }
  },
);

function checkpoint() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

test(
  'A pending start holds the lock through its queued terminal receipt after cancellation',
  { timeout: 15000 },
  async (t) => {
    const controller = new AbortController();
    const { manager, counts } = await setup(t, false, async () => {});
    const facts = manager.records('test');
    const commit = facts.commitAttempt!.bind(facts);
    const opening = checkpoint();
    const finishing = checkpoint();
    const terminal = checkpoint();
    let id: string | undefined;
    facts.commitAttempt = async (receipt, change) => {
      if (
        receipt.bindingId === 'backend' &&
        change.type === 'attempt.started'
      ) {
        id = string(receipt.callId);
        controller.abort(new Error('Cancelled during admission'));
        await opening.wait;
      }
      if (receipt.callId === id && change.type === 'attempt.finished') {
        finishing.release();
        await terminal.wait;
      }
      await commit(receipt, change);
    };
    const fallback = setTimeout(() => {
      opening.release();
      terminal.release();
    }, 9000);
    try {
      const result = await backfillMemory(manager, 'test', {
        signal: controller.signal,
      });
      assert.equal(result.status, 'cancelled');
      assert.equal(result.cleanupStatus, 'unconfirmed');
      assert.ok(
        id &&
          Array.isArray(result.pendingReceiptIds) &&
          result.pendingReceiptIds.includes(id),
      );
      await assert.rejects(backfillMemory(manager, 'test'), {
        code: 'ELOCKED',
      });
      opening.release();
      await finishing.wait;
      assert.equal((await facts.read('calls', id)).status, 'running');
      await assert.rejects(backfillMemory(manager, 'test'), {
        code: 'ELOCKED',
      });
    } finally {
      clearTimeout(fallback);
      opening.release();
      terminal.release();
    }
    while (await isExecutionActive(manager.directory, 'test'))
      await delay(10, undefined, { signal: t.signal });
    assert.equal((await facts.read('calls', id)).status, 'unknown');
    assert.equal(counts().agents, 0);
  },
);

test('Cancelled backfill identifies a receipt whose terminal writes reject immediately', async (t) => {
  const controller = new AbortController();
  const { manager } = await setup(t, false, async () => {
    controller.abort(new Error('Cancelled during Agent execution'));
  });
  const facts = manager.records('test');
  const commit = facts.commitAttempt!.bind(facts);
  let id: string | undefined;
  facts.commitAttempt = async (receipt, change) => {
    if (receipt.bindingId === 'backend' && change.type === 'attempt.finished') {
      id = string(receipt.callId);
      throw new Error('Cannot commit terminal receipt');
    }
    await commit(receipt, change);
  };
  const result = await backfillMemory(manager, 'test', {
    signal: controller.signal,
  });
  assert.equal(result.status, 'cancelled');
  assert.equal(result.cleanupStatus, 'unconfirmed');
  assert.ok(
    id &&
      Array.isArray(result.pendingReceiptIds) &&
      result.pendingReceiptIds.includes(id),
  );
  assert.equal((await facts.read('calls', id)).status, 'running');
});

for (const phase of ['started', 'usage'])
  test(
    `Cancelled backfill retains ownership of a delayed ${phase} write`,
    { timeout: 15000 },
    async (t) => {
      const { manager, command, counts } = await setup(
        t,
        false,
        async () => {},
      );
      const controller = new AbortController();
      const barrier = checkpoint();
      const facts = manager.records('test');
      const write = facts.write.bind(facts);
      facts.write = async (kind, key, value) => {
        if (
          kind === 'evolution-runs' &&
          (phase === 'started'
            ? value.status === 'started'
            : value.usage !== undefined) &&
          !controller.signal.aborted
        ) {
          controller.abort(new Error('Cancelled during ' + phase));
          await barrier.wait;
        }
        await write(kind, key, value);
      };
      const fallback = setTimeout(barrier.release, 9000);
      try {
        const result = await command(controller.signal, 'backfill', 'test');
        assert.equal(result.exitCode, 130);
        const report = object(JSON.parse(string(result.stdout)));
        assert.equal(report.status, 'cancelled');
        assert.equal(report.cleanupStatus, 'unconfirmed');
        assert.ok(Array.isArray(report.processedRefs));
        assert.equal(report.processedRefs.length, phase === 'started' ? 0 : 2);
        await assert.rejects(backfillMemory(manager, 'test'), {
          code: 'ELOCKED',
        });
      } finally {
        clearTimeout(fallback);
        barrier.release();
      }
      while (await isExecutionActive(manager.directory, 'test'))
        await delay(10, undefined, { signal: t.signal });
      assert.equal(counts().agents, phase === 'started' ? 0 : 4);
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
  const runs: JsonObject[] = [];
  const receipt = {
    experimentId: 'test',
    callId: 'evaluate',
    parentCallId: 'root',
    path: 'steps/measure',
    bindingId: 'evaluator',
    contractId: 'contract.agentbench',
    status: 'succeeded',
    output: { measurementRef: measurement.ref },
  };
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
        if (kind === 'calls') return [{ ...receipt, attemptId: 'second' }];
        if (kind === 'evolution-runs') return runs;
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
  const history = new MemoryHistory(context, config);
  const selected = await history.select('backfill');
  assert.doesNotThrow(await history.verify(selected, ['evaluate']));
  runs.push({
    kind: 'memory',
    experimentId: 'test',
    evolutionId: 'review',
    policyScopeId: 'memory-backfill',
    stepPath: 'backfill/request',
    library: config.library,
    configDigest: config.digest,
    status: 'prepared',
    sourceStamps: [
      {
        origin: 'test',
        callId: 'evaluate',
        fingerprint: selected.get('evaluate')!.fingerprint,
      },
    ],
  });
  assert.equal(
    (await history.preparedBackfill('backfill/request'))?.evolutionId,
    'review',
  );
  assert.equal(
    (await history.preparedBackfill('backfill/request'))?.evolutionId,
    'review',
  );
  const catalog = await new MemoryMaterials(context, config, selected).list(
    'test',
    'evaluate',
  );
  assert.ok(Array.isArray(catalog.materials));
  assert.deepEqual(
    catalog.materials.map((item) => [
      object(item).name,
      object(item).attemptId,
    ]),
    [
      ['measurement ' + interrupted.ref, 'evaluate'],
      ['measurement ' + second.ref, 'evaluate-second'],
      ['measurement ' + measurement.ref, 'evaluate-second'],
      ['measurement ' + callOnly.ref, null],
      ['measurement ' + otherCallOnly.ref, null],
    ],
  );
  assert.equal(await history.complete(selected, 'evaluate'), true);
  assert.equal((await history.select('backfill')).size, 0);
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
