#!/usr/bin/env node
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

import { constants } from 'node:os';
import type { Runtime } from '../../runtime/context.js';
import {
  runCommand,
  type CommandContext,
  type CommandOptions,
} from './commands.js';
import {
  releaseCommandRuntime,
  reportCommandFailure,
} from './logging/command.js';
import { runtimeLogger } from './logging/index.js';
import { formatLogError } from './logging/log-text.js';
import {
  createCliSession,
  type CliSession,
  type CommandOutput,
} from './ui/session.js';

async function main(argv: string[]): Promise<number> {
  const controller = new AbortController();
  const { signal } = controller;
  const session: CliSession = createCliSession(signal, (args, defaults) =>
    execute(args, signal, session, defaults),
  );
  const abort = (signal: NodeJS.Signals = 'SIGINT'): void => {
    if (controller.signal.aborted) {
      session.killRenderer();
      process.exit(128 + constants.signals[signal]);
    }
    controller.abort(new Error('Interrupted'));
  };
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  try {
    return await execute(argv, signal, session);
  } finally {
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
    session.dispose();
  }
}

function execute(
  argv: string[],
  signal: AbortSignal,
  session: CliSession,
  defaults?: CommandOptions,
): Promise<number> {
  return session.withOutput(async (output) => {
    let exitCode = 0;
    const context = createCommandContext(signal, output, defaults);
    const report = (error: unknown, prefix = ''): void =>
      output.writeErr(prefix + formatLogError(error) + '\n');
    try {
      const result = await runCommand(argv, context);
      if (result.stdout !== undefined) output.writeOut(result.stdout);
      exitCode = result.exitCode;
    } catch (error) {
      exitCode = reportCommandFailure(error, signal.aborted, report);
    } finally {
      exitCode = await releaseCommandRuntime(context, exitCode, report);
    }
    return exitCode;
  });
}

function createCommandContext(
  signal: AbortSignal,
  output: CommandOutput,
  defaults?: CommandOptions,
): CommandContext {
  let runtime: Runtime | undefined;

  async function openRuntime(pluginDirectories: string[]): Promise<Runtime> {
    runtimeLogger.debug('Opening runtime');
    const { createRuntime } = await import('../../runtime/context.js');
    runtime = await createRuntime({ pluginDirectories });
    runtimeLogger.debug('Runtime ready');
    return runtime;
  }

  async function releaseRuntime(): Promise<void> {
    if (!runtime) return;
    const current = runtime;
    runtime = undefined;
    runtimeLogger.trace('Disposing runtime');
    await current.dispose();
  }

  return {
    ...output,
    signal,
    openRuntime,
    releaseRuntime,
    defaults,
    openShell: defaults ? undefined : output.openShell,
  };
}

process.exitCode = await main(process.argv.slice(2));
