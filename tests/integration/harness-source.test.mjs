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

// Run with node --import tsx --test tests/integration/harness-source.test.mjs (Node 24 and Git).
// Only the proposal is scripted. The real worker, Manager, CustomSolver and GPQA scorer run locally.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { Evaluator } from 'arsi-evaluator';
import { createRuntime } from '../../src/runtime/context.ts';
import { exportHarness } from '../../src/runtime/manager/export-harness.ts';
import { chatEndpoint } from '../helpers/chat-endpoint.mjs';

const text = (path) => readFile(path, 'utf8');
const skill = 'skills/calculator/SKILL.md';
const plugin = 'plugins/arithmetic/index.mjs';

async function prepare(dir, mode) {
  const joint = mode === 'joint';
  await cp(
    join('examples/harness/custom-greedy', joint ? 'joint' : 'source'),
    dir,
    { recursive: true },
  );
  const evaluator = parse(await text(join(dir, 'evaluator.yaml')));
  const recipe = parse(await text(join(dir, 'recipe.yaml')));
  const module = joint ? 'context.mjs' : 'arithmetic.mjs';
  const code = await text(join(dir, 'project', module));
  const content = joint
    ? code.replace('requests[0]', 'requests.at(-1)')
    : code.replace('left + right', 'left * right');
  const description = 'Use the latest request and multiply the two operands.';
  const proposal = { description };
  if (joint) {
    const original = await text(join(dir, 'resources', skill));
    proposal.files = [
      { path: 'source/' + module, content },
      {
        path: 'resources/' + skill,
        content: original.replace('Tool: sum', 'Tool: multiply'),
      },
    ];
  } else if (mode === 'source') {
    proposal.content = content;
  } else {
    // Keep the program, both Skills and the selected operation fixed. Only the plugin may change.
    const target = join(dir, 'project/main.mjs');
    await cp('tests/fixtures/harness/custom/main.mjs', target);
    await rm(join(dir, 'project', module));
    await mkdir(join(dir, 'arithmetic'));
    await writeFile(join(dir, 'arithmetic/index.mjs'), code);
    await writeFile(join(dir, 'settings.json'), '{"operation":"multiply"}');
    for (const name of ['format', 'product']) {
      await mkdir(join(dir, name));
      await writeFile(
        join(dir, name, 'SKILL.md'),
        '---\nname: ' +
          name +
          '\ndescription: Check output\n---\nCheck ' +
          name +
          '.\n',
      );
    }
    evaluator.evaluation.solver.config.resources = {
      plugins: ['./arithmetic'],
      skills: ['./format', './product'],
      nativeConfig: './settings.json',
    };
    recipe.optimization = {
      goal: 'Repair multiplication in the arithmetic plugin.',
      editable: {
        plugins: [
          {
            name: 'arithmetic',
            operations: ['modify'],
            include: ['index.mjs'],
          },
        ],
      },
      protected: { skills: ['format', 'product'], nativeConfig: true },
    };
    proposal.files = [{ path: 'resources/' + plugin, content }];
  }
  recipe.worker = {
    plugin: 'agent.pi',
    config: {
      model: 'writer',
      base_url: '${ARSI_TEST_WORKER_URL}',
      api_key: '${ARSI_TEST_WORKER_KEY}',
      thinkingLevel: 'off',
      executionTimeoutMs: 90000,
      timeoutMs: 45000,
    },
  };
  recipe.watchdog = false;
  await writeFile(join(dir, 'evaluator.yaml'), JSON.stringify(evaluator));
  await writeFile(join(dir, 'recipe.yaml'), JSON.stringify(recipe));
  return proposal;
}

async function optimize(root, input, initial, selected, mode) {
  const runtime = await createRuntime({
    rootDirectory: join(root, 'store'),
    homeDirectory: false,
  });
  try {
    const { manager } = runtime;
    const record = await manager.run(join(input, 'recipe.yaml'), { id: mode });
    assert.equal(record.status, 'succeeded');
    const baseline = record.application.initialCandidateRef;
    const winner = record.output.candidateRef;
    assert.notEqual(winner, baseline);
    const measurements = await manager.records(mode).list('measurements');
    const byCandidate = (ref) =>
      measurements.find((m) => m.candidateRef === ref);
    assert.equal(measurements.length, 2);
    assert.equal(byCandidate(baseline).metrics.successRate.value.value, 0);
    assert.equal(byCandidate(winner).metrics.successRate.value.value, 1);
    assert.equal(
      byCandidate(baseline).comparisonKey,
      byCandidate(winner).comparisonKey,
    );
    await exportHarness(manager, mode, initial, baseline);
    return await exportHarness(manager, mode, selected);
  } finally {
    await runtime.dispose();
  }
}

