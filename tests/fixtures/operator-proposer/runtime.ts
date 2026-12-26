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
import { writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import type { EmbeddingConfig } from '../../../src/plugins/proposer-operator/schema.js';

const execute = promisify(execFile);

// The synthetic worker has no descendants. POSIX process-group behavior is
// covered separately by the real retrieval worker tests.
export async function runRetrievalWorker(
  config: EmbeddingConfig,
  args: string[],
  cwd: string,
  directory: string,
  signal: AbortSignal,
): Promise<void> {
  if (
    config.python !== process.execPath ||
    basename(args[0] ?? '') !== 'embedding-worker.mjs'
  )
    throw new Error('Expected the synthetic Operator embedding worker');
  const worker = execute(config.python, args, {
    cwd,
    signal,
    timeout: config.timeoutMs,
  });
  const { stdout, stderr } = await worker;
  await Promise.all([
    writeFile(join(directory, 'stdout.log'), stdout),
    writeFile(join(directory, 'stderr.log'), stderr),
    writeFile(
      join(directory, 'process.json'),
      JSON.stringify({
        pid: worker.child.pid,
        exitCode: 0,
        cleanup: 'confirmed',
        error: null,
      }) + '\n',
    ),
  ]);
}

async function importOperatorRuntime() {
  const { createRuntime } = await import('../../../src/runtime/context.js');
  const { createOperatorProposer } = await import(
    '../../../src/plugins/proposer-operator/service.js'
  );
  return { createRuntime, createOperatorProposer };
}

type OperatorTestRuntime = ReturnType<typeof importOperatorRuntime>;

let runtime: OperatorTestRuntime | undefined;

/** Use the synthetic worker transport only in Windows orchestration tests. */
export function loadOperatorRuntime(): OperatorTestRuntime {
  return (runtime ??= initializeOperatorRuntime());
}

async function initializeOperatorRuntime(): OperatorTestRuntime {
  if (process.platform !== 'win32') return importOperatorRuntime();
  const workerUrl = new URL(
    '../../../src/plugins/proposer-operator/retrieval-worker.ts',
    import.meta.url,
  ).href;
  let installed = false;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (resolved.url !== workerUrl) return resolved;
      installed = true;
      return nextResolve(import.meta.url, context);
    },
  });
  try {
    const loaded = await importOperatorRuntime();
    if (!installed)
      throw new Error(
        'Load the Operator test runtime before importing it directly',
      );
    return loaded;
  } finally {
    hook.deregister();
  }
}
