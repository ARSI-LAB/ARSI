import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { lock, check } from 'proper-lockfile';
import { getConfig, getLogger, type LogRecord } from '@logtape/logtape';
import type { JsonObject } from '../../contracts/index.js';
import {
  defaultWatchdogConfig,
  watchdogConfigSchema,
  type WatchdogConfig,
} from '../../contracts/recipe.js';
import { errorText, redactConfiguration } from '../../shared/errors.js';
import { digest, object, string } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { parseConfig } from '../../shared/schema.js';
import { acquireResourceGate } from '../evolution/exclusion.js';
import { parseYaml } from '../loaders/yaml.js';
import type { Manager, RunOptions } from '../manager/index.js';
import {
  executionLockTiming,
  isExecutionActive,
} from '../manager/execution-lock.js';
import { safeId } from '../storage/index.js';
import {
  interruptedCalls,
  passedInterruptedCalls,
  readWatchdog,
  saveIncident,
} from './records.js';

export interface WatchdogHost {
  pluginDirectories?: readonly string[];
  homeDirectory?: string | false;
  customServices: boolean;
}
export function isWatchdogActive(
  directory: string,
  id: string,
): Promise<boolean> {
  return check(join(directory, 'watchdogs', safeId(id)), {
    realpath: false,
    stale: executionLockTiming.stale,
  });
}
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
  settings?: string;
}

