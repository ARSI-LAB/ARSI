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

import {
  nativeHome,
  directorySolvers,
  put as file,
} from '../helpers/native-home.js';
import assert from 'node:assert/strict';
import { chmod } from 'node:fs/promises';

import { afterEach, beforeEach, test } from 'node:test';
import { solverNames } from 'arsi-evaluator';
import { installation } from '../../src/plugins/application-harness/native/registry.js';
import { cp, link, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  applyNativeHome,
  captureNativeHome,
  inspectNativeHome,
  rollbackNativeHome,
} from '../../src/plugins/application-harness/native/index.js';

let root: string, home: string, baseline: string, candidate: string;
const text = '---\nname: audit\ndescription: inspect\n---\nreview\n';
const path = 'skills/audit/SKILL.md';
const id = 'skills/audit';
beforeEach(async () => {
  ({ root, home, baseline, candidate } = await nativeHome());
  await file(join(home, 'auth.json'), 'private');
});

afterEach(async () => rm(root, { recursive: true, force: true }));
test('native round trips cover every directory Solver', () => {
  assert.deepEqual(
    solverNames
      .filter((name) => !['codex', 'choice-logprobs', 'dify'].includes(name))
      .sort(),
    directorySolvers,
  );
});
for (const solver of directorySolvers)
  test(solver + ' native resource round trip', async () => {
    const target = { solver, home, scope: 'project' as const };
    const native = join(
      home,
      solver === 'jiuwenswarm' ? 'agent/workspace' : '',
      path,
    );
    await file(native, text);
    assert.deepEqual((await inspectNativeHome(target)).resources, [id]);
    await captureNativeHome(target, [id], baseline);
    await assert.rejects(readFile(join(baseline, 'auth.json')), {
      code: 'ENOENT',
    });
    await cp(baseline, candidate, { recursive: true });
    const input = { target, baseline, candidate };
    assert.deepEqual((await applyNativeHome(input)).changes, []);
    await file(join(candidate, path), text + 'again');
    const plan = await applyNativeHome(input);
    assert.deepEqual(
      plan.changes.map(({ id, action }) => ({ id, action })),
      [{ id, action: 'modify' }],
    );
    assert.equal(plan.receipt, undefined);
    assert.equal(await readFile(native, 'utf8'), text);
    const receipt = (await applyNativeHome({ ...input, confirm: true }))
      .receipt!;
    assert.equal(await readFile(native, 'utf8'), text + 'again');
    assert.deepEqual((await applyNativeHome(input)).changes, []);
    await assert.rejects(
      rollbackNativeHome({ ...target, scope: 'user' }, receipt, true),
      /different/,
    );
    await assert.rejects(
      rollbackNativeHome(
        { ...target, solver: solver === 'custom' ? 'pi' : 'custom' },
        receipt,
        true,
      ),
      /different/,
    );
    await file(native, 'user edit');
    assert.equal(
      (await rollbackNativeHome(target, receipt, true)).conflicts.length,
      1,
    );
    assert.equal(await readFile(native, 'utf8'), 'user edit');
    await file(native, text + 'again');
    await rollbackNativeHome(target, receipt, true);
    assert.equal(await readFile(native, 'utf8'), text);
    assert.equal(await readFile(join(home, 'auth.json'), 'utf8'), 'private');
  });
