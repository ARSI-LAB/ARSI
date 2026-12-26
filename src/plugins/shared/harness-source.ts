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

import { join } from 'node:path';
import { solverResourceFormat } from 'arsi-evaluator';
import { lstat, readFile, readdir } from 'node:fs/promises';
// Mirror the Solver's snapshot boundary before the first artifact write.
// Storage already omits .git, node_modules and __pycache__ on capture.
const privateState =
  /^(?:\.rsi|\.ssh|\.aws|\.codex|\.claude|\.dsh|\.hermes|\.jiuwenswarm|\.venv|\.cache|\.pytest_cache|\.pnpm-store|\.hg|\.svn)$/iu;

async function sensitiveFile(
  directory: string,
  name: string,
  signal: AbortSignal,
): Promise<boolean> {
  const config = /^(?:\.npmrc|\.env\.(?:example|sample|template))$/iu.test(
    name,
  );
  if (!config && solverResourceFormat.isCredentialFile(join(directory, name)))
    return true;
  if (
    !config &&
    !/^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|uv\.lock|bun\.lock)$/iu.test(
      name,
    )
  )
    return false;
  const text = await readFile(join(directory, name), {
    encoding: 'utf8',
    signal,
  });
  return (
    /:\/\/[^/\s"]+@|[?&](?:token|password|access_token)=/iu.test(text) ||
    (config &&
      /_auth|password|token|api[_-]?key|secret|private key/iu.test(text))
  );
}

export async function checkSourceTree(
  directory: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<void> {
  signal.throwIfAborted();
  if (!(await lstat(directory)).isDirectory())
    throw new Error('Source must be an ordinary directory');
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    signal.throwIfAborted();
    if (['.git', 'node_modules', '__pycache__'].includes(entry.name)) continue;
    if (entry.isSymbolicLink() || (!entry.isDirectory() && !entry.isFile()))
      throw new Error('Source entries must be ordinary directories or files');
    if (
      privateState.test(entry.name) ||
      (entry.isFile() && (await sensitiveFile(directory, entry.name, signal)))
    )
      throw new Error(
        'Remove private state from the Harness source before capture: ' +
          entry.name,
      );
    if (entry.isDirectory())
      await checkSourceTree(join(directory, entry.name), signal);
  }
}

/** A materialized project has a required source child and an optional resource tree. */
export async function projectResources(
  directory: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const entries = await readdir(directory, { withFileTypes: true });
  if (
    !entries.some((e) => e.name === 'source') ||
    entries.some(
      (e) => !e.isDirectory() || !['source', 'resources'].includes(e.name),
    )
  )
    throw new Error('Expected source and optional resources roots');
  await checkSourceTree(join(directory, 'source'), signal);
  return entries.some((e) => e.name === 'resources')
    ? join(directory, 'resources')
    : undefined;
}
