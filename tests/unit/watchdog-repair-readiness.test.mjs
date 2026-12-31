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
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { doctorRecipe } from '../../src/runtime/doctor/index.js';
import { mockAgentEnvironment } from '../fixtures/agent-execution.js';
import { watchdogFixture } from '../helpers/watchdog-fixture.mjs';

test('Preflight reads a Recipe-relative prompt and checks the effective Policy Agent', async (t) => {
  const { root, runtime, path, recipe } = await watchdogFixture(t, {
    watchdog: {
      mode: 'basic',
      agentRef: 'agent',
      promptFile: 'instructions.md',
    },
  });
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: join(root, 'codex-home') });
  const directory = join(root, 'default-agent');
  await mkdir(directory);
  const source = await readFile(
    join(runtime.registry.policy(recipe.policy.id), 'policy.ts'),
    'utf8',
  );
  await writeFile(join(directory, 'policy.ts'), source);
  await writeFile(
    join(directory, 'bindings.ts'),
    `export default () => ({
    agent:{plugin:'agent.codex',config:{executable:${JSON.stringify(process.execPath)}}},
  });`,
  );
  recipe.policy = { path: './default-agent' };
  delete recipe.bindings.agent;
  const validate = async () => {
    await writeFile(path, JSON.stringify(recipe));
    return (await doctorRecipe(runtime, path)).checks;
  };
  const [missing] = await validate();
  assert.equal(missing.status, 'failed');
  assert.match(missing.reason, /watchdog\.promptFile.*instructions\.md/);
  await writeFile(
    join(root, recipe.watchdog.promptFile),
    'Recovery instructions',
  );
  const checks = await validate();
  assert.deepEqual(
    checks.filter((check) => check.status === 'failed'),
    [],
  );
  const executable = checks.find((check) => check.id === 'agent.executable');
  assert.equal(executable.pluginId, 'agent.codex');
  assert.equal(executable.status, 'passed');
  recipe.watchdog.timeoutMs = 0;
  const [invalidTimeout] = await validate();
  assert.equal(invalidTimeout.status, 'failed');
  assert.match(invalidTimeout.reason, /watchdog.*timeoutMs/);
  delete recipe.watchdog.timeoutMs;
  recipe.watchdog.agentRef = 'step';
  const [invalid] = await validate();
  assert.equal(invalid.status, 'failed');
  assert.match(invalid.reason, /watchdog\.agentRef.*contract\.agent/);
});

for (const [id, reason, stages] of [
  ['schema', /required property 'application'/, ['initial']],
  [
    'strategy',
    /registered policy\.watchdog-live selects Policy policy\.watchdog-test/,
    ['initial', 'repaired'],
  ],
]) {
  test(`A rejected ${id} repair preserves the last validated settings for same-source resume`, async (t) => {
    const { root, manager, run, path, recipe } = await watchdogFixture(t, {
      id,
      watchdog: { mode: 'repair' },
      extensions: ['watchdog-repair'],
      step: { plugin: 'test.repair-step', config: { stage: 'initial' } },
      agent: { plugin: 'test.repair-agent' },
    });
    await assert.rejects(run(), reason);
    const history = await manager.facts.read('watchdog', id);
    assert.equal(history.incidents.length, stages.length);
    const rejected = history.incidents.at(-1);
    if (id === 'strategy')
      assert.equal(typeof history.incidents[0].settings, 'string');
    assert.equal(rejected.outcome, 'blocked');
    assert.match(rejected.error, reason);
    assert.equal(rejected.settings, undefined);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), recipe);
    const attempts = join(root, 'attempts');
    const executedStages = async () =>
      (await readFile(attempts, 'utf8')).trim().split('\n');
    assert.deepEqual(await executedStages(), stages);
    if (id === 'strategy') {
      // An old worker published its candidate before checking retry compatibility.
      assert.equal(typeof rejected.candidateSettings, 'string');
      rejected.settings = rejected.candidateSettings;
      delete rejected.candidateSettings;
      await manager.facts.write('watchdog', id, history);
    }
    await writeFile(join(root, 'ready'), '');
    assert.equal((await run({ resume: true })).status, 'succeeded');
    assert.deepEqual(await executedStages(), [...stages, stages.at(-1)]);
  });
}
