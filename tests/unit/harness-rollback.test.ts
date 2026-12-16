import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtemp,
  stat,
  rm,
  readFile,
  writeFile,
  mkdir,
  copyFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { EditChange, ChangeManifest } from '../../src/contracts/index.js';
import {
  captureEdits,
  replay,
  shift,
  type Tree,
} from '../../src/plugins/shared/agent-editing/rollback/patches.js';
import {
  applyChanges,
  rollbackPlan,
  verifyPatches,
  type ActiveChanges,
} from '../../src/plugins/shared/agent-editing/rollback/verification.js';

const a = 'plugins/office-base/memory/delivery.md',
  b = 'plugins/office-base/memory/other.md';
function tree(entries: Record<string, string>, mode = 0o644): Tree {
  return new Map(
    Object.entries(entries).map(([path, text]) => [
      path,
      { path, mode, base64: Buffer.from(text).toString('base64') },
    ]),
  );
}
const change = (changeId: string, path: string): EditChange => ({
  changeId,
  action: 'modify',
  componentLayer: 'memory',
  componentIds: [],
  files: [path],

  description: 'rule',
  rationale: 'Evidence',
  targetTasks: ['train'],
  expectedBehavior: 'Check',
  expectedOutcome: 'Correct',
  whyThisComponent: 'Static',
  patternIds: ['p'],
  riskTasks: [],
});
const a1 = change('A', a),
  b1 = change('B', b);