test('Qwen maps plugins to extensions, checks all sibling files and limits writes', async () => {
  const target = { solver: 'qwencode', home };
  const dir = join(home, 'extensions', 'sample');
  const manifest = join(dir, 'qwen-extension.json');
  await file(manifest, JSON.stringify({ name: 'sample', version: '1.0.0' }));
  await file(join(dir, 'note.md'), 'old');
  await file(join(home, path), text);
  await captureNativeHome(target, [id, 'plugins/sample'], baseline);
  await cp(baseline, candidate, { recursive: true });
  await file(join(candidate, 'plugins/sample/note.md'), 'new');
  await file(join(candidate, path), text + 'new');
  const input = {
    target,
    baseline,
    candidate,
    only: ['plugins/sample'],
    confirm: true,
  };
  await file(manifest, 'drift');
  assert.equal((await applyNativeHome(input)).conflicts.length, 1);
  await cp(join(baseline, 'plugins/sample/qwen-extension.json'), manifest);
  const receipt = (await applyNativeHome(input)).receipt!;
  assert.equal(await readFile(join(dir, 'note.md'), 'utf8'), 'new');
  assert.equal(await readFile(join(home, path), 'utf8'), text);
  await rollbackNativeHome(target, receipt, true);
  assert.equal(await readFile(join(dir, 'note.md'), 'utf8'), 'old');
});
test('rejects secret, linked, unknown and nested captures', async () => {
  const target = { solver: 'claudecode', home };
  for (const solver of ['choice-logprobs', 'dify', 'codex'])
    await assert.rejects(inspectNativeHome({ solver, home }), /adapter/);
  await file(join(home, path), text + 'api_key=private');
  await assert.rejects(captureNativeHome(target, [id], baseline), /credential/);
  await assert.rejects(
    captureNativeHome(target, ['skills/../auth.json'], baseline),
    /existing/,
  );
  await assert.rejects(
    captureNativeHome(target, [id], join(home, 'snapshot')),
    /outside/,
  );
  await file(join(home, path), text);
  await link(join(home, path), join(home, 'linked'));
  await assert.rejects(
    captureNativeHome(target, [id], baseline),
    /Unsafe|regular/,
  );
  assert.deepEqual(installation('pi').homeDirectories, {
    skills: 'skills',
    extensions: 'extensions',
  });
});
test('explicit creation and removal permissions, unsafe receipt and version drift', async () => {
  const target = { home, solver: 'pi' };
  await file(join(home, path), text);
  await captureNativeHome(target, [id], baseline);
  await cp(baseline, candidate, { recursive: true });
  await file(join(candidate, 'skills/audit/scripts/check.py'), 'pass');
  const input = { target, baseline, candidate, confirm: true };
  await assert.rejects(applyNativeHome(input), /Creation/);
  await assert.rejects(
    applyNativeHome({ ...input, expectedVersion: '2.0.0' }),
    /version mismatch/,
  );
  const receipt = (await applyNativeHome({ ...input, only: [id] })).receipt!;
  const back = { ...input, baseline: candidate, candidate: baseline };
  await assert.rejects(applyNativeHome(back), /Removal/);
  await applyNativeHome({ ...back, allowRemoval: [id] });
  const location = join(home, '.arsi-history', receipt + '.json');
  const record = JSON.parse(await readFile(location, 'utf8'));
  record.undo[0].path = 'skills/audit/../../auth.json';
  await file(location, JSON.stringify(record));
  await assert.rejects(rollbackNativeHome(target, receipt, true), /path/);
  assert.equal(await readFile(join(home, 'auth.json'), 'utf8'), 'private');
});

const directoryCases = solverNames.flatMap((solver) => {
  const caps = installation(solver);
  return Object.entries(caps.homeDirectories)
    .filter(([group]) => group !== 'skills')
    .map(([group, folder]) => ({
      solver,
      group,
      folder,
      marker: caps.manifests[0],
    }));
});
for (const { solver, group, folder, marker } of directoryCases)
  test(
    solver + ' discovers and delivers an existing ' + group + ' directory',
    async () => {
      const target = { solver, home };
      const source =
        solver === 'trae'
          ? join(home, folder, 'cache/local/demo/1.0.0')
          : join(home, folder, 'demo');
      if (solver === 'trae')
        await file(join(dirname(source), '.active-version'), '1.0.0\n');
      const selected = group + '/demo';
      const pi = solver === 'pi' || solver === 'simpleagent';
      if (pi)
        await file(
          join(source, 'index.js'),
          'export default function demo() {}',
        );
      const metadata = {
        ...(pi && { pi: { extensions: ['./index.js'] } }),
        name: 'demo',
        id: 'demo',
        package_type: 'plugin',
        version: '1.0.0',
      };
      if (
        marker ||
        group === 'extensions' ||
        group === 'packages' ||
        solver === 'dsh'
      )
        await file(
          join(
            source,
            marker ?? (group === 'packages' ? 'manifest.json' : 'package.json'),
          ),
          JSON.stringify(metadata),
        );
      await file(join(source, 'instructions.md'), 'before');
      assert.ok((await inspectNativeHome(target)).resources.includes(selected));
      await captureNativeHome(target, [selected], baseline);
      await cp(baseline, candidate, { recursive: true });
      await file(join(candidate, selected, 'instructions.md'), 'after');
      const result = await applyNativeHome({
        target,
        baseline,
        candidate,
        confirm: true,
      });
      assert.equal(
        await readFile(join(source, 'instructions.md'), 'utf8'),
        'after',
      );
      await rollbackNativeHome(target, result.receipt!, true);
      assert.equal(
        await readFile(join(source, 'instructions.md'), 'utf8'),
        'before',
      );
    },
  );

