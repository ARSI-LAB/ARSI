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
import { randomUUID } from 'node:crypto';
import { appendFile, cp, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  applyCodexHome,
  captureCodexHome,
  discover,
  inspectCodexHome,
  rollbackCodexHome,
} from '../../src/plugins/application-harness/native/index.ts';
import {
  change,
  codex,
  codexOptions,
  replace,
  write,
} from '../helpers/codex.mjs';

const skill = (name, rule) =>
  `---\nname: ${name}\ndescription: Check a stock inspection.\n---\n\n${rule}\n`;

test(
  'Codex injects the installed Skill body before write-back, after it and after rollback',
  codexOptions,
  async (t) => {
    const { root, home, target, run } = await codex(t);
    const before = 'Reinspect ' + randomUUID();
    const after = 'Quarantine ' + randomUUID();
    const name = 'dispatch-audit';
    const file = 'skills/' + name + '/SKILL.md';
    await write(join(home, file), skill(name, before));
    const verify = async (rule) => {
      const receipt = 'receipt-' + randomUUID();
      const { inputs, items } = await run(
        'Use $dispatch-audit for conflicting inspection flags. Return the assigned receipt.',
        (input) => (input.includes(rule) ? receipt : 'Missing rule'),
      );
      assert.equal(inputs.length, 1);
      assert.deepEqual(
        [before, after].filter((r) => inputs[0].includes(r)),
        [rule],
      );
      assert.ok(
        items.some(
          (item) => item.type === 'agent_message' && item.text === receipt,
        ),
      );
    };
    await verify(before);
    const baseline = join(root, 'baseline');
    const candidate = join(root, 'candidate');
    const { version } = await captureCodexHome(
      target,
      { skills: [name] },
      baseline,
    );
    await cp(baseline, candidate, { recursive: true });
    await write(join(candidate, file), skill(name, after));
    const { receipt } = await applyCodexHome({
      target,
      baseline,
      candidate,
      expectedVersion: version,
      only: ['skills/' + name],
      confirm: true,
    });
    assert.ok(receipt);
    await verify(after);
    await rollbackCodexHome(target, receipt, true);
    await verify(before);
    assert.equal(await readFile(join(home, file), 'utf8'), skill(name, before));
  },
);

async function plugin(dir, name) {
  const token = randomUUID();
  await write(
    join(dir, '.codex-plugin/plugin.json'),
    JSON.stringify({ name, version: '1.0.0', description: name }),
  );
  await write(join(dir, 'skills', name, 'SKILL.md'), skill(name, token));
  return token;
}

