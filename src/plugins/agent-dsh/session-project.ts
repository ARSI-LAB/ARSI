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
  cp,
  mkdir,
  readFile,
  realpath,
  rename,
  writeFile,
} from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type {
  AgentInput,
  AgentOutput,
  RuntimeContext,
} from '../../contracts/index.js';
import { digest } from '../../shared/json.js';
import { isUnknownOutcome } from '../../shared/errors.js';
import { removePrivateTree } from '../../shared/remove-private-tree.js';

function selectedSession(options: string[]): string | undefined {
  for (let index = options.length - 1; index >= 0; index--) {
    const arg = options[index]!;
    if (arg === '--session-id') return options[index + 1];
    if (arg.startsWith('--session-id='))
      return arg.slice('--session-id='.length);
  }
}

/** DSH records the absolute cwd on session creation and requires it again on adoption. */
export async function withDshSessionProject(
  request: AgentInput,
  options: string[],
  context: RuntimeContext,
  run: (
    directory: string,
    remember?: (sessionId: string) => Promise<void>,
  ) => Promise<AgentOutput>,
): Promise<AgentOutput> {
  if (request.capture?.length) return run(request.cwd);
  const selected = request.sessionId ?? selectedSession(options);
  const root = join(
    await realpath(context.dataDirectory),
    'dsh-session-projects',
  );
  const verifyRoot = async (): Promise<void> => {
    if ((await realpath(root)) !== root)
      throw new Error('DSH session project root must be a regular directory');
  };
  await mkdir(root, { recursive: true, mode: 0o700 });
  await verifyRoot();
  // The native session outlives its originating experiment and pins an absolute cwd.
  const mapping = (id: string) => join(root, digest(id) + '.key');
  let recordedKey: string | undefined;
  if (selected) {
    try {
      recordedKey = await readFile(mapping(selected), 'utf8');
      if (!/^[a-f0-9]{64}$/.test(recordedKey))
        throw new Error('Invalid DSH session project key');
    } catch (error) {
      // Forward unknown selectors to DSH for its native adoption diagnostic.
      if (
        !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      )
        throw error;
    }
  }
  const key = recordedKey ?? digest(selected ?? randomUUID());
  const owner = join(root, key);
  const directory = join(owner, 'project');
  try {
    // Exclusive creation also prevents adoption while a previous process is unconfirmed.
    await mkdir(owner, { mode: 0o700 });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
      throw new Error('DSH session workspace is in use', { cause: error });
    throw error;
  }
  let unconfirmed = false;
  try {
    await cp(request.cwd, directory, { recursive: true });
    context.signal.throwIfAborted();
    const remember = recordedKey
      ? undefined
      : async (id: string) => {
          const temp = join(owner, randomUUID());
          await writeFile(temp, key, { flag: 'wx', mode: 0o600 });
          await rename(temp, mapping(id));
        };
    return await run(directory, remember).catch((error: unknown) => {
      unconfirmed = isUnknownOutcome(error);
      throw error;
    });
  } finally {
    if (!unconfirmed) {
      await verifyRoot();
      await removePrivateTree(owner);
    }
  }
}
