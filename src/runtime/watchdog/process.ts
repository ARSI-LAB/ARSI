import { fork } from 'node:child_process';
import { getLogger, type LogRecord } from '@logtape/logtape';
import type { JsonObject } from '../../contracts/index.js';
import type { WatchdogConfig } from '../../contracts/recipe.js';
import { object, string } from '../../shared/json.js';
import type { RunOptions } from '../manager/index.js';

export interface WorkerRequest {
  rootDirectory: string;
  directory: string;
  pluginDirectories?: readonly string[];
  homeDirectory?: string | false;
  recipePath: string;
  id: string;
  resume: boolean;
  config: WatchdogConfig;
  sourceDigest: string;
  instructions: string;
  reportReused: boolean;
  forwardLogs: boolean;
  incident?: JsonObject;
  settings: string;
}

export interface WorkerExit {
  business: boolean;
  restartWithEnvironment: boolean;
  terminal?: string;
  result?: JsonObject;
  error?: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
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
  let business = false;
  let restartWithEnvironment = false;
  let terminal: string | undefined, error: string | undefined;
  let result: JsonObject | undefined;
  let stderr = '';
  const abort = (): void => {
    if (child.connected) child.send({ type: 'cancel' }, () => {});
    else child.kill('SIGTERM');
    timer ??= setTimeout(() => child.kill('SIGKILL'), 10_000);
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
          case 'restart-with-environment':
            restartWithEnvironment = true;
            break;
          case 'business':
            business = true;
            break;
          case 'terminal':
            terminal = string(msg.status);
            break;
          case 'error':
            error = string(msg.error);
            break;
          case 'result':
            result = object(msg.result);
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
        exitSignal: NodeJS.Signals | null,
      ): void =>
        accept({
          business,
          restartWithEnvironment,
          terminal,
          result,
          error,
          stderr,
          code,
          signal: exitSignal,
        });
      // Normally close drains the final IPC messages and stderr. A descendant
      // may inherit stderr, so a dead worker can delay diagnosis only briefly.
      child.once('close', finish);
      child.once('exit', (code, exitSignal) => {
        process.off('exit', forceStop);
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
  }
}