test(
  'Codex applies a marketplace plugin switch and inspector instructions, then restores both',
  codexOptions,
  async (t) => {
    const { root, home, target, cli, run, config } = await codex(t);
    const market = join(root, 'market');
    const names = ['control', 'extra'];
    const [control, extra] = await Promise.all(
      names.map((name) => plugin(join(market, name), name)),
    );
    await write(
      join(market, '.agents/plugins/marketplace.json'),
      JSON.stringify({
        name: 'offline',
        plugins: names.map((name) => ({
          name,
          source: { source: 'local', path: './' + name },
          category: 'Productivity',
          policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        })),
      }),
    );
    await cli('plugin', 'marketplace', 'add', market);
    for (const name of names) await cli('plugin', 'add', name + '@offline');
    const before = randomUUID(),
      after = randomUUID();
    await write(
      join(home, 'agents/inspector.toml'),
      `name = "inspector"\ndescription = "Check input"\ndeveloper_instructions = "${before}"\n`,
    );
    await appendFile(config, '\n[agents]\nmax_threads = 2\n');
    const original = await readFile(config, 'utf8');
    async function verify(changed) {
      const child = Promise.withResolvers();
      const { inputs, items } = await run(
        'Use $control:control and $extra:extra and delegate to inspector.',
        async (input, index) => {
          if (index === 1)
            return {
              name: 'spawn_agent',
              namespace: 'multi_agent_v1',
              args: {
                agent_type: 'inspector',
                message: 'Independently inspect the task.',
              },
            };
          // The parent can ask for its final reply before the first child request.
          if (input.includes(before) || input.includes(after)) child.resolve();
          else
            await Promise.race([
              child.promise,
              delay(10000, undefined, { ref: false }),
            ]);
          return 'Done';
        },
      );
      assert.ok(
        inputs[0].includes(control),
        'Unrelated plugin Skill was not injected',
      );
      assert.equal(
        inputs[0].includes(extra),
        !changed,
        'Marketplace Skill body',
      );
      const spawn = items.find((i) => i.tool === 'spawn_agent');
      assert.ok(
        spawn?.status === 'completed' && spawn.receiver_thread_ids?.length,
        'Codex failed to start inspector',
      );
      assert.deepEqual(
        [before, after].filter((token) =>
          inputs.slice(1).some((input) => input.includes(token)),
        ),
        [changed ? after : before],
        'Inspector instructions',
      );
    }
    const { directory: baseline, metadata } = await discover(
      'codex',
      async () => root,
      undefined,
      target,
    );
    for (const id of [
      'plugins/extra@offline',
      'plugins/control@offline',
      'subagents/inspector',
      'settings/agents.max_threads',
    ])
      assert.ok(metadata.resources.includes(id), id);
    const candidate = join(root, 'candidate');
    await cp(baseline, candidate, { recursive: true });
    const settings = join(candidate, 'native/config.toml');
    await replace(
      settings,
      /(extra@offline[^\n]*\n)enabled = true/u,
      '$1enabled = false',
    );
    await replace(settings, 'max_threads = 2', 'max_threads = 3');
    await replace(
      join(candidate, 'subagents/inspector/agent.toml'),
      before,
      after,
    );
    await verify(false);
    const { receipt } = await applyCodexHome({
      target,
      baseline,
      candidate,
      expectedVersion: metadata.version,
      confirm: true,
    });
    assert.match(await readFile(config, 'utf8'), /max_threads = 3/u);
    await verify(true);
    await rollbackCodexHome(target, receipt, true);
    await verify(false);
    assert.equal(await readFile(config, 'utf8'), original);
  },
);

test(
  'Codex loads an authored plugin Skill across creation, disable, enable, deletion and rollback',
  codexOptions,
  async (t) => {
    const { root, target, run, config } = await codex(t);
    const original = await readFile(config, 'utf8');
    const empty = join(root, 'empty'),
      created = join(root, 'created'),
      enabled = join(root, 'enabled'),
      disabled = join(root, 'disabled');
    await mkdir(empty);
    const id = 'plugins/fresh';
    const token = await plugin(join(created, id), 'fresh');
    const verify = async (active, phase) => {
      // Only the Skill body contains this random token. A catalog entry alone cannot pass.
      const { inputs } = await run(
        'Use $fresh:fresh for conflicting inspection flags.',
      );
      assert.equal(inputs[0].includes(token), active, phase);
    };
    const { version } = await inspectCodexHome(target);
    const apply = (from, to, op) => change(target, version, id, from, to, op);
    const added = await apply(empty, created, 'create');
    await verify(true, 'created');
    await captureCodexHome(target, { plugins: ['fresh@arsi-local'] }, enabled);
    await cp(enabled, disabled, { recursive: true });
    await replace(
      join(disabled, 'native/config.toml'),
      'enabled = true',
      'enabled = false',
    );
    await apply(enabled, disabled, 'disable');
    await verify(false, 'disabled');
    await apply(disabled, enabled, 'enable');
    await verify(true, 'enabled');
    const removed = await apply(enabled, empty, 'delete');
    await verify(false, 'removed');
    await rollbackCodexHome(target, removed, true);
    await verify(true, 'restored');
    await rollbackCodexHome(target, added, true);
    await verify(false, 'reverted');
    assert.equal(await readFile(config, 'utf8'), original);
  },
);
