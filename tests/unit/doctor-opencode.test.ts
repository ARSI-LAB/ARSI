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

import { checkOpenCodeAgent } from '../../src/plugins/agent-opencode/doctor.js';
import { diagnoseBinding } from '../../src/runtime/doctor/index.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRuntime } from '../../src/runtime/context.js';
import type { DoctorContext } from '../../src/contracts/index.js';

test('OpenCode doctor composes native configuration and rejects V1 without claiming model access', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'opencode-doctor-'));
  const runtime = await createRuntime({
    homeDirectory: false,
    rootDirectory: root,
  });
  t.after(async () => {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const binding = {
    name: 'agent',
    pluginId: 'agent.opencode',
    definition: runtime.registry.get('agent.opencode'),
    config: { executable: resolve('tests/fixtures/opencode-cli.cjs') },
  };
  const context: DoctorContext = {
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
  };
  const diagnose = () => diagnoseBinding(runtime.registry, context);
  const result = await diagnose();
  assert.deepEqual(
    result.checks.map((c) => [c.id, c.status]),
    [
      ['executable', 'passed'],
      ['version', 'passed'],
      ['configuration', 'passed'],
      ['model-access', 'unchecked'],
    ],
  );
  const cli = join(root, 'cli.cjs');
  const calls = join(root, 'calls.jsonl');
  binding.config.executable = cli;
  for (const [version, body, failed] of [
    ['opencode v1.19.5', '[]', 'version'],
    ['opencode v2.2.7', 'native-secret-invalid-json', 'configuration'],
    ['opencode v2.2.7', '[]', 'configuration'],
  ]) {
    await writeFile(
      cli,
      `const args=process.argv.slice(2);require('node:fs').appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n');console.log(args.includes('--help')?'--standalone --format --agent --model --archived':args.includes('--version')?${JSON.stringify(version)}:${JSON.stringify(body)});`,
    );
    await writeFile(calls, '');
    assert.ok(Array.isArray(checkOpenCodeAgent(context)));
    assert.equal(await readFile(calls, 'utf8'), '');
    const report = await diagnose();
    assert.equal(report.checks.find((c) => c.id === failed)?.status, 'failed');
    assert(!JSON.stringify(report).includes('native-secret-invalid-json'));
    assert.deepEqual(
      report.checks.map((check) => check.status),
      failed === 'version'
        ? ['passed', 'failed', 'unchecked', 'unchecked']
        : ['passed', 'passed', 'failed', 'unchecked'],
    );
    if (failed === 'version')
      assert.ok(!(await readFile(calls, 'utf8')).includes('debug'));
  }
});
