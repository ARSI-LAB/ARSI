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
      runtime: {
        directory: manager.directory,
        rootDirectory: manager.rootDirectory,
        pluginDirectories: host.pluginDirectories,
        homeDirectory: host.homeDirectory,
      },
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
    let recovery: JsonObject | undefined;
    for (;;) {
      const incident =
        recovery?.outcome === 'diagnosing' ? recovery : undefined;
      let end: WorkerExit;
      try {
        signal.throwIfAborted();
        if (
          (incident?.trigger === 'process-exit' ||
            recovery?.outcome === 'resuming') &&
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
        if (recovery) {
          recovery.outcome = signal.aborted ? 'cancelled' : 'blocked';
          recovery.error = redact(errorText(error));
          recovery.finishedAt = new Date().toISOString();
          await save(recovery);
        }
        throw error;
      }
      const history = await readWatchdog(manager.facts, id);
      await observeCancellation();
      // During a fork only its worker writes incidents. A new tail belongs to
      // a live event, while a recovery decision updates its existing record.
      const previousId = recovery?.id ?? incidents.at(-1)?.id;
      const latest = history.at(-1);
      const live = latest?.id !== previousId ? latest : undefined;
      if (recovery)
        recovery = history.find((row) => row.id === previousId) ?? recovery;
      const settings = live?.candidateSettings ?? recovery?.candidateSettings;
      if (typeof settings === 'string') request.settings = settings;
      if (recovery && (!end.restartWithEnvironment || signal.aborted)) {
        await finishAttempt(
          manager.facts,
          id,
          recovery,
          end,
          signal.aborted,
          redact,
        );
      }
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
      const next = end.restartWithEnvironment ? recovery : live;
      if (next && next.outcome !== 'continued') {
        if (next.outcome !== 'resuming' || next.decision !== 'retry') {
          if (next.outcome === 'diagnosing') {
            next.outcome = 'blocked';
            next.error = 'Watchdog diagnosis was interrupted before a decision';
            next.finishedAt = new Date().toISOString();
            await save(next);
          }
          throw new Error(
            String(next.error ?? 'Watchdog blocked: ' + next.reason),
          );
        }
        if (live) request.resume = true;
        recovery = next;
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
        (end.error || (recovery && !end.business))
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
      recovery = {
        id: 'watchdog-' + randomUUID(),
        mode: config.mode,
        sourceDigest,
        at: new Date().toISOString(),
        outcome: 'diagnosing',
        trigger:
          end.terminal === 'failed' ? 'experiment-failed' : 'process-exit',
        detail: redact(failure),
        exitCode: end.code,
        exitSignal: end.signal,
        interruptedCalls: await interruptedCalls(manager.facts, id),
      };
      await save(recovery);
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