function rollbackFixture(mode = 0o644) {
  const before = tree({ [a]: '' }, mode);
  const after = tree({ [a]: 'one\n', [b]: 'two\n' }, mode);
  const changes = [a1, b1];
  const patches = captureEdits(before, after, changes);
  const active: ActiveChanges = new Map(
    changes.map((change) => [
      change.changeId,
      {
        change,
        round: 1,
        patches: patches.filter((p) => p.changeId === change.changeId),
      },
    ]),
  );
  return { before, after, active };
}
const revert = (c: EditChange): EditChange => ({
  ...c,
  action: 'revert',
  revertsChangeId: c.changeId,
  changeId: 'undo-' + c.changeId,
});
const manifest = (...changes: EditChange[]): ChangeManifest => ({
  patterns: [],
  responses: [],
  changes,
});
test('the host rejects a forged rollback, undeclared changes and a partial atomic rollback', () => {
  const { before, after, active } = rollbackFixture();
  assert.throws(() =>
    verifyPatches(after, after, manifest(revert(a1)), active),
  );
  assert.throws(() =>
    verifyPatches(after, before, manifest(revert(a1)), active),
  );
  assert.throws(() =>
    verifyPatches(after, before, manifest(revert(a1), revert(a1)), active),
  );
  const atomic: ActiveChanges = new Map(
    [...active].map(([id, v]) => [
      id,
      { ...v, change: { ...v.change, atomic: true, groupId: 'pair' } },
    ]),
  );
  assert.throws(
    () => verifyPatches(after, before, manifest(revert(a1)), atomic),
    /atomic/,
  );
  const result = verifyPatches(
    after,
    before,
    manifest(revert(a1), revert(b1)),
    atomic,
  );
  assert.deepEqual(replay(after, result.undo), before);
});
test('same file changes retain exact byte ranges and block overlaps', () => {
  const original = tree({ [a]: 'core\r\nstart\nend' }),
    edited = tree({ [a]: 'core\r\nSTART\nEND' });
  const owners = [a1, change('C', a)].map((c, i) => ({
    ...c,
    spans: [
      {
        path: a,
        beforeStart: i + 2,
        beforeEnd: i + 3,
        afterStart: i + 2,
        afterEnd: i + 3,
      },
    ],
  }));
  assert.throws(
    () => captureEdits(original, edited, [a1, change('C', a)]),
    /spans/,
  );
  const patches = captureEdits(original, edited, owners);
  assert.deepEqual(replay(edited, patches, true), original);
  assert.throws(() => shift(patches[0]!, patches), /Overlapping/);
  const single: ActiveChanges = new Map(
    owners.map((c, i) => [
      c.changeId,
      { change: c, round: 1, patches: [patches[i]!] },
    ]),
  );
  const revised = tree({ [a]: 'core\r\nSTART\nreplaced' });
  const replacement = change('replace-C', a);
  assert.throws(
    () =>
      verifyPatches(
        edited,
        tree({ [a]: 'new header\ncore\r\nSTART\nEND' }),
        manifest({ ...replacement, supersedesChangeIds: ['C'] }),
        single,
      ),
    /actually change/,
  );
  assert.throws(
    () => verifyPatches(edited, revised, manifest(replacement), single),
    /Overlapping/,
  );
  assert.deepEqual(
    replay(
      edited,
      verifyPatches(
        edited,
        revised,
        manifest({ ...replacement, supersedesChangeIds: ['C'] }),
        single,
      ).edits,
    ),
    revised,
  );
  assert.throws(() =>
    verifyPatches(edited, original, manifest(revert(owners[1]!)), single),
  );
  assert.throws(
    () =>
      verifyPatches(
        edited,
        original,
        manifest(revert(owners[1]!), change('D', a)),
        single,
      ),
    /Overlapping/,
  );
});
test('standalone CLI previews, aborts conflicting batches and restores empty versus absent files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-rollback-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const save = async (path: string, data: string) => {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), data);
  };
  await mkdir(join(root, 'tools'));
  await copyFile(
    resolve('src/plugins/shared/agent-editing/rollback/changes.mjs'),
    join(root, 'tools/changes.mjs'),
  );
  const target = parse(
    await readFile('examples/harness/dsh-ahe/target.yaml', 'utf8'),
  );
  await save(
    'context/input.json',
    JSON.stringify({
      currentRound: 1,
      edit: {
        limits: {},
        protected: target.protected,
        entries: target.entries.map((entry: { content: object }) => ({
          ...entry,
          ...entry.content,
        })),
      },
    }),
  );
  await save(
    'context/history/H1/manifest.json',
    JSON.stringify(manifest(a1, b1)),
  );
  const dest = 'delivery/change-manifest.json';
  await save(dest, JSON.stringify(manifest()));
  await save('delivery/candidate/' + a, 'one\n');
  await save('delivery/candidate/' + b, 'conflict');
  // Match the file mode observed by the CLI on this filesystem.
  const mode = (await stat(join(root, 'delivery/candidate', a))).mode & 0o777;
  const { before, after, active } = rollbackFixture(mode);
  await save(
    'tools/data/change-index.json',
    JSON.stringify(
      [...active.values()].map(({ change, round }) => ({
        changeId: change.changeId,
        round,
      })),
    ),
  );
  await save(
    'tools/data/patches.json',
    JSON.stringify(rollbackPlan(after, active)),
  );
  const args = [
    '--reason',
    'bad rule',
    '--expected-behavior',
    'allow',
    '--expected-outcome',
    'workbook ready',
  ];
  const run = (...params: string[]) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        ['tools/changes.mjs', 'revert', ...params],
        { cwd: root, encoding: 'utf8', stdio: 'pipe' },
      ),
    );
  assert.throws(
    () => run('A', 'B', ...args),
    /Working file changed: .*other[.]md/,
  );
  assert.equal(
    await readFile(join(root, dest), 'utf8'),
    JSON.stringify(manifest()),
  );
  assert.equal(
    await readFile(join(root, 'delivery/candidate', a), 'utf8'),
    'one\n',
  );
  await save('delivery/candidate/' + b, 'two\n');
  const inputPath = 'context/input.json';
  const settings = JSON.parse(await readFile(join(root, inputPath), 'utf8'));
  settings.edit.limits.allowedPaths = [b];
  await save(inputPath, JSON.stringify(settings));
  assert.throws(() => run('A', 'B', ...args), /Unauthorized path/);
  settings.edit.limits = {};
  await save(inputPath, JSON.stringify(settings));
  assert.equal(run('A', 'B', '--dry-run').status, 'preview');
  // Simulate an I/O error after both candidate files changed but before the manifest is published.
  await save(
    'interrupt.cjs',
    `
    const fs = require('node:fs');
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to.endsWith('change-manifest.json')) throw new Error('interrupted manifest write');
      return rename(from, to);
    };
    require('node:module').syncBuiltinESMExports();`,
  );
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [
          '--require',
          './interrupt.cjs',
          'tools/changes.mjs',
          'revert',
          'A',
          'B',
          ...args,
        ],
        { cwd: root, stdio: 'pipe' },
      ),
    /interrupted manifest write/,
  );
  assert.equal(
    await readFile(join(root, dest), 'utf8'),
    JSON.stringify(manifest()),
  );
  assert.equal(
    await readFile(join(root, 'delivery/candidate', a), 'utf8'),
    'one\n',
  );
  assert.equal(
    await readFile(join(root, 'delivery/candidate', b), 'utf8'),
    'two\n',
  );
  assert.throws(() => run('A', 'B'), /expected-outcome/);
  assert.equal(run('A', 'B', ...args).status, 'success');
  assert.equal(await readFile(join(root, 'delivery/candidate', a), 'utf8'), '');
  await assert.rejects(readFile(join(root, 'delivery/candidate', b)), /ENOENT/);
  assert.throws(() => run('A', ...args), /inactive/);
  const m = JSON.parse(await readFile(join(root, dest), 'utf8'));
  assert.equal(m.changes[0].rationale, 'bad rule');
  assert.equal(m.changes[1].expectedOutcome, 'workbook ready');
  assert.deepEqual(
    replay(after, verifyPatches(after, before, m, active).undo),
    before,
  );
});

test('reverting a replacement restores the old ID and rebases it across an unrelated edit', () => {
  const base = tree({ [a]: 'header\ncore\nfooter\n' });
  const body = tree({ [a]: 'header\nB\nfooter\n' });
  const replaced = tree({ [a]: 'header\nD1\nD2\nfooter\n' });
  const extended = tree({ [a]: 'C\nheader\nD1\nD2\nfooter\n' });
  const restored = tree({ [a]: 'C\nheader\nB\nfooter\n' });
  const final = tree({ [a]: 'C\nheader\ncore\nfooter\n' });
  const rule = change('B', a);
  const revision = { ...change('D', a), supersedesChangeIds: ['B'] };
  let live: ActiveChanges = new Map();
  let parent = base;
  let round = 0;
  const submit = (c: EditChange, child: Tree) => {
    const patches = verifyPatches(parent, child, manifest(c), live);
    live = applyChanges(live, [c], patches, ++round);
    parent = child;
  };
  submit(rule, body);
  submit(revision, replaced);
  assert.deepEqual([...live.keys()], ['D']);
  submit(change('C', a), extended);
  submit(revert(change('D', a)), restored);
  assert.equal(live.get('B')?.round, 1);
  assert.equal(live.get('B')?.patches[0]!.afterStart, 2);
  submit(revert(rule), final);
  assert.deepEqual([...live.keys()], ['C']);
});
