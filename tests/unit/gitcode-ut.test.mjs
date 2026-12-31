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
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

function fixture(t, files) {
  const cwd = mkdtempSync(join(tmpdir(), 'arsi-gitcode-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env };
  // Keep the fixture isolated from Git hooks and the parent Node test worker.
  for (const key of Object.keys(env))
    if (key.startsWith('GIT_') || key === 'NODE_TEST_CONTEXT') delete env[key];
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = join(cwd, 'no-global-config');
  const options = { cwd, env, encoding: 'utf8' };
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        ...args,
      ],
      options,
    ).trim();
  function write(changes) {
    for (const [name, content] of Object.entries(changes)) {
      const dest = join(cwd, name);
      if (content === null) rmSync(dest);
      else {
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, content);
      }
    }
    git('add', '-A');
    return git('write-tree');
  }
  git('init', '-q');
  const base = git('commit-tree', write(files), '-m', 'base');
  git('update-ref', 'HEAD', base);
  function execute(script) {
    const path = fileURLToPath(
      new URL('../../scripts/' + script + '.mjs', import.meta.url),
    );
    return spawnSync(process.execPath, [path], { ...options, timeout: 30000 });
  }
  return {
    cwd,
    execute,
    merge(changes) {
      const tree = write(changes);
      const head = git('commit-tree', tree, '-p', base, '-m', 'source');
      const merge = git(
        'commit-tree',
        tree,
        '-p',
        base,
        '-p',
        head,
        '-m',
        'merge',
      );
      git('update-ref', 'HEAD', merge);
    },
    plan() {
      const result = execute('select-related');
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    },
  };
}

test('GitCode UT follows old and new imports and includes edited tests', (t) => {
  const f = fixture(t, {
    'src/old.ts': 'export const item=1;',
    'src/index.ts': "export {item} from './old.js';",
    'tests/unit/old.test.ts': "import {item} from '../../src/index.js';",
    'tests/unit/new.test.ts': "await import('../../src/new.js');",
    'tests/unit/edited.test.mjs': '',
    'tests/unit/unrelated.test.ts': '',
  });
  const plain = f.execute('select-related');
  assert.notEqual(plain.status, 0);
  assert.match(plain.stderr, /merge commit/);
  f.merge({
    'src/old.ts': null,
    'src/new.ts': 'export const item=2;',
    'tests/unit/edited.test.mjs': 'export {}',
  });
  const plan = f.plan();
  assert.equal(plan.mode, 'incremental');
  assert.deepEqual(plan.files, [
    'tests/unit/edited.test.mjs',
    'tests/unit/new.test.ts',
    'tests/unit/old.test.ts',
  ]);
});

test('GitCode UT covers prompt changes and widens mixed, shared or deleted inputs', (t) => {
  const prompt = 'src/plugins/memory-agent/lead_system.md';
  const f = fixture(t, {
    [prompt]: 'initial',
    'tests/unit/memory-runtime.test.ts': '',
    'tests/unit/other.test.ts': '',
    'tests/unit/remove.test.ts': '',
  });
  f.merge({ [prompt]: 'updated' });
  assert.deepEqual(f.plan().files, ['tests/unit/memory-runtime.test.ts']);
  f.merge({ 'src/unknown.ts': 'export {}' });
  assert.equal(f.plan().mode, 'full');
  f.merge({ 'src/unknown.ts': null, 'pnpm-lock.yaml': 'lockfileVersion: 9.0' });
  assert.equal(f.plan().mode, 'full');
  f.merge({ 'pnpm-lock.yaml': null, 'tests/unit/remove.test.ts': null });
  assert.deepEqual(f.plan().files, [
    'tests/unit/memory-runtime.test.ts',
    'tests/unit/other.test.ts',
  ]);
});

test('GitCode UT runs each group once and fails on an unmatched new case', (t) => {
  const file = 'tests/unit/operator-search-policy.test.ts';
  const f = fixture(t, {
    [file]: '',
    'tests/unit/unrelated.test.mjs': "throw new Error('unrelated');",
  });
  const names = [
    'configured baseline',
    'operator delivery check',
    'Ascend search',
    'operator search',
    'new scenario',
  ];
  f.merge({
    [file]: `
    import test from 'node:test';
    import {appendFileSync} from 'node:fs';
    for(const name of ${JSON.stringify(names)}) test(name,()=>{
      appendFileSync('seen', name+'\\n');
      if(name==='new scenario')throw new Error('unmatched failure');
    });
  `,
  });
  const result = f.execute('run-related');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /unmatched failure/);
  assert.deepEqual(
    readFileSync(join(f.cwd, 'seen'), 'utf8').trim().split('\n').sort(),
    names.sort(),
  );
});

test('GitCode tests the merge in the common image with a lockfile-aware cache', () => {
  const file = new URL(
    '../../.atomgit/workflows/PR-pipeline_AscendAgent-RSI.yml',
    import.meta.url,
  );
  const job = parse(readFileSync(file, 'utf8')).stages.stage_1.jobs[
    'unit-tests'
  ];
  const checkout = job.steps.find((step) => step.uses === 'checkout');
  assert.equal(checkout.with.ref, 'refs/merge-requests/${{ env.PR_ID }}/merge');
  assert.ok(
    checkout.with['fetch-depth'] >= 2 || checkout.with['fetch-depth'] === 0,
  );
  assert.equal(job['timeout-minutes'], 15);
  assert.equal(
    job.container.image,
    'swr.cn-north-4.myhuaweicloud.com/atlas-ci/common:latest',
  );
  const cache = job.steps.find((step) => step.uses === 'cache');
  assert.equal(cache.with.path, '.scratch/ut-cache');
  assert.match(cache.with.key, /pnpm-lock\.yaml/);
  assert.match(cache.with.key, /pnpm-workspace\.yaml/);
  assert.ok(job.steps.indexOf(checkout) < job.steps.indexOf(cache));
  assert.ok(cache.with.key.startsWith(cache.with['restore-keys'].trim()));
  assert.deepEqual(job.permissions, { repository: 'read' });
  assert.ok(job.steps.some((step) => step.run === 'sh .atomgit/ut/run.sh'));
  assert.ok(!job.if && !job['continue-on-error']);
});
