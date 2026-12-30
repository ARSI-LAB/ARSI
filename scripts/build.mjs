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

import { execFileSync } from 'node:child_process';
import { cp, mkdir, readdir, rm, chmod } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
await rm(join(root, 'dist'), { recursive: true, force: true });
execFileSync(
  process.execPath,
  [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.build.json'],
  { cwd: root, stdio: 'inherit' },
);
execFileSync(
  process.execPath,
  ['--import', 'tsx', 'scripts/build-policy-catalog.mjs'],
  { cwd: root, stdio: 'inherit' },
);
async function resources(from, to) {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name),
      target = join(to, entry.name);
    if (
      [
        '__pycache__',
        'node_modules',
        '.rsi',
        '.git',
        '.scratch',
        'dist',
      ].includes(entry.name) ||
      /^\.env(?:\.|$)|\.py[co]$/.test(entry.name)
    )
      continue;
    if (entry.isDirectory()) await resources(source, target);
    else if (!/\.tsx?$/.test(entry.name)) {
      await mkdir(dirname(target), { recursive: true });
      await cp(source, target);
    }
  }
}
await resources(join(root, 'src'), join(root, 'dist/src'));
// Strategy revisions require editable source as well as the compiled runtime.
await cp(join(root, 'src/policies'), join(root, 'dist/src/policies'), {
  recursive: true,
  filter: (path) =>
    !/(?:^|[/\\])(?:node_modules|dist|\.git|\.rsi|\.env(?:\..*)?)$/.test(path),
});
await cp(join(root, 'skills/arsi'), join(root, 'dist/skills/arsi'), {
  recursive: true,
});
execFileSync(
  process.execPath,
  [
    join(dirname(require.resolve('vite/package.json')), 'bin/vite.js'),
    'build',
    '--config',
    'web/vite.config.ts',
  ],
  { cwd: root, stdio: 'inherit' },
);
await chmod(join(root, 'dist/src/entries/cli/main.js'), 0o755);
