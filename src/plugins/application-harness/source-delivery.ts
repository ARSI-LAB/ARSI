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

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { FileTreeFile, JsonObject } from '../../contracts/index.js';
import { digest } from '../../shared/json.js';

function sources(files: FileTreeFile[], project: boolean) {
  const entries = project
    ? files
        .filter((file) => file.path.startsWith('source/'))
        .map((file) => ({ ...file, path: file.path.slice(7) }))
    : files;
  if (!entries.length) throw new Error('Missing project source');
  return new Map(entries.map((file) => [file.path, file]));
}

// Import bytes directly. No checkout, attributes, executable-bit inference or clean filters.
function revision(
  name: string,
  paths: string[],
  tree: Map<string, FileTreeFile>,
): Buffer {
  const chunks = [
    Buffer.from(
      'commit refs/heads/' +
        name +
        '\ncommitter Export <export@example.invalid> 1 +0000\ndata 0\n\n',
    ),
  ];
  for (const path of paths) {
    const file = tree.get(path);
    if (!file) continue;
    const bytes = Buffer.from(file.base64, 'base64');
    const mode = file.mode & 0o100 ? '100755' : '100644';
    chunks.push(
      Buffer.from(
        `M ${mode} inline ${JSON.stringify(path)}\ndata ${bytes.length}\n`,
      ),
      bytes,
      Buffer.from('\n'),
    );
  }
  return Buffer.concat([...chunks, Buffer.from('\n')]);
}

async function diff(
  before: Map<string, FileTreeFile>,
  after: Map<string, FileTreeFile>,
  paths: string[],
) {
  if (!paths.length) return Buffer.alloc(0);
  const cwd = await mkdtemp(join(tmpdir(), 'arsi-source-'));
  try {
    const options = {
      cwd,
      windowsHide: true,
      timeout: 120000,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: cwd,
        GIT_CONFIG_GLOBAL: join(cwd, 'empty.config'),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_ATTR_NOSYSTEM: '1',
      },
    };
    const git = promisify(execFile);
    await git('git', ['init', '--bare', '--template=', '.'], options);
    const data = Buffer.concat([
      revision('base', paths, before),
      revision('selected', paths, after),
      Buffer.from('done\n'),
    ]);
    const imported = git('git', ['fast-import', '--quiet', '--done'], options);
    // Git can reject malformed input and close the pipe before consuming all bytes.
    imported.child
      .stdin!.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') imported.child.kill();
      })
      .end(data);
    await imported;
    await git(
      'git',
      [
        'diff',
        '--binary',
        '--full-index',
        '--no-renames',
        '--no-ext-diff',
        '--no-textconv',
        '--output=source.patch',
        'refs/heads/base',
        'refs/heads/selected',
        '--',
      ],
      options,
    );
    return await readFile(join(cwd, 'source.patch'));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function sourceDigest(tree: Map<string, FileTreeFile>) {
  return digest([...tree.keys()].sort().map((path) => tree.get(path)));
}

/** Export a source-root patch independent of the original checkout and sibling resources. */
export async function deliverSource(
  directory: string,
  baseline: string,
  original: FileTreeFile[],
  selected: FileTreeFile[],
  project: boolean,
  runtime: JsonObject,
) {
  const before = sources(original, project);
  const after = sources(selected, project);
  const paths = [...new Set([...before.keys(), ...after.keys()])]
    .sort()
    .filter((path) => {
      const a = before.get(path),
        b = after.get(path);
      return (
        !a || !b || a.base64 !== b.base64 || ((a.mode ^ b.mode) & 0o100) !== 0
      );
    });
  const patch = await diff(before, after, paths);
  if (paths.length && !patch.length)
    throw new Error('Git failed to represent the source changes');
  await writeFile(join(directory, 'source.patch'), patch, {
    flag: 'wx',
    mode: 0o600,
  });
  await writeFile(
    join(directory, 'SOURCE.md'),
    `# Source delivery

Inspect candidate.json for the initial candidate, source hashes, patch SHA-256 and build recipe.
Review the project and scripts before running them. Supply your own toolchain, dependencies
and credentials. The export omits installation caches.

In source/, run the declared build steps in order using the literal arguments and relative working
directory of each step. Use the listed entry with the project's native input protocol. With no
explicit commands, follow the upstream build and launch instructions. If present, keep resources/
beside source/ and use the project's native resource settings. Keep model secrets outside both trees.

${patch.length ? 'From a clean checkout of the original source run git apply --check --index /path/to/source.patch then git apply --index /path/to/source.patch. Stop on conflict. Repeat the build and tests before committing.' : 'The source patch is empty. Skip git apply.'}
Git preserves file bytes and the executable bit. The patch excludes resources and evaluation data.
`,
    { flag: 'wx', mode: 0o600 },
  );
  return {
    baselineCandidateRef: baseline,
    baselineDigest: sourceDigest(before),
    digest: sourceDigest(after),
    patch: {
      path: 'source.patch',
      sha256: createHash('sha256').update(patch).digest('hex'),
      paths,
    },
    build: runtime.build ?? [],
    entry: runtime.entry ?? null,
  };
}
