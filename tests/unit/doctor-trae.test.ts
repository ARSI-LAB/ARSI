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
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '../../src/runtime/context.js';
import { diagnoseBinding } from '../../src/runtime/doctor/index.js';

test('TRAE doctor checks local credentials independently of region and login method', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'trae-doctor-'));
  const runtime = await createRuntime({
    homeDirectory: false,
    rootDirectory: root,
  });
  t.after(async () => {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const executable = join(root, 'trae.cjs');
  const binding = {
    name: 'agent',
    pluginId: 'agent.trae',
    definition: runtime.registry.get('agent.trae'),
    config: { executable, options: ['--strict-config', '-c', 'model="demo"'] },
  };
  const diagnose = () =>
    diagnoseBinding(runtime.registry, {
      binding,
      recipe: {
        application: binding,
        bindings: { agent: binding },
        policyConfig: {},
      },
      registry: runtime.registry,
      runtime: runtime.manager.experimentContext('doctor'),
      directory: root,
      signal: AbortSignal.timeout(15000),
    });
  for (const [auth, expected] of [
    [{ status: 'logged_in', mode: 'enterprise' }, 'passed'],
    [{ status: 'logged_in', mode: 'from_app' }, 'passed'],
    [{ status: 'env_key_configured' }, 'passed'],
    [{ status: 'env_key_missing' }, 'failed'],
    [{ status: 'not_logged_in', required_provider: 'trae' }, 'failed'],
    [{ status: 'not_logged_in', required_provider: 'auth_json' }, 'unchecked'],
    [undefined, 'unchecked'],
    [{}, 'unchecked'],
    [{ status: '' }, 'unchecked'],
    [{ error: 'private-error' }, 'failed'],
    [{ status: 'unknown_status' }, 'unchecked'],
    [{ status: 'unknown_status', error: 'private-error' }, 'failed'],
    [
      {
        status: 'logged_in',
        trae_token_expired: true,
        trae_token_refreshable: false,
      },
      'failed',
    ],
    [{ status: 'logged_out' }, 'failed'],
  ] as const) {
    const report = {
      product: 'TRAE CLI (test region)',
      config: { load_error: null },
      auth,
      account: 'private-account',
    };
    await writeFile(
      executable,
      `const args = process.argv.slice(2);
if (args.join(' ') === 'app-server --help' ||
    args.join(' ') === 'app-server --stdio --strict-config -c model="demo" --help') console.log('--stdio --config');
else if (args.slice(0,3).join(' ') === 'doctor --json --no-network' &&
         args.includes('model="demo"') && !args.includes('--strict-config')) console.log(JSON.stringify(${JSON.stringify(report)}));
else process.exitCode = 1;`,
    );
    const result = await diagnose();
    assert.deepEqual(
      result.checks.map((c) => [c.id, c.status]),
      [
        ['executable', 'passed'],
        ['options', 'passed'],
        ['configuration', 'passed'],
        ['authentication', expected],
        ['model-access', 'unchecked'],
      ],
    );
    assert.doesNotMatch(
      JSON.stringify(result),
      /private-account|private-error|--personal|personal_user_login|--from-app/,
    );
  }
  binding.config.options.push('--strict-confg');
  const { checks } = await diagnose();
  const options = checks.find((c) => c.id === 'options');
  assert.equal(options?.status, 'failed');
  assert.match(options.reason ?? '', /agent\.config\.options/);
  assert.match(options.reason ?? '', /traecli app-server --help/);
  assert.doesNotMatch(
    options.reason ?? '',
    /installation|credentials|profile/i,
  );
});
