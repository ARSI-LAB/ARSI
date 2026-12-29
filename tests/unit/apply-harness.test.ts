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
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../../src/entries/cli/commands.js';
import type { Manager } from '../../src/runtime/manager/index.js';
import { selectedCandidate } from '../../src/runtime/manager/export-harness.js';
import { applyHarness } from '../../src/runtime/manager/apply-harness.js';
import {
  rollbackCodexHome,
  rollbackNativeHome,
} from '../../src/plugins/application-harness/native/index.js';

test(
  'a tie previews the baseline, a named candidate can be applied partially and rolled back',
  { skip: process.platform === 'win32' },
  async (t) => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'delivery-')));
    t.after(() => rm(home, { recursive: true, force: true }));
    const executable = join(home, 'fixture');
    await writeFile(executable, '#!/bin/sh\necho codex-cli 0.177.3\n');
    await chmod(executable, 0o700);
    const target = { home, executable };
    const install = async (root: string, tag: string) => {
      await mkdir(join(root, 'native'), { recursive: true });
      await mkdir(join(root, 'skills/review'), { recursive: true });
      await writeFile(
        join(root, 'native/config.toml'),
        '[agents]\nmax_threads = ' + (tag === 'old' ? 2 : 3) + '\n',
      );
      await writeFile(
        join(root, 'skills/review/SKILL.md'),
        '---\nname: review\ndescription: review\n---\n' + tag + '\n',
      );
    };
    await install(home, 'old');
    const file = join(home, 'config.toml');
    await writeFile(file, '[agents]\nmax_threads = 2\n');
    const solver = {
      name: 'codex',
      config: { runtime: { version: '0.177.3' } },
    };
    const recipe = {
      application: { plugin: 'application.harness', config: {} },
      bindings: {
        evaluator: {
          plugin: 'evaluator.agentbench',
          config: { evaluation: { solver } },
        },
      },
    };
    const manager = {
      get: async () => ({
        application: { initialCandidateRef: 'old' },
        output: { candidateRef: 'old' },
      }),
      facts: { read: async () => ({ recipe }) },
      records: () => ({
        read: async (_kind: string, ref: string) => ({
          experimentId: ref === 'foreign' ? 'other' : 'test',
          ref,
          artifactRef: ref,
        }),
      }),
      artifactsFor: () => ({
        materialize: async (ref: string, dir: string) => install(dir, ref),
      }),
    } as unknown as Manager;
    const apply = (opts: Parameters<typeof applyHarness>[3]) =>
      applyHarness(manager, 'test', target, opts);
    assert.deepEqual((await apply({})).changes, []);
    await assert.rejects(apply({ candidate: 'foreign' }), /identity/);
    const requested = {
      candidate: 'new',
      only: ['settings/agents.max_threads'],
    };
    const plan = await apply(requested);
    assert.equal(plan.changes.length, 1);
    assert.equal(plan.receipt, undefined);
    assert.match(await readFile(file, 'utf8'), /= 2/);
    const receipt = (await apply({ ...requested, confirm: true })).receipt!;
    assert.match(await readFile(file, 'utf8'), /= 3/);
    assert.match(
      await readFile(join(home, 'skills/review/SKILL.md'), 'utf8'),
      /old/,
    );
    assert.deepEqual(
      (await apply({ ...requested, confirm: true })).changes,
      [],
    );
    assert.deepEqual(
      (await rollbackCodexHome(target, receipt, true)).conflicts,
      [],
    );
    assert.match(await readFile(file, 'utf8'), /= 2/);
  },
);

