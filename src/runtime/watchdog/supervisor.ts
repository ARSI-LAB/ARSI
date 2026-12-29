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

import {
  lockedCredentials,
  recipeCredentials,
} from '../loaders/recipe-credentials.js';
import { shorthandIdentity } from '../loaders/greedy-recipe.js';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { lock } from 'proper-lockfile';
import { getConfig } from '@logtape/logtape';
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
import { StrategyHead } from '../policy/strategy-head.js';
import { assertDefinitionLock } from '../manager/definition-lock.js';
import { acquireResourceGate } from '../evolution/exclusion.js';
import { readWatchdogPrompt } from '../loaders/watchdog-prompt.js';
import { parseYaml } from '../../shared/yaml.js';

import { runWorker, type WorkerExit, type WorkerRequest } from './process.js';
import type {
  Manager,
  RunOptions,
  RunSession,
  AttemptOptions,
} from '../manager/index.js';
import {
  executionLockTiming,
  isExecutionActive,
  isWatchdogActive,
  watchdogLockPath,
} from '../manager/execution-lock.js';
import { safeId } from '../storage/index.js';
import {
  interruptedCalls,
  settleAttempt,
  readWatchdog,
  saveIncident,
} from './records.js';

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

export async function runWithWatchdog(
  manager: Manager,
  path: string,
  run: RunOptions,
  session: RunSession,
  execute: (options: AttemptOptions) => Promise<JsonObject>,
): Promise<JsonObject> {
  let recipePath = resolve(path);
  let savedDefinition: JsonObject | undefined;
  const began = new Date().toISOString();
  const owner = session.controller;
  let supervisionFailed = false;
  const failSupervision = (error: unknown) => {
    supervisionFailed = true;
    owner.abort(error);
  };
  const signal = run.signal
    ? AbortSignal.any([run.signal, owner.signal])
    : owner.signal;
  let source: string, raw: JsonObject, config: WatchdogConfig, id: string;
  let protectedNames: Set<string> | undefined;
  let shorthand: ReturnType<typeof shorthandIdentity>;
  let previous: JsonObject | null;
  let release: () => Promise<void>;
  const gate = await acquireResourceGate(manager.directory);
  let handedOff = false;
  const ordinary = (declaration?: JsonObject, resume = run.resume) => {
    handedOff = true;
    return execute({ ...run, resume, declaration, gate });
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
    if (run.replaceStrategy && !run.resume)
      throw new Error('Replacing a Strategy requires --resume');
    if (run.resume && run.id) {
      const definition = await optionalFact(
        manager.facts,
        'definitions',
        run.id,
      );
      if (definition) {
        assertDefinitionLock(definition);
        savedDefinition = definition;
      }
      const record = await optionalFact(manager.facts, 'experiments', run.id);
      if (record?.status === 'succeeded' || record?.status === 'degraded')
        return ordinary();
    }
    let supplied: string | undefined;
    if (!path && !savedDefinition)
      throw new Error(
        'No saved experiment definition. Supply a Recipe to retry initialization.',
      );
    if (path) {
      try {
        supplied = await readFile(recipePath, 'utf8');
      } catch (error) {
        if (
          !savedDefinition ||
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'ENOENT'
          )
        )
          throw error;
      }
    }
    if (savedDefinition) recipePath = string(savedDefinition.recipeSourcePath);
    source = supplied ?? JSON.stringify(savedDefinition!.recipe);
    raw = parseYaml(source, recipePath);
    protectedNames = savedDefinition
      ? lockedCredentials(savedDefinition)
      : await recipeCredentials(raw, recipePath);
    // Keep comments and unused source text out of Harness recovery snapshots.
    if (protectedNames) source = JSON.stringify(raw, null, 2);
    const watchdog = savedDefinition
      ? object(savedDefinition.recipe).watchdog
      : raw.watchdog;
    if (watchdog === false) {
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
        return ordinary(raw, false);
      }
      return ordinary(raw);
    }
    // Worker requests carry file paths and plugin directories, not host callbacks.
    if (
      manager.options.facts ||
      manager.options.artifactsFor ||
      manager.options.workspacesFor
    )
      throw new Error(
        'Custom facts, artifactsFor or workspacesFor requires watchdog: false to run in the host process',
      );
    config = parseConfig<WatchdogConfig>(
      watchdogConfigSchema,
      watchdog === undefined ? defaultWatchdogConfig : watchdog,
      'recipe.watchdog',
    );
    if (run.resume && !run.id)
      throw new Error('Resume requires an experiment id');
    shorthand = shorthandIdentity(raw);
    id = safeId(
      run.id ??
        (shorthand?.id ?? string(raw.id)) + '-' + randomUUID().slice(0, 8),
    );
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
      onCompromised: failSupervision,
    });
    // Cancellation and session admission share the gate. A new operator run
    // consumes the prior session's marker once, never between worker attempts.
    try {
      await clearCancellation(id);
      session.id = id;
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
      recipeId: shorthand?.id ?? string(raw.id),
      startedAt: began,
      status,
      ...(status === 'cancelled' && { finishedAt: new Date().toISOString() }),
      recipe: {
        watchdog: { ...config },
        policy: shorthand
          ? { id: shorthand.policy }
          : object(raw.policy).path !== undefined
            ? { path: string(object(raw.policy).path) }
            : { id: string(object(raw.policy).id) },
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
    const request: Omit<WorkerRequest, 'attemptId'> = {
      ...(run.native ? { native: run.native } : {}),
      ...(run.replaceStrategy
        ? { replaceStrategy: resolve(run.replaceStrategy) }
        : {}),
      allowNativeAuthInDocker: run.allowNativeAuthInDocker === true,
      id,
      recipePath,
      config,
      sourceDigest,
      ...(protectedNames && {
        credentialVariables: [...protectedNames].sort(),
      }),
      instructions:
        typeof savedDefinition?.watchdogInstructions === 'string'
          ? savedDefinition.watchdogInstructions
          : await readWatchdogPrompt(recipePath, config),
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
        homeDirectory: manager.options.homeDirectory,
        pluginDirectories: manager.options.pluginDirectories,
        directory: manager.directory,
        rootDirectory: manager.rootDirectory,
      },
    };
    // This observes explicit cross-process cancellation only. It never wakes the Agent.
    const observeCancellation = async () => {
      const control = await optionalFact(manager.facts, 'controls', id);
      if (control?.cancel === true) owner.abort(cancelled);
    };
    poll = setInterval(() => {
      void observeCancellation().catch(failSupervision);
    }, 500);
    poll.unref();
    let replay: JsonObject | undefined;
    for (;;) {
      const attempt = { ...request, attemptId: randomUUID() };
      const recovery = request.incident ?? replay;
      let end: WorkerExit;
      try {
        signal.throwIfAborted();
        if (recovery && (await isExecutionActive(manager.directory, id))) {
          // A killed worker cannot release its execution lock. Let the normal lock expire.
          await delay(executionLockTiming.stale + 1000, undefined, { signal });
        }
        await observeCancellation();
        signal.throwIfAborted();
        end = await runWorker(attempt, signal, run.onReusedCalls);
      } catch (error) {
        if (recovery) {
          recovery.outcome = signal.aborted ? 'cancelled' : 'blocked';
          recovery.error = redact(errorText(error));
          recovery.finishedAt = new Date().toISOString();
          await save(recovery);
        }
        throw error;
      }
      await observeCancellation();
      const outcome = await settleAttempt(
        manager.facts,
        attempt,
        replay,
        end,
        signal,
        redact,
      );
      signal.throwIfAborted();
      switch (outcome.status) {
        case 'completed':
          return outcome.result;
        case 'blocked':
          throw new Error(outcome.error);
        case 'cancelled':
          throw cancelled;
        case 'retry':
          // The supervisor has joined the former worker before changing execution ownership.
          if (outcome.incident.decision === 'rollback') {
            const head = await StrategyHead.open(manager.records(id), id);
            if (
              !head.previous ||
              head.previous.revision !== outcome.incident.rollbackRevision
            )
              throw new Error('Previous checkpoint changed before rollback');
            await head.rollback();
          }
          delete request.replaceStrategy;
          request.settings = outcome.settings;
          request.resume = request.resume || end.business;
          request.incident = undefined;
          replay = outcome.incident;
          continue;
        case 'crashed':
          // A failed recovery worker cannot diagnose its own startup failure.
          if (recovery && !end.business) throw new Error(outcome.error);
          request.settings = outcome.settings;
          break;
      }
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
      replay = undefined;
      request.incident = {
        id: 'watchdog-' + randomUUID(),
        mode: config.mode,
        sourceDigest,
        at: new Date().toISOString(),
        outcome: 'diagnosing',
        trigger:
          end.terminal === 'failed' ? 'experiment-failed' : 'process-exit',
        detail: redact(outcome.error),
        exitCode: outcome.code,
        exitSignal: outcome.signal,
        interruptedCalls: await interruptedCalls(manager.facts, id),
      };
      await save(request.incident);
    }
  } catch (error) {
    if (
      !previous &&
      signal.aborted &&
      !supervisionFailed &&
      !(await optionalFact(manager.facts, 'experiments', id))
    )
      await recordStartup('cancelled');
    throw error;
  } finally {
    clearInterval(poll);
    await release();
  }
}