interface Exit {
  business: boolean;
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

async function worker(
  request: WorkerRequest,
  signal: AbortSignal,
  onReusedCalls?: RunOptions['onReusedCalls'],
): Promise<Exit> {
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
  let business = false;
  let terminal: string | undefined, error: string | undefined;
  let result: JsonObject | undefined;
  let stderr = '';
  const abort = (): void => {
    if (child.connected) child.send({ type: 'cancel' }, () => {});
    else child.kill('SIGTERM');
    timer ??= setTimeout(() => child.kill('SIGKILL'), 10_000);
    timer.unref();
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await new Promise<Exit>((accept, reject) => {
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
      child.once('close', (code, exitSignal) =>
        accept({
          business,
          terminal,
          result,
          error,
          stderr,
          code,
          signal: exitSignal,
        }),
      );
      child.send(request, (failure) => {
        if (failure && child.connected) abort();
      });
    });
  } finally {
    signal.removeEventListener('abort', abort);
    clearTimeout(timer);
  }
}

export async function runWithWatchdog(
  manager: Manager,
  path: string,
  run: RunOptions,
  host: WatchdogHost,
): Promise<JsonObject> {
  const recipePath = resolve(path);
  const owner = new AbortController();
  const signal = run.signal
    ? AbortSignal.any([run.signal, owner.signal])
    : owner.signal;
  let source: string, raw: JsonObject, config: WatchdogConfig, id: string;
  let release: () => Promise<void>;
  const gate = await acquireResourceGate(manager.directory);
  let handedOff = false;
  const ordinary = (declaration?: JsonObject) => {
    handedOff = true;
    return manager.runAttempt(path, { ...run, declaration, gate });
  };
  try {
    if (run.id && (await isWatchdogActive(manager.directory, run.id)))
      throw new Error('Experiment execution is active');
    if (run.resume && run.id) {
      const record = await optionalFact(manager.facts, 'experiments', run.id);
      if (record?.status === 'succeeded' || record?.status === 'degraded')
        return ordinary();
    }
    source = await readFile(recipePath, 'utf8');
    raw = parseYaml(source, recipePath);
    if (raw.watchdog === false) return ordinary(raw);
    const embedded = host.customServices || run.context !== undefined;
    if (raw.watchdog === undefined && embedded)
      return ordinary({ ...raw, watchdog: false });
    config = parseConfig<WatchdogConfig>(
      watchdogConfigSchema,
      raw.watchdog === undefined ? defaultWatchdogConfig : raw.watchdog,
      'recipe.watchdog',
    );
    if (embedded)
      throw new Error(
        'Watchdog requires file-backed runtime services; load extensions with pluginDirectories',
      );
    if (run.resume && !run.id)
      throw new Error('Resume requires an experiment id');
    id = safeId(run.id ?? string(raw.id) + '-' + randomUUID().slice(0, 8));
    const directory = join(manager.directory, 'watchdogs');
    await mkdir(directory, { recursive: true });
    release = await lock(join(directory, id), {
      realpath: false,
      ...executionLockTiming,
      onCompromised: (error) => owner.abort(error),
    });
  } finally {
    if (!handedOff) await gate.release();
  }
  const began = new Date().toISOString();
  const redact = redactConfiguration(raw);
  try {
    run.onLogRedactor?.(redact);
  } catch {
    /* Optional display callback. */
  }
  let poll: NodeJS.Timeout | undefined;
  try {
    signal.throwIfAborted();
    const incidents = await readWatchdog(manager.facts, id);
    const save = (item: JsonObject) => saveIncident(manager.facts, id, item);
    const previous = await optionalFact(manager.facts, 'experiments', id);
    const startup = await optionalFact(manager.facts, 'watchdog-startups', id);
    if (!run.resume && (previous || startup))
      throw new Error('Experiment already exists; use --resume');
    if (run.resume && !previous && !startup)
      throw new Error('Experiment does not exist');
    if (await isExecutionActive(manager.directory, id))
      throw new Error('Experiment execution is active');
    const settingsRoot = join(manager.directory, 'experiments', id, 'watchdog');
    await mkdir(settingsRoot, { recursive: true });
    const sourceDigest = digest({ recipePath, recipe: raw });
    const lastRepair = incidents
      .slice()
      .reverse()
      .find(
        (item) =>
          item.decision === 'retry' && typeof item.settings === 'string',
      );
    let settings: string;
    if (
      run.resume &&
      lastRepair?.sourceDigest === sourceDigest &&
      typeof lastRepair.settings === 'string'
    ) {
      settings = lastRepair.settings;
    } else {
      settings = await mkdtemp(join(settingsRoot, 'initial-'));
      await writeFile(join(settings, 'recipe.yaml'), source, { mode: 0o600 });
      await writeFile(join(settings, 'environment.json'), '{}', {
        mode: 0o600,
      });
    }
    const request: WorkerRequest = {
      id,
      recipePath,
      config,
      sourceDigest,
      instructions: config.promptFile
        ? await readFile(
            resolve(dirname(recipePath), config.promptFile),
            'utf8',
          )
        : '',
      reportReused: Boolean(run.onReusedCalls),
      forwardLogs: Boolean(getConfig()),
      settings,
      resume: Boolean(run.resume && previous),
      directory: manager.directory,
      rootDirectory: manager.rootDirectory,
      pluginDirectories: host.pluginDirectories,
      homeDirectory: host.homeDirectory,
    };
    // This observes explicit cross-process cancellation only. It never wakes the Agent.
    poll = setInterval(() => {
      void optionalFact(manager.facts, 'controls', id)
        .then((control) => {
          if (
            control?.cancel === true &&
            typeof control.requestedAt === 'string' &&
            control.requestedAt >= began
          )
            owner.abort(new Error('Experiment cancelled'));
        })
        .catch((error) => owner.abort(error));
    }, 500);
    poll.unref();
    let incident: JsonObject | undefined;
    const newIncident = (trigger: string, detail: string): JsonObject => ({
      id: 'watchdog-' + randomUUID(),
      trigger,
      detail: redact(detail),
      mode: config.mode,
      sourceDigest,
      at: new Date().toISOString(),
      outcome: 'diagnosing',
    });
    if (previous?.status === 'failed' || previous?.status === 'running') {
      incident = newIncident(
        previous.status === 'failed' ? 'experiment-failed' : 'process-exit',
        String(previous.error ?? 'Previous execution has no terminal record'),
      );
    } else if (!previous && startup) {
      incident = newIncident(
        'process-exit',
        'Previous ARSI process exited before initializing the experiment',
      );
    }
    let replay: JsonObject | undefined;
    for (;;) {
      signal.throwIfAborted();
      const interrupted = incident
        ? await interruptedCalls(manager.facts, id).catch(() => [])
        : [];
      if (incident) {
        incident.interruptedCalls = interrupted;
        await save(incident);
      }
      const observed = replay ?? incident;
      const historyLength = (await readWatchdog(manager.facts, id)).length;
      let end: Exit;
      try {
        if (
          (incident?.trigger === 'process-exit' || replay) &&
          (await isExecutionActive(manager.directory, id))
        ) {
          // A killed worker cannot release its execution lock. Let the normal lock expire.
          await delay(executionLockTiming.stale + 1000, undefined, { signal });
        }
        end = await worker({ ...request, incident }, signal, run.onReusedCalls);
      } catch (error) {
        if (observed) {
          observed.outcome = signal.aborted ? 'cancelled' : 'blocked';
          observed.error = redact(errorText(error));
          await save(observed);
        }
        throw error;
      }
      const history = await readWatchdog(manager.facts, id);
      if (observed) {
        const latest = history.find((item) => item.id === observed.id);
        if (latest) Object.assign(observed, latest);
        if (typeof observed.settings === 'string')
          request.settings = observed.settings;
        observed.outcome = signal.aborted
          ? 'cancelled'
          : end.result
            ? end.result.status
            : end.business
              ? (end.terminal ?? 'interrupted')
              : 'blocked';
        if (end.error) observed.error = redact(end.error);
        if (end.business && observed.decision === 'retry') {
          const ids = Array.isArray(observed.interruptedCalls)
            ? observed.interruptedCalls.filter(
                (value): value is string => typeof value === 'string',
              )
            : [];
          observed.replayProgress = (await passedInterruptedCalls(
            manager.facts,
            ids,
          ).catch(() => false))
            ? 'previous calls succeeded'
            : end.result?.status === 'succeeded'
              ? 'experiment completed'
              : 'unconfirmed';
        }
        observed.finishedAt = new Date().toISOString();
        await save(observed);
      }
      signal.throwIfAborted();
      const live = history.slice(historyLength).at(-1);
      if (live && live.outcome !== 'continued') {
        if (live.outcome !== 'resuming' || live.decision !== 'retry') {
          if (live.outcome === 'diagnosing') {
            live.outcome = 'blocked';
            live.error = 'Watchdog diagnosis was interrupted before a decision';
            live.finishedAt = new Date().toISOString();
            await save(live);
          }
          throw new Error(
            String(live.error ?? 'Watchdog blocked: ' + live.reason),
          );
        }
        if (typeof live.settings === 'string') request.settings = live.settings;
        request.resume = true;
        replay = live;
        incident = undefined;
        continue;
      }
      replay = undefined;
      if (end.result) return end.result;
      if (end.terminal === 'cancelled') throw new Error('Experiment cancelled');
      const failure =
        end.error ??
        'ARSI process exited ' +
          (end.signal ?? end.code) +
          (end.stderr ? '\n' + end.stderr : '');
      if (
        end.terminal !== 'failed' &&
        (end.error || (incident && !end.business))
      )
        throw new Error(failure);
      const saved = await optionalFact(manager.facts, 'experiments', id);
      if (saved?.status === 'succeeded' || saved?.status === 'degraded')
        return saved;
      if (saved?.status === 'cancelled')
        throw new Error('Experiment cancelled');
      request.resume = Boolean(saved);
      if (!saved) {
        // A startup crash has no business record to display or resume. Keep its
        // observation separate so the normal fresh-run identity check still works.
        await manager.facts.write('watchdog-startups', id, {
          id,
          recipeId: string(raw.id),
          startedAt: began,
          status: 'unconfirmed',
          recipe: {
            watchdog: { mode: config.mode },
            policy: { id: string(object(raw.policy).id) },
          },
        });
      }
      incident = newIncident(
        end.terminal === 'failed' ? 'experiment-failed' : 'process-exit',
        failure,
      );
      incident.exitCode = end.code;
      incident.exitSignal = end.signal;
    }
  } finally {
    clearInterval(poll);
    await release();
  }
}
