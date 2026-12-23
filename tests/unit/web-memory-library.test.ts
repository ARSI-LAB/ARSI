import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from '../../src/entries/web/server.js';
import { reviewedEdit } from '../../web/api/memory-client.js';
import { createRuntime } from '../../src/runtime/context.js';
import {
  browseLibrary,
  editLibrary,
} from '../../src/runtime/services/experience-library.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import {
  MemoryReads,
  writeExperience,
} from '../../src/runtime/services/experience-graph.js';

const first = {
  finding: '8 workers completed the batch.',
  conditions: { memoryGB: 16 },
};
const second = {
  finding: '8 workers failed with OOM.',
  conditions: { memoryGB: 8 },
  advice: 'Try 4 workers.',
};
const create = {
  op: 'create',
  library: 'team',
  topic: '缩略图并发',
  keywords: ['Thumbnails'],
  first,
};

test('Dashboard selects the original library, edits by stable ID, and protects evidence on a public server', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-library-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
  });
  t.after(() => runtime.dispose());
  const directory = runtime.manager.directory;
  const server = await createServer(runtime);
  t.after(() => server.close());
  const url = '/api/memory';
  const send = (payload: object) =>
    server.inject({ url, method: 'POST', payload });
  assert.equal((await server.inject(url)).json().total, 0);
  assert.equal(existsSync(join(directory, 'memory')), false);
  assert.equal(
    (
      await server.inject({
        url,
        method: 'POST',
        headers: { origin: 'https://other.example' },
        payload: create,
      })
    ).statusCode,
    403,
  );
  for (const payload of [
    { ...create, library: '..' },
    { ...create, library: 'a/b' },
    { ...create, first: { finding: '   ' } },
    { ...create, path: 'elsewhere' },
  ])
    assert.equal((await send(payload)).statusCode, 400);
  const created = await send(create);
  assert.equal(created.statusCode, 200);
  const { id } = created.json();
  assert.equal((await send(create)).statusCode, 409);
  assert.equal((await server.inject(url)).json().total, 0);
  const lib = new ExperienceLibrary(directory, 'team');
  const get = () =>
    browseLibrary(directory, { library: 'team', selected: id }, true).detail!;
  const ref = lib.saveMaterial({
    name: 'diagnostics',
    view: 'training',
    text: 'Out of memory.',
  });
  const reads = new MemoryReads();
  reads.remember(get());
  writeExperience(lib, reads, {
    id,
    changes: [
      { op: 'add_observation', observation: { ...second, evidence: [ref] } },
    ],
  });
  const [one, two] = get().observations;
  const { updatedAt, ...before } = two;
  assert.ok(updatedAt);
  const materialUrl = url + '/materials/' + ref;
  assert.equal(
    (await server.inject(materialUrl + '?library=team')).json().text,
    'Out of memory.',
  );
  assert.equal((await server.inject(materialUrl)).statusCode, 400);
  const publicServer = await createServer(runtime, { publicReadOnly: true });
  t.after(() => publicServer.close());
  const shared = await publicServer.inject(url + '?library=team');
  assert.equal(shared.json().writable, false);
  assert.equal(shared.json().detail.observations.length, 2);
  assert.ok(!shared.body.includes(ref));
  assert.equal(
    (await publicServer.inject(materialUrl + '?library=team')).statusCode,
    404,
  );
  assert.equal(
    (await publicServer.inject({ url, method: 'POST', payload: create }))
      .statusCode,
    405,
  );
  const update = { library: 'team', op: 'finding', id, before };
  assert.equal(
    (await send({ ...update, after: { evidence: ['invented'] } })).statusCode,
    400,
  );
  assert.equal(
    (await send({ ...update, after: { updatedAt } })).statusCode,
    400,
  );
  assert.equal(
    (await send({ ...update, after: { advice: null, evidence: [] } }))
      .statusCode,
    200,
  );
  assert.equal(
    (await send({ ...update, after: { finding: 'stale' } })).statusCode,
    409,
  );
  assert.deepEqual(get().observations[0], one);
  const latest = get().observations[1];
  assert.equal(latest.id, before.id);
  assert.deepEqual(latest.conditions, before.conditions);
  assert.equal(latest.evidence, undefined);
  assert.equal(latest.advice, undefined);
  assert.equal(
    (await server.inject(materialUrl + '?library=team')).statusCode,
    400,
  );
  assert.equal(lib.material(ref).text, 'Out of memory.');
});

test('Applying a reviewed draft keeps concurrent fields and detects any newer edit', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-review-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = {
    ...first,
    conditions: { memoryGB: 16, scope: 'local', retired: true },
  };
  const { id } = editLibrary(root, { ...create, first: original });
  const read = () =>
    browseLibrary(root, { library: 'team', selected: id }, true).detail!;
  const before = { ...original, id: read().observations[0].id };
  const draft = {
    library: 'team',
    id,
    op: 'finding' as const,
    before,
    after: {
      advice: 'Check memory.',
      conditions: { memoryGB: 16, scope: 'shared', tuned: true },
    },
  };
  editLibrary(root, {
    ...draft,
    after: {
      finding: 'New finding.',
      conditions: {
        ...original.conditions,
        memoryGB: 32,
        environment: 'linux',
      },
    },
  });
  assert.throws(() => editLibrary(root, draft), /changed/);
  const reviewed = reviewedEdit(draft, read());
  editLibrary(root, reviewed);
  const saved = read().observations[0];
  assert.equal(saved.finding, 'New finding.');
  assert.equal(saved.advice, 'Check memory.');
  assert.deepEqual(saved.conditions, {
    memoryGB: 32,
    scope: 'shared',
    environment: 'linux',
    tuned: true,
  });
  assert.throws(() => editLibrary(root, reviewed), /changed/);
  assert.throws(
    () => reviewedEdit(draft, { ...read(), observations: [] }),
    /removed or moved/,
  );
});

