import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { access, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runCommand } from '../../src/entries/cli/commands.js';
import { object, string } from '../../src/shared/json.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import { editLibrary } from '../../src/runtime/services/experience-library.js';
import { snapshotLibrary } from '../../src/runtime/services/memory-transfer.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import {
  assignments,
  inspectAssignment,
  messageData,
  registerMemory,
  reviewed,
  scriptedAgent,
} from '../helpers/memory-agent.js';

async function setup(t: TestContext, enabled = false) {
  let business = 0,
    reviews = 0,
    agents = 0;
  const fixture = await managerFixture(async () => ({ work: ++business }), {
    plugins: [
      scriptedAgent(async (request, ctx, config) => {
        agents++;
        assert.equal(ctx.bindingId, 'backend');
        assert.equal(config.model, 'original');
        assert.equal(request.memory, undefined);
        const data = messageData(request.message);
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
  const cli = async (...argv: string[]) => {
    const report = await runCommand(['memory', ...argv], {
      signal: new AbortController().signal,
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
    assert.equal(report.exitCode, 0, report.stdout);
    return object(JSON.parse(string(report.stdout)));
  };
  return {
    manager,
    record,
    calls,
    cli,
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
