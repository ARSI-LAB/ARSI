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
import { join } from 'node:path';
import { readdir, writeFile } from 'node:fs/promises';
import { codexDefinition } from '../../src/plugins/agent-codex/index.js';
import { createAgentCodex } from '../../src/plugins/agent-codex/service.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { digest } from '../../src/shared/json.js';
import {
  agentFixture,
  mockAgentEnvironment,
} from '../fixtures/agent-execution.js';
import { managerFixture } from '../helpers/manager-fixture.js';

for (const mode of ['private', 'inherit', 'legacy'] as const) {
  test(`Codex keeps the ${mode} home across an experiment retry`, async (t) => {
    let first = true;
    const launches: (string | undefined)[][] = [];
    const f = await managerFixture(
      async (ctx) => {
        if (first) {
          first = false;
          throw new Error('Interrupted before launching Codex');
        }
        const cwd = await prepareAgentProject(ctx, 'test', {}, [], []);
        return ctx
          .extend({
            async runAgentProcess(spec, consume) {
              launches.push([
                spec.env?.CODEX_HOME,
                spec.env?.CODEX_SQLITE_HOME,
              ]);
              for (const event of [
                { id: 1, result: {} },
                { id: 2, result: { thread: { id: 'one' } } },
                {
                  method: 'turn/completed',
                  params: { threadId: 'one', turn: { status: 'completed' } },
                },
              ])
                await consume(JSON.stringify(event), () => {});
            },
          })
          .invokeAgent('agent', { cwd, message: 'Verify the session home.' });
      },
      {
        plugins: [codexDefinition],
        bindings: {
          agent: {
            plugin: 'agent.codex',
            config: { executable: process.execPath },
          },
        },
      },
    );
    t.after(f.dispose);
    const root = f.manager.rootDirectory;
    const isolated = join(root, 'private home');
    const desktop = join(root, 'desktop');
    const sqlite = join(root, 'desktop-db');
    mockAgentEnvironment(t, {
      CODEX_HOME: desktop,
      CODEX_SQLITE_HOME: sqlite,
      ARSI_CODEX_HOME: mode === 'private' ? isolated : 'inherit',
    });
    await assert.rejects(f.run(), /Interrupted before launching Codex/);
    if (mode === 'legacy') {
      // Recreate a valid pre-isolation lock with no home selection.
      const {
        codexHome: _home,
        digest: _old,
        ...lock
      } = await f.manager.facts.read('definitions', 'test');
      await f.manager.facts.write('definitions', 'test', {
        ...lock,
        digest: digest(lock),
      });
    }
    process.env.ARSI_CODEX_HOME = join(root, 'later');
    await f.manager.run(join(root, 'recipe.yaml'), {
      id: 'test',
      resume: true,
    });
    assert.deepEqual(launches, [
      mode === 'private' ? [isolated, isolated] : [desktop, sqlite],
    ]);
    if (mode === 'private') assert.deepEqual(await readdir(isolated), []);
    await assert.rejects(readdir(join(root, 'later')), { code: 'ENOENT' });
  });
}

test('Codex fails before launch when the selected home is a file', async (t) => {
  let launches = 0;
  const f = await agentFixture(async () => {
    launches++;
  });
  t.after(f.close);
  const file = join(f.root, 'blocked');
  await writeFile(file, '');
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: file });
  const agent = await createAgentCodex(
    { executable: process.execPath },
    f.context,
  );
  await assert.rejects(f.execute(agent), /Cannot prepare the ARSI Codex home/);
  assert.equal(launches, 0);
});

test('Codex rejects a relative home before the first business call', async (t) => {
  const f = await managerFixture(
    async () => assert.fail('unexpected business call'),
    {
      plugins: [codexDefinition],
      bindings: { agent: { plugin: 'agent.codex', config: {} } },
    },
  );
  t.after(f.dispose);
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: 'relative/path' });
  await assert.rejects(
    f.run(),
    /ARSI_CODEX_HOME must be an absolute directory/,
  );
});