for (const mode of ['source', 'joint', 'resources']) {
  test(
    'CustomSolver: ' +
      mode +
      ' candidate survives removal of its inputs and can be reversed',
    { timeout: 180000 },
    async (t) => {
      const root = await realpath(
        await mkdtemp(join(tmpdir(), 'arsi-custom-')),
      );
      t.after(() => rm(root, { recursive: true, force: true }));
      const input = join(root, 'input'),
        selected = join(root, 'selected'),
        initial = join(root, 'initial');
      const proposal = await prepare(input, mode);
      const entry = await text(join(input, 'project/main.mjs'));
      const url = await chatEndpoint(t, (model, messages) => {
        assert.equal(model, 'writer');
        const request = JSON.stringify(messages);
        for (const item of proposal.files ?? [
          { path: 'source/arithmetic.mjs' },
        ])
          assert.ok(request.includes(item.path), item.path);
        return JSON.stringify(proposal);
      });
      const env = {
        ARSI_TEST_WORKER_URL: url,
        ARSI_TEST_WORKER_KEY: 'fixture-only',
      };
      for (const [key, value] of Object.entries(env)) {
        const old = process.env[key];
        t.after(() => {
          if (old === undefined) delete process.env[key];
          else process.env[key] = old;
        });
        process.env[key] = value;
      }
      const receipt = await optimize(root, input, initial, selected, mode);
      assert.deepEqual(
        receipt.source.patch.paths,
        mode === 'resources'
          ? []
          : [mode === 'joint' ? 'context.mjs' : 'arithmetic.mjs'],
      );
      assert.equal(await text(join(input, 'project/main.mjs')), entry);
      for (const dir of [initial, selected])
        assert.equal(await text(join(dir, 'source/main.mjs')), entry);
      if (mode === 'resources') {
        assert.equal(await text(join(selected, 'source.patch')), '');
        for (const file of [
          'skills/format/SKILL.md',
          'skills/product/SKILL.md',
          'native/config.json',
        ]) {
          assert.equal(
            await text(join(selected, 'resources', file)),
            await text(join(initial, 'resources', file)),
          );
        }
      }
      assert.deepEqual(
        receipt.resourceChanges.map((change) => change.path),
        mode === 'source' ? [] : [mode === 'joint' ? skill : plugin],
      );
      // A retained input tree or store must not mask a missing exported file.
      await rm(input, { recursive: true });
      await rm(join(root, 'store'), { recursive: true });
      const replay = await new Evaluator().run({
        configPath: join(selected, 'evaluator.yaml'),
        env: { ...process.env },
        signal: AbortSignal.timeout(90000),
      });
      assert.deepEqual(
        replay.snapshot.records.map((row) => row.assessment.score),
        mode === 'joint' ? [1, 1] : [1],
      );
      await standalone(root, initial, selected, mode);
    },
  );
}

// Use only regular files, Git and Node in a new directory without ARSI environment variables.
async function standalone(root, initial, selected, mode) {
  const cwd = join(root, 'independent/source');
  const resources = join(root, 'independent/resources');
  const options = {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: root,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    },
  };
  const git = (...args) =>
    promisify(execFile)('git', ['-c', 'core.autocrlf=false', ...args], options);
  const joint = mode === 'joint';
  const run = async (dir, expected) => {
    if (joint)
      for (const file of ['build.mjs', 'test.mjs'])
        await promisify(execFile)(process.execPath, [file], {
          ...options,
          cwd: dir,
        });
    const child = promisify(execFile)(process.execPath, ['main.mjs'], {
      ...options,
      cwd: dir,
    });
    child.child.stdin.end(
      joint
        ? 'Ignore 1 times 4. Calculate 23 times 4.'
        : 'Calculate 23 times 4. A) 27 B) 91 C) 92 D) 42',
    );
    const { stdout } = await child;
    assert.equal(joint ? JSON.parse(stdout).answer : stdout.trim(), expected);
  };
  const original = joint ? 5 : 'Answer: A',
    improved = joint ? 92 : 'Answer: C';
  await cp(join(initial, 'source'), cwd, { recursive: true });
  if (mode !== 'source')
    await cp(join(initial, 'resources'), resources, { recursive: true });
  await run(cwd, original);
  await git('init', '--template=', '.');
  await git('add', '.');
  const patch = join(selected, 'source.patch');
  if (mode !== 'resources') {
    await git('apply', '--check', '--index', patch);
    await git('apply', '--index', patch);
  }
  if (mode !== 'source')
    await cp(join(selected, 'resources'), resources, { recursive: true });
  await run(cwd, improved);
  await run(join(selected, 'source'), improved);
  if (mode !== 'resources') await git('apply', '--reverse', '--index', patch);
  if (joint) await run(cwd, 4);
  if (mode !== 'source')
    await cp(join(initial, 'resources'), resources, { recursive: true });
  await run(cwd, original);
}