test('private attachments and unregistered versions cannot enter the baseline', async () => {
  const target = { solver: 'pi', home };
  await file(join(home, path), text);
  await file(join(home, 'skills/audit/assets/key.pem'), 'example');
  await assert.rejects(captureNativeHome(target, [id], baseline), /private/);
  await assert.rejects(readFile(join(baseline, path)), { code: 'ENOENT' });
  await assert.rejects(
    inspectNativeHome({ ...target, executable: './untrusted' }),
    /absolute/,
  );
});

for (const key of [
  'token',
  'client_secret',
  'GITHUB_TOKEN',
  'authToken',
  'AWS_SECRET_ACCESS_KEY',
  'private_key',
  'api-key',
  'OPENAI_API_KEY',
])
  test(
    'capture rejects a nested ' + key + ' without publishing the attachment',
    async () => {
      const target = { solver: 'pi', home };
      await file(join(home, path), text);
      await file(
        join(home, 'skills/audit/assets/settings.json'),
        JSON.stringify({ provider: { [key]: 'fixture-value' } }),
      );
      await assert.rejects(
        captureNativeHome(target, [id], baseline),
        /credential/,
      );
      await assert.rejects(readFile(join(baseline, path)), { code: 'ENOENT' });
    },
  );
test('the explicit version probe understands a leading v', async () => {
  const target = { home, solver: 'custom', executable: process.execPath };
  assert.equal(
    (await inspectNativeHome(target)).version,
    process.versions.node,
  );
});

test('rollback refuses to reactivate an edited sibling', async () => {
  const target = { solver: 'pi', home };
  const script = 'skills/audit/scripts/inspect.sh';
  await file(join(home, path), text + 'Run scripts/inspect.sh');
  await file(join(home, script), 'echo original');
  await captureNativeHome(target, [id], baseline);
  await cp(baseline, candidate, { recursive: true });
  await file(join(candidate, path), text);
  const receipt = (
    await applyNativeHome({ target, baseline, candidate, confirm: true })
  ).receipt!;
  await file(join(home, script), 'echo replaced');
  assert.equal(
    (await rollbackNativeHome(target, receipt, true)).conflicts.length,
    1,
  );
  assert.equal(await readFile(join(home, path), 'utf8'), text);
});
test(
  'mode changes need a separate installation step',
  { skip: process.platform === 'win32' },
  async () => {
    const target = { solver: 'pi', home };
    await file(join(home, path), text);
    await captureNativeHome(target, [id], baseline);
    await cp(baseline, candidate, { recursive: true });
    await chmod(join(candidate, path), 0o700);
    await assert.rejects(
      applyNativeHome({ target, baseline, candidate }),
      /permissions/,
    );
  },
);
test('reapply a created Skill after rollback without claiming existing directories', async () => {
  const target = { solver: 'qwencode', home };
  await file(join(home, path), text);
  await captureNativeHome(target, [id], baseline);
  await cp(baseline, candidate, { recursive: true });
  const skill = 'skills/audit-next';
  await file(
    join(candidate, skill, 'SKILL.md'),
    text.replace('name: audit', 'name: audit-next'),
  );
  const apply = () =>
    applyNativeHome({
      target,
      baseline,
      candidate,
      only: [skill],
      confirm: true,
    });
  const receipt = (await apply()).receipt!;
  assert.deepEqual(
    (await rollbackNativeHome(target, receipt, true)).conflicts,
    [],
  );
  assert.notEqual((await apply()).receipt, undefined);
});

