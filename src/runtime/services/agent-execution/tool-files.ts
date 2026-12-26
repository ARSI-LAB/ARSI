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

import { getLogger } from '@logtape/logtape';
import { lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { RuntimeContext } from '../../../contracts/index.js';
import { removePrivateTree } from '../../../shared/remove-private-tree.js';

/** Publish a read-only copy of immutable text for the current tool round. */
export type PublishToolFile = (key: string, text: string) => Promise<string>;

/** Paths can reappear in recorded tool output, including JSON-escaped Windows paths. */
export function redactToolFilePaths(text: string): string {
  return text.replace(
    /\.arsi-materials-[a-zA-Z0-9]{6}(?:[\\/]+\d+\.txt)?\b/g,
    '[temporary material]',
  );
}

async function checkDirectory(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory() || (await realpath(path)) !== path)
    throw new Error('Agent replaced the tool file directory.');
}

/** Tool requests are serialized. Dispose before capturing a delivery checkpoint. */
export class ToolFiles implements AsyncDisposable {
  private directory?: string;
  private sequence = 0;
  private readonly paths = new Map<string, string>();

  constructor(
    private readonly context: Pick<
      RuntimeContext,
      'experimentId' | 'callId' | 'signal'
    >,
  ) {}

  warnCleanup(error: unknown): void {
    getLogger(['arsi', 'runtime', 'cleanup']).warn(
      'Could not remove temporary tool files for {callId} ({code})',
      {
        experimentId: this.context.experimentId,
        callId: this.context.callId,
        code:
          error instanceof Error &&
          'code' in error &&
          typeof error.code === 'string'
            ? error.code
            : 'CLEANUP_FAILED',
      },
    );
  }

  async publish(cwd: string, key: string, text: string): Promise<string> {
    const { signal } = this.context;
    signal.throwIfAborted();
    if (!this.directory) {
      await checkDirectory(cwd);
      this.directory = await mkdtemp(join(cwd, '.arsi-materials-'));
    }
    const directory = this.directory;
    if (dirname(directory) !== cwd)
      throw new Error('Agent switched projects during a tool round.');
    await checkDirectory(directory);
    const existing = this.paths.get(key);
    if (existing) return existing;
    // Never reuse a slot, even if removing a partial copy fails.
    const file = `${++this.sequence}.txt`;
    const destination = join(directory, file);
    const handle = await open(destination, 'wx', 0o400);
    try {
      await using output = handle;
      await output.writeFile(text, { signal });
    } catch (error) {
      try {
        await checkDirectory(directory);
        await rm(destination, { force: true });
      } catch (cleanup) {
        this.warnCleanup(cleanup);
      }
      throw error;
    }
    const path = basename(directory) + '/' + file;
    this.paths.set(key, path);
    return path;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (!this.directory) return;
    try {
      await checkDirectory(dirname(this.directory));
    } catch (error) {
      // A backend can own a shorter-lived copy of the project.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return;
      throw error;
    }
    await removePrivateTree(this.directory);
  }
}
