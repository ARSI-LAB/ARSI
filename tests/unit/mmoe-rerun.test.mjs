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
import { spawnSync } from 'node:child_process';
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
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const example = fileURLToPath(
  new URL('../../examples/artifacts/kernel/mmoe-950dt/', import.meta.url),
);

test('the MMOE kit launches with its bundled runtime and site environment', async (t) => {
  if (process.platform === 'win32')
    return t.skip('The launcher requires Bash and POSIX file locks');
  const root = await mkdtemp(join(await realpath(tmpdir()), 'mmoe-rerun-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const kit = join(root, 'experiment kit');
  const previous = join(root, 'previous');
  const workspace = join(root, 'new workspace');
  const frozen = join(previous, '.rsi/frozen/task/records');
  const skillRoot = join(kit, 'cannbot-skills');
  const site = join(root, 'site environment.sh');
  const lock = join(root, 'locks', 'npu.lock');
  const files = {
    [join(kit, 'plugin/index.mjs')]: '',
    [join(kit, 'arsi-commit.txt')]: 'arsi\n',
    [join(kit, 'cannbot-skills-commit.txt')]: 'skills\n',
    [join(kit, 'hardware-context.md')]: 'Recorded Ascend device\n',
    [join(kit, 'embedding.recipe.yaml')]: 'id: embedding\n',
    [join(skillRoot, 'rsi-skill-index.json')]: '[]\n',
    [join(skillRoot, 'infra/knowledge-query/scripts/knowledge_query.py')]: `
import fcntl, json, os, sys

for path in (os.environ['MMOE_DEVICE_LOCK'], '.rsi/rerun.lock'):
    with open(path, 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            continue
        sys.exit(f'Expected an exclusive lock on {path}')
print(json.dumps([sys.argv[1:], os.getenv("CANNBOT_KNOWLEDGE_PLATFORM")]))
`,
    [join(kit, 'cli/dist/src/entries/cli/main.js')]: `
const { env, argv } = process;
console.log(JSON.stringify({
  command: argv[4], cwd: process.cwd(), skillRoot: env.RSI_CANNBOT_SKILLS_ROOT,
  agentConfig: env.OPENCODE_CONFIG, buildDir: env.ASCENDC_WORKDIR,
}));
`,
    [join(previous, 'baseline/input.py')]: '',
    [join(previous, 'task/problem.py')]:
      `_DATA_DIR = ${JSON.stringify(frozen)}\n`,
    [join(previous, 'task/task.json')]:
      '{"id":"_ngo_embedding_concat_kernel"}\n',
    [join(previous, 'task/replay.py')]: '',
    [join(previous, 'target.yaml')]: '',
    [join(previous, 'recorded-inputs/.ready')]: '',
    [join(frozen, 'ascendc_invocations.json')]: '{}\n',
    [join(frozen, 'output_init.pt')]: '',
    [site]:
      'export OPENCODE_CONFIG=/example/opencode.json\n' +
      'export RSI_CANNBOT_SKILLS_ROOT=/old/catalog\n',
  };
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  for (const entry of ['rerun.sh', 'runtime.example.sh', 'cannbot-catalog']) {
    await cp(join(example, entry), join(kit, entry), { recursive: true });
  }

  const run = spawnSync(
    join(kit, 'rerun.sh'),
    ['embedding', previous, workspace],
    {
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        ...process.env,
        ARSI_CHECKOUT: '',
        ASCENDC_WORKDIR: '',
        CANNBOT_KNOWLEDGE_PLATFORM: '',
        MMOE_DEVICE_LOCK: lock,
        MMOE_PYTHON: 'python3',
        MMOE_RUNTIME_ENV: site,
      },
    },
  );
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const observed = run.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    observed.map(({ command }) => command),
    ['doctor', 'run'],
  );
  for (const invocation of observed) {
    assert.equal(invocation.cwd, workspace);
    assert.equal(invocation.skillRoot, skillRoot);
    assert.equal(invocation.agentConfig, '/example/opencode.json');
    assert.equal(invocation.buildDir, join(workspace, '.rsi/ascendc-build'));
  }
  assert.deepEqual(
    JSON.parse(
      await readFile(join(workspace, '.rsi/cannbot-query.json'), 'utf8'),
    ),
    [['discover', '--json'], ''],
  );
  assert.equal(await readFile(lock, 'utf8'), '');
});