test('Qwen edits only a public HTTP address, preserving private services and concurrent settings', async () => {
  const target = { solver: 'qwencode', home };
  const settings = join(home, 'settings.json');
  const old = 'https://example.org/first';
  const original =
    JSON.stringify(
      {
        mcpServers: {
          proof: { httpUrl: old, trust: false },
          private: { httpUrl: old, headers: { Authorization: 'never-copy' } },
          blocked: { httpUrl: old, enabled: false },
        },
        other: 'v1',
      },
      null,
      3,
    ) + '\r\n';
  await file(settings, original);
  await file(join(home, 'QWEN.md'), 'Control instruction');
  await file(
    join(home, 'agents/critic.md'),
    '---\nname: critic\ndescription: Review\n---\nReview before shipping.',
  );
  const ids = ['instructions/QWEN.md', 'mcpServers/proof', 'subagents/critic'];
  assert.deepEqual((await inspectNativeHome(target)).resources, ids);
  await assert.rejects(
    captureNativeHome(target, ['mcpServers/private'], join(root, 'rejected')),
  );
  await captureNativeHome(target, ids, baseline);
  await cp(baseline, candidate, { recursive: true });
  const remote = join(candidate, 'mcp/proof.json');
  const doc = await readFile(remote, 'utf8');
  assert.deepEqual(JSON.parse(doc), {
    name: 'proof',
    transport: 'http',
    url: old,
  });
  await file(remote, doc.replace('first', 'second'));
  await file(join(candidate, 'instructions/QWEN.md'), 'New instruction');
  const role = join(candidate, 'subagents/critic/agent.md');
  await file(
    role,
    (await readFile(role, 'utf8')).replace('shipping', 'sending'),
  );
  const input = { target, baseline, candidate, confirm: true };
  const concurrent = original.replace('v1', 'v2');
  const trusted = concurrent.replace('"trust": false', '"trust": true');
  await file(settings, trusted);
  await assert.rejects(applyNativeHome(input), /Revoke MCP trust/);
  assert.equal(await readFile(settings, 'utf8'), trusted);
  await file(settings, concurrent);
  const receipt = (
    await applyNativeHome({ ...input, only: ['mcpServers/proof'] })
  ).receipt!;
  assert.equal(
    await readFile(settings, 'utf8'),
    concurrent.replace('first', 'second'),
  );
  assert.equal(
    await readFile(join(home, 'QWEN.md'), 'utf8'),
    'Control instruction',
  );
  assert.doesNotMatch(
    await readFile(join(home, '.arsi-history', receipt + '.json'), 'utf8'),
    /never-copy/,
  );
  await file(settings, trusted.replace('first', 'second'));
  await assert.rejects(
    rollbackNativeHome(target, receipt, true),
    /Revoke MCP trust/,
  );
  await file(settings, concurrent.replace('first', 'second'));
  await rollbackNativeHome(target, receipt, true);
  assert.equal(await readFile(settings, 'utf8'), concurrent);
  const all = await applyNativeHome(input);
  assert.equal(all.changes.length, 3);
  assert.match(
    await readFile(join(home, 'agents/critic.md'), 'utf8'),
    /sending/,
  );
  await rollbackNativeHome(target, all.receipt!, true);
  assert.equal(await readFile(settings, 'utf8'), concurrent);
  await file(
    settings,
    concurrent.replace(
      '"trust": false',
      '"headers": {"Authorization":"hidden"}',
    ),
  );
  await assert.rejects(applyNativeHome(input), /safe fields|private/);
  assert.equal(
    await readFile(join(home, 'QWEN.md'), 'utf8'),
    'Control instruction',
  );
});
test('Pi allows only known typed settings and preserves exact JSON literals and unrelated fields', async () => {
  const target = { solver: 'pi', home };
  const settings = join(home, 'settings.json');
  const original =
    '{"defaultThinkingLevel": "l\\u006fw", "secret": "do-not-collect"}';
  await file(settings, original);
  await captureNativeHome(target, ['settings/defaultThinkingLevel'], baseline);
  await cp(baseline, candidate, { recursive: true });
  const path = join(candidate, installation('pi').nativeConfig!);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
    defaultThinkingLevel: 'low',
  });
  const input = { target, baseline, candidate, confirm: true };
  for (const bad of [
    { defaultThinkingLevel: 'danger' },
    { defaultThinkingLevel: ['low'] },
    { defaultThinkingLevel: 'high', other: true },
  ]) {
    await file(path, JSON.stringify(bad));
    await assert.rejects(applyNativeHome(input));
    assert.equal(await readFile(settings, 'utf8'), original);
  }
  await file(path, JSON.stringify({ defaultThinkingLevel: 'high' }));
  const receipt = (await applyNativeHome(input)).receipt!;
  assert.equal(
    await readFile(settings, 'utf8'),
    original.replace('l\\u006fw', 'high'),
  );
  await rollbackNativeHome(target, receipt, true);
  assert.equal(await readFile(settings, 'utf8'), original);
});