test('each delivery command dispatches through its actual Commander action', async () => {
  for (const args of [
    ['export-harness', 'run', 'output', '--portable'],
    ['apply-harness', 'trial'],
    ['apply-harness', 'trial', '--home', 'test', '--only', 'skills/verify'],
    ['rollback-harness', 'receipt', '--home', 'test'],
  ]) {
    let dispatched = '';
    const result = await runCommand(args, {
      signal: new AbortController().signal,
      openRuntime: async () => {
        throw new Error('Unexpected runtime creation');
      },
      releaseRuntime: async () => {},
      dispatch: async (name) => {
        dispatched = name;
        return { exitCode: 0 };
      },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(dispatched, args[0]);
  }
});

test('delivery binds a captured project to the Solver and refuses editable source', async (t) => {
  const home = await realpath(
    await mkdtemp(join(tmpdir(), 'directory-delivery-')),
  );
  t.after(() => rm(home, { recursive: true, force: true }));
  const target = { home, solver: 'custom' };
  const config = { root: 'project', resources: 'baseline' };
  const schema = {
    schemaVersion: 'rsi.target/v1',
    id: 'delivery',
    entries: [
      {
        kind: 'directory',
        path: 'resources',
        description: 'Resource edit',
        changes: ['modify'],
      },
    ],
  };
  const solver = { name: 'custom', config: { runtime: { path: './local' } } };
  const recipe = {
    application: { plugin: 'application.harness', config },
    bindings: {
      evaluator: {
        plugin: 'evaluator.agentbench',
        config: { evaluation: { solver } },
      },
    },
  };
  async function install(dir: string, tag: string) {
    await mkdir(join(dir, 'skills/check'), { recursive: true });
    await writeFile(
      join(dir, 'skills/check/SKILL.md'),
      '---\nname: check\ndescription: transaction\n---\n' + tag + '\n',
    );
  }
  await install(home, 'old');
  const manager = {
    get: async () => ({
      application: { initialCandidateRef: 'old', target: schema },
      output: { bestCandidateRef: 'winner' },
    }),
    facts: { read: async () => ({ recipe }) },
    records: () => ({
      read: async (_table: string, ref: string) => ({
        experimentId: 'trial',
        ref,
        artifactRef: ref,
      }),
    }),
    artifactsFor: () => ({
      readJson: async () => ({
        kind: 'file-tree',
        files: [{ path: 'source/run', mode: 420, base64: 'YQ==' }],
      }),
      materialize: async (ref: string, dir: string) =>
        install(join(dir, 'resources'), ref),
    }),
  } as unknown as Manager;
  await assert.rejects(
    applyHarness(manager, 'trial', { home, solver: 'codex' }, {}),
    /target does not match/,
  );
  const plan = await applyHarness(manager, 'trial', target, {});
  assert.equal(plan.receipt, undefined);
  assert.equal(plan.changes[0]?.id, 'skills/check');
  const result = await applyHarness(manager, 'trial', target, {
    confirm: true,
  });
  const file = join(home, 'skills/check/SKILL.md');
  assert.match(await readFile(file, 'utf8'), /winner/);
  await rollbackNativeHome(target, result.receipt!, true);
  assert.match(await readFile(file, 'utf8'), /old/);
  schema.entries.push({ ...schema.entries[0]!, path: 'source' });

  await assert.rejects(
    applyHarness(manager, 'trial', target, {}),
    /resource experiment/,
  );
});

test('rollback uses only the Application without opening a runtime', async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'standalone-home-')),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  await mkdir(join(home, 'skills/check'), { recursive: true });
  await writeFile(
    join(home, 'skills/check/SKILL.md'),
    '---\nname: check\ndescription: inspect\n---\nCheck it.',
  );
  const context = {
    signal: new AbortController().signal,
    openRuntime: async () => {
      throw new Error('No experiment runtime');
    },
    releaseRuntime: async () => {},
  };
  const args = ['--solver', 'qwencode', '--home', home];
  const help = await runCommand(['--help'], context);
  assert.doesNotMatch(
    help.stdout ?? '',
    /inspect-harness|capture-harness|export-artifact/,
  );
  await assert.rejects(
    runCommand(['rollback-harness', '0'.repeat(36), ...args], context),
    /Missing native receipt/,
  );
});

test('verified nested delivery controls default export and installation while explicit selection remains possible', () => {
  const record = {
    recipe: {
      delivery: {
        candidateRef: '/confirmed/ref',
        measurementRef: '/confirmed/score',
      },
    },
    finalMeasurement: 'verified',
    output: {
      candidateRef: 'trial',
      bestCandidateRef: 'trial',
      confirmed: { ref: 'baseline', score: 'reserved' },
    },
  };
  assert.equal(selectedCandidate(record), 'baseline');
  assert.equal(selectedCandidate(record, 'trial'), 'trial');
});
