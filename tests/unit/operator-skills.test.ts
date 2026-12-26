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
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeContext } from '../../src/contracts/index.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { requestOperatorAgent } from '../../src/plugins/shared/operator-attempt/agent.js';
import { configSchema } from '../../src/plugins/proposer-operator/schema.js';
import { parseConfig } from '../../src/shared/schema.js';
import { resolveConfig } from '../../src/runtime/loaders/config.js';

test('operator skill configuration declares snapshot resources without changing defaults', () => {
  const input = {
    promptsDirectory: '/prompts',
    task: { directory: '/task' },
    embedding: {
      python: 'python3',
      modelDirectory: '/model',
      identityFile: '/identity.json',
      resourcesDirectory: '/knowledge',
      retrievalScript: '/retrieval.py',
    },
  };
  const config = parseConfig(configSchema, {
    ...input,
    skills: ['./cann/npu-arch'],
  });
  const workspace = join(tmpdir(), 'workspace');
  assert.deepEqual(resolveConfig(config, workspace, configSchema).skills, [
    join(workspace, 'cann', 'npu-arch'),
  ]);
  assert.deepEqual(parseConfig(configSchema, input).skills, []);
});

test('operator stages deliver complete configured skills to native Agent projects', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-operator-skills-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const skill = join(root, 'npu-arch');
  await mkdir(join(skill, 'references'), { recursive: true });
  await writeFile(
    join(skill, 'SKILL.md'),
    '---\nname: npu-arch\ndescription: Query measured platform capabilities.\n---\nRead references/architecture.md.\n',
  );
  await writeFile(
    join(skill, 'references/architecture.md'),
    'Use the supplied hardware context.',
  );
  await writeFile(
    join(skill, 'query.mjs'),
    [
      "import { readFileSync } from 'node:fs';",
      "const card = new URL('./references/architecture.md', import.meta.url);",
      "process.stdout.write(readFileSync(card, 'utf8'));",
    ].join('\n'),
  );
  const context = new RuntimeContext().extend({
    directory: join(root, 'call'),
    experimentId: 'skills',
    callId: 'operator',
    signal: new AbortController().signal,
    artifacts: new FileArtifacts(join(root, 'artifacts')),
    async invokeAgent(_binding, request) {
      const cwd = request.cwd;
      assert.equal(
        execFileSync(process.execPath, ['.agents/skills/npu-arch/query.mjs'], {
          cwd,
          encoding: 'utf8',
        }).trim(),
        'Use the supplied hardware context.',
      );
      for (const native of ['.agents', '.claude'])
        assert.equal(
          await readFile(
            join(
              request.cwd,
              native,
              'skills/npu-arch/references/architecture.md',
            ),
            'utf8',
          ),
          'Use the supplied hardware context.',
        );
      assert.match(
        await readFile(join(request.cwd, 'AGENTS.md'), 'utf8'),
        /configured skills/,
      );
      assert.deepEqual(
        JSON.parse(
          await readFile(join(request.cwd, 'context/skills.json'), 'utf8'),
        ),
        {
          skills: [
            {
              name: 'npu-arch',
              description: 'Query measured platform capabilities.',
              path: '.agents/skills/npu-arch',
            },
          ],
        },
      );
      return { text: 'Read the configured skill.' };
    },
  });
  for (const stage of [
    'diagnose',
    'diagnose-metrics',
    'generate',
    'repair',
  ] as const)
    await requestOperatorAgent(
      stage,
      'agent',
      {
        goal: 'Optimize',
        taskMessage: {
          fallback: 'Optimize',
          stage: { name: stage, variables: {} },
        },
        prompt: 'Keep the task contract.',
        sourcePath: 'input.py',
        sourceFiles: ['input.py'],
        editablePaths: ['input.py'],
        files: {},
        input: {},
        skills: [skill],
      },
      context,
    );
});
