import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(
  new URL(
    '../../examples/artifacts/kernel/mmoe-950dt/cannbot-catalog/catalog.mjs',
    import.meta.url,
  ),
);

test('the CANNBot catalog finds skills by path and opens only requested files', async (t) => {
  const parent = await mkdtemp(join(tmpdir(), 'mmoe-cannbot-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'skills');
  const original = 'model/model-analysis/SKILL.md';
  const community = 'community/model-analysis/SKILL.md';
  const profiling = 'ops/profiling/SKILL.md';
  for (const path of [original, community, profiling]) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, path + '\n');
  }
  await writeFile(
    join(root, 'rsi-skill-index.json'),
    JSON.stringify([
      { path: original, name: 'model-analysis', description: 'Model analysis' },
      {
        path: community,
        name: 'model-analysis',
        description: 'Community model analysis',
      },
      {
        path: profiling,
        name: 'profiling',
        description: 'Interpret NPU performance measurements',
      },
    ]),
  );
  await writeFile(join(parent, 'outside.txt'), 'outside');
  await symlink('../outside.txt', join(root, 'escape.txt'));
  await symlink(profiling, join(root, 'inside.md'));

  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: parent,
      env: { ...process.env, RSI_CANNBOT_SKILLS_ROOT: root },
      encoding: 'utf8',
    });
  const result = run('search', 'model-analysis');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    JSON.parse(result.stdout)
      .map(({ path }) => path)
      .sort(),
    [community, original],
  );
  assert.equal(run('read', community).stdout, community + '\n');
  assert.equal(run('read', 'inside.md').stdout, profiling + '\n');
  assert.equal(run('locate', profiling).stdout.trim(), join(root, profiling));
  for (const path of ['../outside.txt', 'escape.txt']) {
    const result = run('read', path);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /outside the catalog/);
  }
});
