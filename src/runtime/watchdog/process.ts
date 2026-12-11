import { fork } from 'node:child_process';
import { getLogger, type LogRecord } from '@logtape/logtape';
import type { JsonObject } from '../../contracts/index.js';
import type { RuntimeOptions } from '../context.js';
import type { Registry } from '../registry/index.js';
import type { WatchdogConfig } from '../../contracts/recipe.js';
import { object, string } from '../../shared/json.js';
import type { RunOptions } from '../manager/index.js';

export type WorkerRuntimeOptions = Pick<
  RuntimeOptions,
  'rootDirectory' | 'directory' | 'pluginDirectories' | 'homeDirectory'
>;

export interface WorkerRequest {
  attemptId: string;
  runtime: WorkerRuntimeOptions;
  id: string;
  recipePath: string;
  config: WatchdogConfig;
  instructions: string;
  resume: boolean;
  sourceDigest: string;
  reportReused: boolean;
  forwardLogs: boolean;
  incident?: JsonObject;
  settings: string;
}

/** Snapshot file-backed registrations after startup and recheck them before each run. */
export function createWorkerRuntimeResolver(
  options: RuntimeOptions,
  registry: Registry,
): (() => WorkerRuntimeOptions | undefined) | undefined {
  if (
    options.registry ||
    options.context ||
    options.facts ||
    options.artifacts ||
    options.workspaces
  )
    return undefined;
  const matches = registry.captureRegistrationState();
  const { homeDirectory, pluginDirectories } = options;
  return () => (matches() ? { homeDirectory, pluginDirectories } : undefined);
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
  let business = false;
  let terminal: string | undefined;
  let outcome: WorkerResult | undefined;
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
          case 'business':
            business = true;
            break;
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
          outcome: outcome ?? {
            status: 'crashed',
            code,
            signal,
            error:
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
