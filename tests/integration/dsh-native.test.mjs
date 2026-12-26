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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chatEndpoint } from '../helpers/chat-endpoint.mjs';
import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { Evaluator, inspectHarnessResources } from 'arsi-evaluator';
import { Manager } from '../../src/runtime/manager/index.ts';
import { Registry } from '../../src/runtime/registry/index.ts';
import { registerBuiltins } from '../../src/runtime/builtins.ts';
import { exportHarness } from '../../src/runtime/manager/export-harness.ts';
import { applyHarness } from '../../src/runtime/manager/apply-harness.ts';
import {
  applyNativeHome,
  captureNativeHome,
  inspectNativeHome,
  rollbackNativeHome,
} from '../../src/plugins/application-harness/native/index.ts';

const executable = process.env.ARSI_TEST_DSH_CLI;
const plugin = 'plugins/terminal-base';
const prompt = plugin + '/prompts/baseline.md';
const original =
  'Dispatch memo A1. Conflicting inspection flags require reinspection.';
const revised =
  'Dispatch memo B2. Conflicting inspection flags require quarantine.';

// The real Harness must inject the plugin into a system message. The loopback
// service answers a controlled question from that policy and issues unique
// receipts for independent CLI calls. No external model is involved.
async function provider(t) {
  const calls = [];
  const url = await chatEndpoint(t, (model, messages) => {
    const text = JSON.stringify(messages);
    const system = JSON.stringify(messages.filter((m) => m.role === 'system'));
    const policy = system.includes(revised)
      ? 'B2'
      : system.includes(original)
        ? 'A1'
        : 'absent';
    let content;
    if (model === 'writer') {
      assert.ok(text.includes(prompt));
      content = JSON.stringify({
        description: 'Update the dispatch rule.',
        files: [{ path: prompt, content: revised + '\n' }],
      });
    } else if (model === 'external') content = randomUUID();
    // The session-title request can repeat the question without the policy.
    else if (policy === 'absent') content = 'Dispatch';
    else {
      const choice = policy === 'B2' ? 'quarantine' : 'reinspection';
      const letter = text.match(new RegExp('([A-D])\\) ' + choice))?.[1];
      assert.ok(letter);
      content = 'Answer: ' + letter;
    }
    calls.push({ model, policy, content });
    return content;
  });
  return { calls, url };
}

async function experiment(input) {
  await cp('examples/harness/dsh-wikiskill/baseline', join(input, 'baseline'), {
    recursive: true,
  });
  await writeFile(join(input, 'baseline', prompt), original + '\n');
  await writeFile(
    join(input, 'questions.csv'),
    [
      'Question,Correct Answer,Incorrect Answer 1,Incorrect Answer 2,Incorrect Answer 3',
      'A stock inspector found conflicting flags. Apply the dispatch policy. Which measure is required?,quarantine,reinspection,release,storage',
    ].join('\n') + '\n',
  );
  const service = {
    api_key: '${ARSI_TEST_DSH_KEY}',
    base_url: '${ARSI_TEST_DSH_ENDPOINT}',
  };
  await writeFile(
    join(input, 'evaluator.yaml'),
    JSON.stringify({
      benchmark: { name: 'gpqa', config: { localPath: './questions.csv' } },
      environment: 'local',
      evaluation: {
        solver: {
          name: 'dsh',
          config: {
            resources: { path: './baseline' },
            runtime: { version: '0.2.2-rc.1' },
          },
        },
      },
      run: { timeoutSeconds: 120, unitIds: ['test:0'] },
      services: {
        default: { ...service, api: 'openai-completions', model: 'reader' },
      },
    }),
  );
  await writeFile(
    join(input, 'rsi.yaml'),
    JSON.stringify({
      algorithm: 'greedy',
      evaluation: './evaluator.yaml',
      iterations: 1,
      watchdog: false,
      optimization: {
        editable: {
          plugins: [
            {
              name: 'terminal-base',
              include: ['prompts/baseline.md'],
              operations: ['modify'],
            },
          ],
        },
        goal: 'Update Dispatch memo A1 to B2. Require quarantine for conflicting flags.',
      },
      worker: {
        plugin: 'agent.pi',
        config: {
          ...service,
          model: 'writer',
          executionTimeoutMs: 90000,
          timeoutMs: 50000,
          thinkingLevel: 'off',
        },
      },
    }),
  );
}

