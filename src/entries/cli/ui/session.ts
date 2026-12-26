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

import { readFileSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import type { CommandContext, CommandOptions } from '../commands.js';
import { configureCliLogging, formatTerminalLine } from '../logging/index.js';
import {
  startTerminalRenderer,
  type TerminalRenderer,
} from './terminal-renderer.js';

export type CommandOutput = Required<
  Pick<CommandContext, 'dispatch' | 'writeOut' | 'writeErr'>
> &
  Pick<CommandContext, 'openShell' | 'interactive'>;

export interface CliSession {
  withOutput<T>(execute: (output: CommandOutput) => Promise<T>): Promise<T>;
  killRenderer(): void;
  dispose(): void;
}

const summaryStages = new Set([
  'Cancelled',
  'Finished',
  'Usage',
  'Summary',
  'Log',
]);

export function createCliSession(
  signal: AbortSignal,
  run: (argv: string[], options: CommandOptions) => Promise<number>,
): CliSession {
  const tty = {
    stdout: Boolean(process.stdout.isTTY),
    stderr: Boolean(process.stderr.isTTY),
  };
  const ci = process.env.CI?.toLowerCase();
  const interactive =
    Boolean(process.stdin.isTTY && tty.stdout && tty.stderr) &&
    (!ci || ci === '0' || ci === 'false');
  const logging = configureCliLogging(
    interactive,
    tty.stderr ? () => {} : undefined,
  );
  let activeRenderer: TerminalRenderer | undefined;

  async function openShell(options: CommandOptions): Promise<number> {
    const { runInteractive } = await import('./interactive.js');
    return runInteractive({
      options,
      signal,
      version: cliVersion(),
      workspace: process.cwd(),
      run,
    });
  }

  return {
    async withOutput(execute) {
      let renderer: TerminalRenderer | null | undefined;
      let showTasks = false;
      const getRenderer = (): TerminalRenderer | null => {
        if (renderer === undefined) {
          renderer = startTerminalRenderer(tty) ?? null;
          activeRenderer = renderer ?? undefined;
        }
        return renderer;
      };
      const write = (stream: 'stdout' | 'stderr', text: string): void => {
        if (tty[stream]) getRenderer()?.write(stream, text, true);
        else process[stream].write(text);
      };
      const restore = tty.stderr
        ? logging.takeTerminal(
            (record, mode) => {
              const { stage } = record.properties;
              const important =
                record.level === 'error' ||
                record.level === 'fatal' ||
                (typeof stage === 'string' && summaryStages.has(stage));
              getRenderer()?.write(
                'stderr',
                formatTerminalLine(record, mode),
                important,
              );
            },
            (task) => {
              if (showTasks && (task || renderer)) getRenderer()?.setTask(task);
            },
          )
        : undefined;

      try {
        return await execute({
          interactive,
          dispatch(command, options, action, experimentId) {
            showTasks = interactive && !options.quiet;
            return logging.run(options, action, { command, experimentId });
          },
          writeOut: (text) => write('stdout', text),
          writeErr: (text) => write('stderr', text),
          openShell: interactive ? openShell : undefined,
        });
      } finally {
        try {
          await renderer?.finish();
        } finally {
          if (activeRenderer === renderer) activeRenderer = undefined;
          restore?.();
        }
      }
    },
    killRenderer: () => activeRenderer?.kill(),
    dispose: () => logging.dispose(),
  };
}

function cliVersion(): string {
  const path = findPackageJSON(import.meta.url);
  if (!path) return 'unknown';
  const { version }: { version?: unknown } = JSON.parse(
    readFileSync(path, 'utf8'),
  );
  return typeof version === 'string' ? version : 'unknown';
}
