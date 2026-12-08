import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { lock } from 'proper-lockfile';
import { getConfig } from '@logtape/logtape';
import type { FactStore, JsonObject } from '../../contracts/index.js';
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
import { readWatchdogPrompt } from '../loaders/watchdog-prompt.js';
import { parseYaml } from '../loaders/yaml.js';
import { runWorker, type WorkerExit, type WorkerRequest } from './process.js';
import type { Manager, RunOptions } from '../manager/index.js';
import {
  executionLockTiming,
  isExecutionActive,
  isWatchdogActive,
  watchdogLockPath,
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

async function initialSettings(
  directory: string,
  id: string,
  source: string,
  sourceDigest: string,
  resume: boolean,
  incidents: JsonObject[],
): Promise<string> {
  const settingsRoot = join(directory, 'experiments', id, 'watchdog');
  await mkdir(settingsRoot, { recursive: true });
  const lastRepair = incidents
    .slice()
    .reverse()
    .find(
      // Older workers saved settings before validating them. Their replay
      // progress is written only after the Manager admits the business attempt.
      (item) =>
        item.decision === 'retry' &&
        typeof item.settings === 'string' &&
        typeof item.replayProgress === 'string',
    );

  if (
    resume &&
    lastRepair?.sourceDigest === sourceDigest &&
    typeof lastRepair.settings === 'string'
  ) {
    return lastRepair.settings;
  }
  const settings = await mkdtemp(join(settingsRoot, 'initial-'));
  await writeFile(join(settings, 'recipe.yaml'), source, { mode: 0o600 });
  await writeFile(join(settings, 'environment.json'), '{}', {
    mode: 0o600,
  });
  return settings;
}

async function finishAttempt(
  facts: FactStore,
  id: string,
  incident: JsonObject,
  end: WorkerExit,
  cancelled: boolean,
  redact: (text: string) => string,
): Promise<void> {
  incident.outcome = cancelled
    ? 'cancelled'
    : end.result
      ? end.result.status
      : end.business
        ? (end.terminal ?? 'interrupted')
        : 'blocked';
  if (end.error) incident.error = redact(end.error);
  if (end.business && incident.decision === 'retry') {
    // This worker loaded the Recipe under its private environment and, on
    // resume, passed the Manager's definition and checkpoint checks.
    if (typeof incident.candidateSettings === 'string')
      incident.settings = incident.candidateSettings;
    const ids = Array.isArray(incident.interruptedCalls)
      ? incident.interruptedCalls.filter(
          (value): value is string => typeof value === 'string',
        )
      : [];
    incident.replayProgress = (await passedInterruptedCalls(facts, ids).catch(
      () => false,
    ))
      ? 'previous calls succeeded'
      : end.result?.status === 'succeeded'
        ? 'experiment completed'
        : 'unconfirmed';
  }
  incident.finishedAt = new Date().toISOString();
  await saveIncident(facts, id, incident);
}

export async function runWithWatchdog(
  manager: Manager,
  path: string,
  run: RunOptions,
  host: WatchdogHost,
): Promise<JsonObject> {
  const recipePath = resolve(path);
  const began = new Date().toISOString();
  const owner = new AbortController();
  const signal = run.signal
    ? AbortSignal.any([run.signal, owner.signal])
    : owner.signal;
  let source: string, raw: JsonObject, config: WatchdogConfig, id: string;
  let previous: JsonObject | null;
  let release: () => Promise<void>;
  const gate = await acquireResourceGate(manager.directory);
  let handedOff = false;
  const ordinary = (declaration?: JsonObject, resume = run.resume) => {
    handedOff = true;
    return manager.runAttempt(path, { ...run, resume, declaration, gate });
  };
  const clearCancellation = async (experimentId: string) => {
    if (
      (await optionalFact(manager.facts, 'controls', experimentId))?.cancel ===
      true
    )
      await manager.facts.write('controls', experimentId, {
        cancel: false,
        clearedAt: began,
      });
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
    const embedded = host.customServices || run.context !== undefined;
    if (raw.watchdog === false || (raw.watchdog === undefined && embedded)) {
      const declaration = { ...raw, watchdog: false };
      if (
        run.id &&
        (await optionalFact(manager.facts, 'watchdog-startups', run.id)) &&
        !(await optionalFact(manager.facts, 'experiments', run.id))
      ) {
        if (!run.resume)
          throw new Error('Experiment already exists; use --resume');
        if (await isExecutionActive(manager.directory, run.id))
          throw new Error('Experiment execution is active');
        await clearCancellation(run.id);
        return ordinary(declaration, false);
      }
      return ordinary(declaration);
    }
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
    if (await isExecutionActive(manager.directory, id))
      throw new Error('Experiment execution is active');
    previous = await optionalFact(manager.facts, 'experiments', id);
    const startup = await optionalFact(manager.facts, 'watchdog-startups', id);
    if (!run.resume && (previous || startup))
      throw new Error('Experiment already exists; use --resume');
    if (run.resume && !previous && !startup)
      throw new Error('Experiment does not exist');
    const lockPath = watchdogLockPath(manager.directory, id);
    await mkdir(dirname(lockPath), { recursive: true });
    release = await lock(lockPath, {
      realpath: false,
      ...executionLockTiming,
      onCompromised: (error) => owner.abort(error),
    });
    // Cancellation and session admission share the gate. A new operator run
    // consumes the prior session's marker once, never between worker attempts.
    try {
      await clearCancellation(id);
    } catch (error) {
      await release();
      throw error;
    }
  } finally {
    if (!handedOff) await gate.release();
  }
  const redact = redactConfiguration(raw);
  const cancelled = new Error('Experiment cancelled');
  const recordStartup = (status: 'cancelled' | 'unconfirmed') =>
    manager.facts.write('watchdog-startups', id, {
      id,
      recipeId: string(raw.id),
      startedAt: began,
      status,
      ...(status === 'cancelled' && { finishedAt: new Date().toISOString() }),
      recipe: {
        watchdog: { ...config },
        policy: { id: string(object(raw.policy).id) },
      },
    });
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
    const sourceDigest = digest({ recipePath, recipe: raw });
    const request: WorkerRequest = {
      id,
      recipePath,
      config,
      sourceDigest,
      instructions: await readWatchdogPrompt(recipePath, config),
      reportReused: Boolean(run.onReusedCalls),
      forwardLogs: Boolean(getConfig()),
      settings: await initialSettings(
        manager.directory,
        id,
        source,
        sourceDigest,
        Boolean(run.resume),
        incidents,
      ),
      resume: Boolean(run.resume && previous),
      directory: manager.directory,
      rootDirectory: manager.rootDirectory,
      pluginDirectories: host.pluginDirectories,
      homeDirectory: host.homeDirectory,
    };
    // This observes explicit cross-process cancellation only. It never wakes the Agent.
    const observeCancellation = async () => {
      const control = await optionalFact(manager.facts, 'controls', id);
      if (control?.cancel === true) owner.abort(cancelled);
    };
    poll = setInterval(() => {
      void observeCancellation().catch((error) => owner.abort(error));
    }, 500);
    poll.unref();
    const newIncident = (trigger: string, detail: string): JsonObject => ({
      id: 'watchdog-' + randomUUID(),
      trigger,
      detail: redact(detail),
      mode: config.mode,
      sourceDigest,
      at: new Date().toISOString(),
      outcome: 'diagnosing',
    });
    let recovery:
      | { phase: 'diagnose' | 'replay'; incident: JsonObject }
      | undefined;
    for (;;) {
      const observed = recovery?.incident;
      const incident =
        recovery?.phase === 'diagnose' ? recovery.incident : undefined;
      if (incident) {
        incident.interruptedCalls = await interruptedCalls(manager.facts, id);
        await save(incident);
      }
      const historyLength = (await readWatchdog(manager.facts, id)).length;
      let end: WorkerExit;
      try {
        signal.throwIfAborted();
        if (
          (incident?.trigger === 'process-exit' ||
            recovery?.phase === 'replay') &&
          (await isExecutionActive(manager.directory, id))
        ) {
          // A killed worker cannot release its execution lock. Let the normal lock expire.
          await delay(executionLockTiming.stale + 1000, undefined, { signal });
        }
        await observeCancellation();
        signal.throwIfAborted();
        end = await runWorker(
          { ...request, incident },
          signal,
          run.onReusedCalls,
        );
      } catch (error) {
        if (observed) {
          observed.outcome = signal.aborted ? 'cancelled' : 'blocked';
          observed.error = redact(errorText(error));
          observed.finishedAt = new Date().toISOString();
          await save(observed);
        }
        throw error;
      }
      const history = await readWatchdog(manager.facts, id);
      await observeCancellation();
      if (observed) {
        const latest = history.find((item) => item.id === observed.id);
        if (latest) Object.assign(observed, latest);
        if (typeof observed.candidateSettings === 'string')
          request.settings = observed.candidateSettings;
        if (end.restartWithEnvironment && !signal.aborted) {
          recovery = { phase: 'replay', incident: observed };
          continue;
        }
        await finishAttempt(
          manager.facts,
          id,
          observed,
          end,
          signal.aborted,
          redact,
        );
      }
      const live = history.slice(historyLength).at(-1);
      if (
        signal.aborted &&
        live &&
        (live.outcome === 'resuming' || live.outcome === 'diagnosing')
      ) {
        live.outcome = 'cancelled';
        live.finishedAt = new Date().toISOString();
        await save(live);
      }
      signal.throwIfAborted();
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
        if (typeof live.candidateSettings === 'string')
          request.settings = live.candidateSettings;
        request.resume = true;
        recovery = { phase: 'replay', incident: live };
        continue;
      }
      if (end.result) return end.result;
      if (end.terminal === 'cancelled') throw new Error('Experiment cancelled');
      const failure =
        end.error ??
        'ARSI process exited ' +
          (end.signal ?? end.code) +
          (end.stderr ? '\n' + end.stderr : '');
      if (
        end.terminal !== 'failed' &&
        (end.error || (observed && !end.business))
      )
        throw new Error(failure);
      const saved = await optionalFact(manager.facts, 'experiments', id);
      if (saved?.status === 'succeeded' || saved?.status === 'degraded')
        return saved;
      // A resumed worker can die before it replaces the preceding cancelled record.
      if (
        saved?.status === 'cancelled' &&
        (previous?.status !== 'cancelled' ||
          saved.finishedAt !== previous.finishedAt)
      )
        throw new Error('Experiment cancelled');
      request.resume = Boolean(saved);
      if (!saved) await recordStartup('unconfirmed');
      const interrupted = newIncident(
        end.terminal === 'failed' ? 'experiment-failed' : 'process-exit',
        failure,
      );
      interrupted.exitCode = end.code;
      interrupted.exitSignal = end.signal;
      recovery = { phase: 'diagnose', incident: interrupted };
    }
  } catch (error) {
    if (
      !previous &&
      signal.aborted &&
      (!owner.signal.aborted || owner.signal.reason === cancelled) &&
      !(await optionalFact(manager.facts, 'experiments', id))
    )
      await recordStartup('cancelled');
    throw error;
  } finally {
    clearInterval(poll);
    await release();
  }
}
