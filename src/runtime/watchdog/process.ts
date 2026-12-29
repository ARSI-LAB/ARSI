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

import { fork } from 'node:child_process';
import { getLogger, type LogRecord } from '@logtape/logtape';
import type { JsonObject } from '../../contracts/index.js';
import type { RuntimeOptions } from '../context.js';
import type { WatchdogConfig } from '../../contracts/recipe.js';
import { object, string } from '../../shared/json.js';
import type { RunOptions } from '../manager/index.js';

type WorkerRuntimeOptions = Pick<
  RuntimeOptions,
  'rootDirectory' | 'directory' | 'pluginDirectories' | 'homeDirectory'
>;

const shutdownGraceMs = 10_000;

export interface WorkerRequest {
  native?: RunOptions['native'];
  allowNativeAuthInDocker?: boolean;
  attemptId: string;
  runtime: WorkerRuntimeOptions;
  id: string;
  recipePath: string;
  credentialVariables?: string[];
  config: WatchdogConfig;
  instructions: string;
  replaceStrategy?: string;
  resume: boolean;
  sourceDigest: string;
  reportReused: boolean;
  forwardLogs: boolean;
  incident?: JsonObject;
  settings: string;
}

/** Only decisions that end the worker cross the process boundary. */
export type WorkerResult =
  | { status: 'completed'; result: JsonObject }
  | { status: 'retry'; incidentId: string }
  | { status: 'blocked'; error: string }
  | { status: 'cancelled' };

export interface WorkerCrash {
  status: 'crashed';
  error: string;
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface WorkerExit {
  business: boolean;
  terminal?: string;
  outcome: WorkerResult | WorkerCrash;
}

function readResult(value: unknown): WorkerResult {
  const { status, result, incidentId, error } = object(value);
  switch (status) {
    case 'completed':
      return { status, result: object(result) };
    case 'retry':
      return { status, incidentId: string(incidentId) };
    case 'blocked':
      return { status, error: string(error) };
    case 'cancelled':
      return { status };
    default:
      throw new Error('Invalid Watchdog worker result');
  }
}

/** A fork loads a file even when the SDK host was started with stdin or --eval. */
function workerExecArgv(): string[] {
  if (
    !process.execArgv.some(
      (arg) => arg === '--input-type' || arg.startsWith('--input-type='),
    )
  )
    return process.execArgv; // Preserve Node's native handling of ordinary forks.
  const flags: string[] = [];
  for (let i = 0; i < process.execArgv.length; i++) {
    const arg = process.execArgv[i]!;
    if (
      ['--input-type', '--eval', '--print', '-e', '-p', '-pe'].includes(arg)
    ) {
      i++;
    } else if (!/^--(?:input-type|eval|print)=|^-[ep][^-].*/.test(arg)) {
      flags.push(arg);
    }
  }
  return flags;
}

export async function runWorker(
  request: WorkerRequest,
  signal: AbortSignal,
  onReusedCalls?: RunOptions['onReusedCalls'],
): Promise<WorkerExit> {
  signal.throwIfAborted();
  const url = new URL(
    import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js',
    import.meta.url,
  );
  const child = fork(url, [], {
    execArgv: workerExecArgv(),
    stdio: ['ignore', 'inherit', 'pipe', 'ipc'],
    // The guardian receives foreground interrupts and forwards intentional cancellation via IPC.
    detached: process.platform !== 'win32',
  });
  let timer: NodeJS.Timeout | undefined;
  let drainTimer: NodeJS.Timeout | undefined;
  let handoffTimer: NodeJS.Timeout | undefined;
  let stalled: string | undefined;
  let business = false;
  let terminal: string | undefined;
  let outcome: WorkerResult | undefined;
  let stderr = '';
  const abort = (): void => {
    if (child.connected) child.send({ type: 'cancel' }, () => {});
    else child.kill('SIGTERM');
    timer ??= setTimeout(() => child.kill('SIGKILL'), shutdownGraceMs);
    timer.unref();
  };
  const forceStop = (): void => {
    child.kill('SIGKILL');
  };
  process.once('exit', forceStop);
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await new Promise<WorkerExit>((accept, reject) => {
      child.once('error', reject);
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-8192);
        process.stderr.write(chunk);
      });
      child.on('message', (raw) => {
        if (
          raw &&
          typeof raw === 'object' &&
          'type' in raw &&
          raw.type === 'log' &&
          'record' in raw
        ) {
          const record = raw.record as LogRecord;
          getLogger(record.category).emit(record);
          return;
        }
        const msg = object(raw);
        switch (msg.type) {
          case 'business':
            business = true;
            break;
          case 'handoff': {
            clearTimeout(handoffTimer);
            if (msg.active !== true) break;
            const wait =
              typeof msg.cleanupMs === 'number'
                ? msg.cleanupMs
                : shutdownGraceMs;
            // A blocked JS worker cannot run a timer or process cancellation.
            // Exit, never the deadline itself, releases execution ownership.
            handoffTimer = setTimeout(() => {
              if (child.kill('SIGKILL'))
                stalled =
                  'Strategy handoff did not finish within ' + wait + ' ms';
            }, wait);
            handoffTimer.unref();
            break;
          }
          case 'terminal':
            terminal = string(msg.status);
            break;
          case 'result':
            try {
              outcome = readResult(msg.outcome);
            } catch {
              outcome = {
                status: 'blocked',
                error: 'Invalid Watchdog worker result',
              };
            }
            break;
          case 'reused':
            if (Array.isArray(msg.receipts)) {
              try {
                onReusedCalls?.(msg.receipts.map((row) => object(row)));
              } catch {
                /* Optional display callback. */
              }
            }
            break;
        }
      });
      const finish = (
        code: number | null,
        signal: NodeJS.Signals | null,
      ): void =>
        accept({
          business,
          terminal,
          outcome: (stalled ? undefined : outcome) ?? {
            status: 'crashed',
            code,
            signal,
            error:
              stalled ??
              'ARSI process exited ' +
                (signal ?? code) +
                (stderr ? '\n' + stderr : ''),
          },
        });
      // Normally close drains the final IPC messages and stderr. A descendant
      // may inherit stderr, so a dead worker can delay diagnosis only briefly.
      child.once('close', finish);
      child.once('exit', (code, exitSignal) => {
        process.off('exit', forceStop);
        clearTimeout(handoffTimer);
        drainTimer = setTimeout(() => finish(code, exitSignal), 150);
      });
      child.send(request, (failure) => {
        if (failure && child.connected) abort();
      });
    });
  } finally {
    signal.removeEventListener('abort', abort);
    process.off('exit', forceStop);
    child.stderr?.destroy();
    clearTimeout(timer);
    clearTimeout(drainTimer);
    clearTimeout(handoffTimer);
  }
}