test('Reviewed additions compare complete findings and retargets preserve a concurrently edited multiline reason', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { id } = editLibrary(root, create);
  const read = () =>
    browseLibrary(root, { library: 'team', selected: id }, true).detail!;
  const add = {
    library: 'team',
    id,
    op: 'finding' as const,
    after: { ...first, conditions: { memoryGB: 32 } },
  };
  editLibrary(root, reviewedEdit(add, read()));
  editLibrary(root, reviewedEdit(add, read()));
  assert.deepEqual(
    read().observations.map((item) => item.conditions?.memoryGB),
    [16, 32],
  );

  const to = editLibrary(root, { ...create, topic: 'Source' }).id;
  const newTo = editLibrary(root, { ...create, topic: 'Destination' }).id;
  const link = { library: 'team', id, op: 'link' as const, to };
  const before = 'First\r\nSecond';
  editLibrary(root, { ...link, after: before });
  editLibrary(root, { ...link, before, after: 'Concurrent change' });
  editLibrary(
    root,
    reviewedEdit({ ...link, before, newTo, after: 'First\nSecond' }, read()),
  );
  assert.equal(read().relations[0].to, newTo);
  assert.equal(read().relations[0].reason, 'Concurrent change');
});

test('Dashboard compares original objects, preserves unrelated edits, and keeps typed conditions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-edit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { id } = editLibrary(root, create);
  const { id: to } = editLibrary(root, {
    ...create,
    topic: 'Check parameters',
  });
  const update = (change: object) =>
    editLibrary(root, { library: 'team', id, ...change });
  const read = () =>
    browseLibrary(root, { library: 'team', selected: id }, true).detail!;
  const original = read().observations[0];
  const initial = { topic: create.topic, keywords: create.keywords };
  update({ op: 'topic', before: initial, after: { topic: 'Workers' } });
  assert.throws(
    () =>
      update({
        op: 'topic',
        before: initial,
        after: { keywords: ['Threads'] },
      }),
    /changed/,
  );
  update({ op: 'link', to, after: 'Check logs' });
  assert.deepEqual(read().observations[0], original);
  assert.equal(
    browseLibrary(root, { library: 'team', selected: to }, true).detail!
      .incoming[0].sourceId,
    id,
  );
  update({ op: 'finding', after: second });
  update({ op: 'finding', after: second });
  const before = { ...first, id: original.id };
  update({
    op: 'finding',
    before,
    after: { conditions: { memoryGB: 8, safe: false } },
  });
  assert.equal(read().observations.length, 2);
  assert.deepEqual(read().observations[0].conditions, {
    memoryGB: 8,
    safe: false,
  });
  assert.throws(() => update({ op: 'finding', before }), /changed/);
  const edited = reviewedEdit(
    {
      library: 'team',
      id,
      op: 'finding',
      before,
      after: { advice: 'Keep this finding.' },
    },
    read(),
  );
  editLibrary(root, edited);
  assert.equal(read().observations.length, 2);
  assert.equal(read().observations[0].advice, 'Keep this finding.');
  update({
    op: 'finding',
    before: { ...second, id: read().observations[1].id },
  });
  assert.throws(
    () =>
      update({
        op: 'finding',
        before: {
          ...before,
          conditions: { memoryGB: 8, safe: false },
          advice: 'Keep this finding.',
        },
      }),
    /at least one/,
  );
  assert.throws(
    () => update({ op: 'link', to: id, after: 'Self' }),
    /different/,
  );
  assert.throws(
    () => update({ op: 'link', to, after: 'Different reason' }),
    /changed/,
  );
  assert.throws(
    () => update({ op: 'link', to: 'missing', after: 'Missing' }),
    /exists/,
  );
  update({ op: 'link', to, before: 'Check logs', after: 'Read logs' });
  assert.equal(read().relations[0].reason, 'Read logs');
  const other = editLibrary(root, { ...create, topic: 'Alternative' }).id;
  assert.throws(
    () =>
      update({
        op: 'link',
        to,
        before: 'Read logs',
        newTo: 'missing',
        after: 'New link',
      }),
    /exists/,
  );
  assert.equal(read().relations[0].to, to);
  update({
    op: 'link',
    to,
    before: 'Read logs',
    newTo: other,
    after: 'Updated',
  });
  assert.equal(read().relations[0].to, other);
  assert.deepEqual(
    browseLibrary(root, { library: 'team', selected: to }, true).detail!
      .incoming,
    [],
  );
  assert.equal(
    browseLibrary(root, { library: 'team', selected: other }, true).detail!
      .incoming[0].sourceId,
    id,
  );
  update({ op: 'link', to: other, before: 'Updated' });
  assert.deepEqual(read().relations, []);
});