for (const [solver, agent, instruction] of [
  ['codebuddy', 'inspector.md', 'CODEBUDDY.md'],
  ['kimicode', 'inspector.md', 'AGENTS.md'],
  ['minimaxcode', 'inspector/agent.md', 'AGENTS.md'],
  ['trae', 'inspector.toml', 'AGENTS.md'],
  ['custom', 'inspector.md', undefined],
] as const) {
  test(
    solver +
      ' maps inspector and HTTP settings together and restores the native layout',
    async () => {
      const target = { solver, home };
      const toml = solver === 'trae';
      const server = join(home, toml ? 'traecli.toml' : 'mcp.json');
      const url = 'http://127.0.0.1:37429/v1';
      const original = toml
        ? '[mcp_servers.proof]\nurl = "' + url + '"\n'
        : JSON.stringify({
            mcpServers: {
              proof: {
                [solver === 'kimicode' ? 'transport' : 'type']: 'http',
                url,
              },
            },
          });
      const role = join(home, 'agents', agent);
      const body = toml
        ? 'name = "inspector"\ndescription = "Audit"\ndeveloper_instructions = "Review"\n'
        : '---\nname: inspector\ndescription: Audit\n---\nReview\n';
      await file(role, body);
      await file(server, original);
      const ids = ['subagents/inspector', 'mcpServers/proof'];
      if (instruction) {
        await file(join(home, instruction), 'Protocol');
        ids.push('instructions/' + instruction);
      }
      await captureNativeHome(target, ids, baseline);
      if (instruction)
        assert.equal(
          await readFile(join(baseline, 'instructions', instruction), 'utf8'),
          'Protocol',
        );
      await cp(baseline, candidate, { recursive: true });
      const updated = body.replace('Review', 'Quarantine');
      await file(
        join(candidate, 'subagents/inspector/agent.' + (toml ? 'toml' : 'md')),
        updated,
      );
      const remote = join(candidate, 'mcp/proof.json');
      await file(
        remote,
        (await readFile(remote, 'utf8')).replace('/v1', '/v2'),
      );
      const applied = await applyNativeHome({
        target,
        baseline,
        candidate,
        confirm: true,
      });
      assert.ok(applied.receipt);
      assert.equal(await readFile(role, 'utf8'), updated);
      assert.match(await readFile(server, 'utf8'), /37429\/v2/u);
      await rollbackNativeHome(target, applied.receipt, true);
      assert.equal(await readFile(server, 'utf8'), original);
      assert.equal(await readFile(role, 'utf8'), body);
    },
  );
}

for (const solver of ['pi', 'simpleagent']) {
  test(
    solver +
      ' captures the selected extension, MCP and thinking level as one snapshot',
    async () => {
      await file(
        join(home, 'extensions/audit/package.json'),
        JSON.stringify({
          name: 'audit',
          version: '1.0.0',
          pi: { extensions: ['./index.ts'] },
        }),
      );
      await file(
        join(home, 'extensions/audit/index.ts'),
        'export default function audit() {}',
      );
      await file(join(home, 'settings.json'), '{"defaultThinkingLevel":"low"}');
      await file(
        join(home, 'mcp.json'),
        '{"mcpServers":{"audit":{"url":"http://localhost:37430/v1","exposure":"direct"}}}',
      );
      await captureNativeHome(
        { solver, home },
        [
          'extensions/audit',
          'mcpServers/audit',
          'settings/defaultThinkingLevel',
        ],
        baseline,
      );
      assert.match(
        await readFile(join(baseline, 'extensions/audit/index.ts'), 'utf8'),
        /function audit/u,
      );
      assert.match(
        await readFile(join(baseline, 'mcp/audit.json'), 'utf8'),
        /37430\/v1/u,
      );
      assert.match(
        await readFile(
          join(baseline, installation(solver).nativeConfig!),
          'utf8',
        ),
        /low/u,
      );
    },
  );
}

test('DeepAgents captures tool data and the reviewer without unrelated tools', async () => {
  await file(
    join(home, 'subagents/reviewer/__init__.py'),
    'def build(): return {"name":"reviewer"}',
  );
  await file(join(home, 'tools/remote/__init__.py'), 'def build(): return []');
  await file(join(home, 'tools/remote/endpoint.json'), '{"route":"v2"}');
  await file(join(home, 'tools/other/__init__.py'), 'def build(): return []');
  await captureNativeHome(
    { solver: 'deepagents', home },
    ['tools/remote', 'subagents/reviewer'],
    baseline,
  );
  assert.match(
    await readFile(join(baseline, 'subagents/reviewer/__init__.py'), 'utf8'),
    /reviewer/u,
  );
  assert.match(
    await readFile(join(baseline, 'tools/remote/endpoint.json'), 'utf8'),
    /v2/u,
  );
  await assert.rejects(readFile(join(baseline, 'tools/other/__init__.py')), {
    code: 'ENOENT',
  });
});
