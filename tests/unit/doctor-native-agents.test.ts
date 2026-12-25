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

import { diagnoseBinding } from '../../src/runtime/doctor/index.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntime } from '../../src/runtime/context.js';
import type { DoctorContext } from '../../src/contracts/index.js';
import { checkDshAgent } from '../../src/plugins/agent-dsh/doctor.js';
import { checkClaudeCodeAgent } from '../../src/plugins/agent-claudecode/doctor.js';
import { checkCodexAgent } from '../../src/plugins/agent-codex/doctor.js';
import { isNativeAgentCompatible } from '../../src/plugins/shared/doctor/native-agent.js';

// Neither integration needs command-line switches that control tool permissions.
const flags =
  '--json --print --input-format --output-format --verbose --no-session-persistence --mcp-config';

for (const pluginId of ['agent.dsh', 'agent.claudecode']) {
  test(`${pluginId} doctor checks the CLI without claiming model access`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'native-doctor-'));
    const runtime = await createRuntime({
      homeDirectory: false,
      rootDirectory: root,
    });
    t.after(async () => {
      await runtime.dispose();
      await rm(root, { recursive: true, force: true });
    });
    const executable = join(root, 'cli.cjs');
    const calls = join(root, 'calls');
    const binding = {
      name: 'agent',
      pluginId,
      definition: runtime.registry.get(pluginId),
      config: { executable },
    };
    const controller = new AbortController();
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
      signal: controller.signal,
    };
    const args =
      pluginId === 'agent.dsh'
        ? ['--profile', 'headless', '--help']
        : ['--help'];
    await writeFile(
      executable,
      `const assert = require('node:assert/strict');
require('node:fs').appendFileSync(${JSON.stringify(calls)}, 'called');
const args = process.argv.slice(2);
if (args.includes('--version')) console.log('2.1.248 (Claude Code)');
else if (args.includes('--dump-config')) console.log('- id: fixture');
else if (args.includes('auth')) { assert.deepEqual(args, ['auth', 'status', args.includes('--help') ? '--help' : '--json']); console.log(args.includes('--help') ? '--json' : JSON.stringify({loggedIn:true})); }
else { assert.deepEqual(args, ${JSON.stringify(args)}); console.log(${JSON.stringify(flags)}); }`,
    );
    const define =
      pluginId === 'agent.dsh' ? checkDshAgent : checkClaudeCodeAgent;
    assert.ok(Array.isArray(define(context)));
    assert.ok(Array.isArray(checkCodexAgent(context)));
    await assert.rejects(readFile(calls), { code: 'ENOENT' });
    const diagnose = () => diagnoseBinding(runtime.registry, context);
    assert.equal(
      await isNativeAgentCompatible(
        context,
        pluginId === 'agent.dsh' ? 'dsh' : 'claude',
        args,
        ['--json'],
        context.signal,
      ),
      true,
    );
    let report = await diagnose();
    assert.deepEqual(
      report.checks.map((c) => c.status),
      pluginId === 'agent.dsh'
        ? ['passed', 'passed', 'unchecked', 'unchecked']
        : ['passed', 'unchecked', 'passed', 'unchecked'],
    );

    const nativeArgs = pluginId === 'agent.dsh' ? '--dump-config' : '--json';
    for (const output of [
      'invalid-native-secret',
      pluginId === 'agent.dsh' ? '[]' : '{"loggedIn":false}',
    ]) {
      await writeFile(
        executable,
        `const args = process.argv.slice(2); if (args.includes('--version')) { console.log('2.1.248 (Claude Code)'); } else if (args.includes(${JSON.stringify(nativeArgs)})) { console.log(${JSON.stringify(output)}); process.exit(${pluginId === 'agent.dsh' ? 0 : 1}); } console.log(${JSON.stringify(flags)});`,
      );
      report = await diagnose();
      assert.equal(
        report.checks.find(
          (check) =>
            check.id ===
            (pluginId === 'agent.dsh' ? 'profile-config' : 'authentication'),
        )?.status,
        'failed',
      );
      assert.ok(!JSON.stringify(report).includes('invalid-native-secret'));
      assert.deepEqual(
        report.checks.map((check) => check.status),
        pluginId === 'agent.dsh'
          ? ['passed', 'failed', 'unchecked', 'unchecked']
          : ['passed', 'unchecked', 'failed', 'unchecked'],
      );
    }

    if (pluginId === 'agent.claudecode') {
      await writeFile(
        executable,
        `console.log(process.argv.includes('--version') ? '2.1.247 (Claude Code)' : ${JSON.stringify(flags)});`,
      );
      report = await diagnose();
      assert.equal(report.checks[0].status, 'failed');
      assert.match(report.checks[0].reason ?? '', /2\.1\.248/);

      for (const failingArg of ['--help', '--version']) {
        const finished = join(root, 'peer-finished-' + failingArg.slice(2));
        await writeFile(
          executable,
          `if (process.argv.includes(${JSON.stringify(failingArg)})) process.exit(1);
process.on('exit', () => require('node:fs').writeFileSync(${JSON.stringify(finished)}, 'exited'));
setTimeout(() => console.log(process.argv.includes('--version') ? '2.1.248' : ${JSON.stringify(flags)}), 150);`,
        );
        report = await diagnose();
        assert.equal(report.checks[0].status, 'failed');
        assert.equal(await readFile(finished, 'utf8'), 'exited');
      }
    }

    await writeFile(executable, 'console.log("--permission-mode");');
    assert.equal(
      await isNativeAgentCompatible(
        context,
        pluginId === 'agent.dsh' ? 'dsh' : 'claude',
        args,
        ['--json'],
        context.signal,
      ),
      false,
    );
    report = await diagnose();
    assert.deepEqual(
      report.checks.map((check) => check.status),
      ['failed', 'unchecked', 'unchecked', 'unchecked'],
    );
    assert.match(report.checks[0].reason ?? '', /required CLI options/);

    await writeFile(
      executable,
      'console.error("private-native-secret"); process.exit(1);',
    );
    report = await diagnose();
    assert.equal(report.checks[0].status, 'failed');
    assert.ok(!JSON.stringify(report).includes('private-native-secret'));

    await rm(executable);
    report = await diagnose();
    assert.equal(report.checks[0].status, 'failed');

    if (process.platform !== 'win32') {
      const target = join(root, 'native-bin');
      await writeFile(
        target,
        `#!/bin/sh\nif [ "$1" = "--version" ]; then printf '%s\\n' '2.1.248'; else printf '%s\\n' '${flags}'; fi\n`,
      );
      await chmod(target, 0o755);
      const link = join(root, 'native-link');
      await symlink(target, link);
      binding.config.executable = link;
      report = await diagnose();
      assert.equal(
        report.checks.find((check) => check.status === 'failed')?.id,
        pluginId === 'agent.dsh' ? 'profile-config' : 'authentication',
      );
    }
    controller.abort();
    await assert.rejects(diagnose());
  });
}
