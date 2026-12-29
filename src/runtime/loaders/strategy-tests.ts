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

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import type { JsonObject } from '../../contracts/json.js';
import type { StrategySource } from './strategy.js';
import { materializeStrategy, strategyLayout } from './strategy-files.js';
import {
  bundleStrategy,
  checkDependencyEdit,
  installStrategyPackages,
} from './strategy-modules.js';

/** Run only the explicitly requested, checked draft. No command or script comes from the caller. */
export async function testStrategy(
  source: StrategySource,
  signal: AbortSignal,
): Promise<JsonObject> {
  signal.throwIfAborted();
  const layout = strategyLayout(source);
  const { tree, entry } = layout;
  const prefix = posix.join(posix.dirname(entry), 'tests') + '/';
  const files = tree.files
    .map((f) => f.path)
    .filter((path) => path.startsWith(prefix) && path.endsWith('.test.ts'));
  if (!files.length)
    return {
      ok: false,
      files,
      error: 'No tests/**/*.test.ts files in this Strategy',
    };
  checkDependencyEdit(tree, entry, 'locked');
  const root = await mkdtemp(join(tmpdir(), 'arsi-strategy-test-'));
  const cwd = dirname(join(root, entry));
  try {
    await materializeStrategy(layout, root);
    await installStrategyPackages(tree, entry, cwd, 'locked', true, signal);
    const deadline = AbortSignal.timeout(30_000);
    const stop = AbortSignal.any([signal, deadline]);
    for (const file of files) {
      signal.throwIfAborted();
      const module = join(
        root,
        dirname(file),
        '.strategy-' + randomUUID() + '.mjs',
      );
      await writeFile(module, await bundleStrategy(root, entry, file), {
        flag: 'wx',
      });
      signal.throwIfAborted();
      if (deadline.aborted)
        return { ok: false, files, error: 'Strategy test deadline exceeded' };
      // Run each file in one process so cancellation also stops the test runner.
      const loader = import.meta.url.endsWith('.ts')
        ? ['--import', import.meta.resolve('tsx')]
        : [];
      const child = spawn(
        process.execPath,
        [...loader, '--test', '--test-isolation=none', module],
        {
          cwd,
          stdio: 'ignore',
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            HOME: root,
            USERPROFILE: root,
            TMPDIR: root,
            TEMP: root,
            TMP: root,
          },
        },
      );
      const abort = (): void => {
        child.kill('SIGKILL');
      };
      stop.addEventListener('abort', abort, { once: true });
      try {
        const [code] = await once(child, 'close');
        signal.throwIfAborted();
        if (deadline.aborted)
          return { ok: false, files, error: 'Strategy test deadline exceeded' };
        if (code !== 0)
          return { ok: false, files, error: 'Strategy test failed: ' + file };
      } finally {
        stop.removeEventListener('abort', abort);
      }
    }
    return { ok: true, files };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