test(
  'DSH loads a selected plugin, switches it in its own profile and restores the installed behavior',
  {
    skip:
      !executable &&
      'Set ARSI_TEST_DSH_CLI to the installed DSH 0.2.2-rc.1 executable',
    timeout: 600000,
  },
  async (t) => {
    assert.ok(isAbsolute(executable));
    const root = await mkdtemp(join(tmpdir(), 'arsi-dsh-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const input = join(root, 'input'),
      home = join(root, 'external'),
      profile = join(home, '.dsh/profiles/audit');
    await mkdir(home);
    const { calls, url } = await provider(t);
    const dsh = async (cwd, ...args) => {
      const { stdout } = await promisify(execFile)(executable, args, {
        cwd,
        timeout: 90000,
        maxBuffer: 4_000_000,
        env: {
          HOME: home,
          PATH: dirname(executable) + ':' + process.env.PATH,
          LANG: 'C.UTF-8',
          DSH_HOME: join(home, '.dsh'),
          DSH_TELEMETRY_DISABLED: '1',
          npm_config_offline: 'true',
          HTTP_PROXY: 'http://127.0.0.1:1',
          HTTPS_PROXY: 'http://127.0.0.1:1',
          NO_PROXY: '127.0.0.1,localhost',
          PROBE_KEY: 'fixture-only',
        },
      });
      return stdout;
    };
    assert.match(await dsh(home, '--version'), /0\.2\.2-rc\.1\b/);
    await experiment(input);
    await dsh(
      home,
      '--profile',
      'audit',
      '--from-default-profile',
      'headless',
      '--dump-config',
    );
    await cp(join(input, 'baseline', plugin), join(profile, plugin), {
      recursive: true,
    });
    await dsh(
      home,
      'plugin',
      '--profile',
      'audit',
      'add',
      join(profile, plugin),
    );
    const verify = async (expected) => {
      const cwd = await mkdtemp(join(home, 'invocation-'));
      const patch = join(cwd, 'probe.yml');
      await writeFile(
        patch,
        JSON.stringify([
          {
            id: 'agent-default-model',
            config: { provider: 'probe', model: 'external' },
          },
          {
            id: 'llm-pi-ai',
            config: {
              providers: {
                probe: {
                  baseURL: url,
                  api: 'openai-completions',
                  apiKeyEnv: 'PROBE_KEY',
                  models: [{ id: 'external' }],
                },
              },
            },
          },
          { id: 'approval', config: { policy: 'never' } },
          { id: 'session-title-llm', disabled: true },
        ]),
      );
      const before = calls.length;
      const output = await dsh(
        cwd,
        '--profile',
        'audit',
        '--patch',
        patch,
        'Apply the current dispatch memo to conflicting inspection flags. Do not use tools.',
      );
      assert.equal(calls.length, before + 1);
      assert.equal(calls.at(-1).policy, expected);
      assert.ok(output.includes(calls.at(-1).content));
    };
    const target = { solver: 'dsh', home: profile, scope: 'user', executable };
    const changeSwitch = async (operation) => {
      const baseline = join(root, operation + '-before'),
        candidate = join(root, operation + '-after');
      await captureNativeHome(target, [plugin], baseline);
      await cp(baseline, candidate, { recursive: true });
      await writeFile(
        join(candidate, 'activation.json'),
        JSON.stringify({ [plugin]: operation === 'enable' }),
      );
      const result = await applyNativeHome({
        target,
        baseline,
        candidate,
        only: [plugin],
        operations: { [plugin]: [operation] },
        confirm: true,
      });
      assert.ok(result.receipt);
      return result.receipt;
    };
    const registration = join(profile, 'package.json');
    const before = await readFile(registration);
    const installed = await readFile(join(profile, prompt));
    assert.ok(
      (await inspectNativeHome(target)).nativeSwitches.includes(plugin),
    );
    await verify('A1');
    const off = await changeSwitch('disable');
    await verify('absent');
    const on = await changeSwitch('enable');
    await verify('A1');
    await rollbackNativeHome(target, on, true);
    await verify('absent');
    await rollbackNativeHome(target, off, true);
    await verify('A1');
    assert.deepEqual(await readFile(registration), before);

    const registry = new Registry();
    await registerBuiltins(registry);
    const manager = new Manager({ rootDirectory: root, registry });
    t.after(async () => {
      await manager.dispose();
      await registry.dispose();
    });
    const id = 'plugin';
    process.env.ARSI_TEST_DSH_ENDPOINT = url;
    process.env.ARSI_TEST_DSH_KEY = 'fixture-only';
    const record = await manager.run(join(input, 'rsi.yaml'), { id });
    assert.equal(record.status, 'succeeded');
    assert.ok(record.output.lastCandidateRef);
    assert.equal(record.output.candidateRef, record.output.lastCandidateRef);
    const candidate = join(root, 'export');
    const result = await exportHarness(manager, id, candidate);
    assert.equal(
      result.resourceDigest,
      (await inspectHarnessResources(join(candidate, 'resources'), 'dsh'))
        .digest,
    );
    assert.deepEqual(result.resourceChanges, [
      { path: prompt, operation: 'modify', origin: 'user-provided' },
    ]);
    assert.deepEqual(await readdir(join(candidate, 'resources')), ['plugins']);
    await rename(input, join(root, 'removed-input'));
    const replay = await new Evaluator().run({
      configPath: join(candidate, 'evaluator.yaml'),
      env: { ...process.env },
      signal: AbortSignal.timeout(120000),
    });
    assert.equal(replay.snapshot.records[0].assessment.score, 1);
    assert.deepEqual(
      calls
        .filter((c) => c.model === 'reader' && c.content.startsWith('Answer:'))
        .map((c) => c.policy),
      ['A1', 'B2', 'B2'],
    );
    const plan = await applyHarness(manager, id, target, {
      only: [plugin],
      confirm: true,
    });
    assert.ok(plan.receipt);
    await verify('B2');
    await rollbackNativeHome(target, plan.receipt, true);
    await verify('A1');
    assert.deepEqual(await readFile(join(profile, prompt)), installed);
  },
);
