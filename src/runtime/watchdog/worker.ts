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

import { StrategyHead } from '../policy/strategy-head.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { configureSync } from '@logtape/logtape';
import { createRuntime } from '../context.js';
import { registerWorkerWatchdog } from '../builtins.js';
import { workerAttempt } from '../manager/index.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { errorText, redactConfiguration } from '../../shared/errors.js';
import { string } from '../../shared/json.js';
import { readYaml } from '../../shared/yaml.js';
import {
  interruptedAttempts,
  interruptedCalls,
  saveIncident,
} from './records.js';
import { WatchdogDispatch } from './live.js';
import { ExperimentBudgetExceeded } from '../manager/budget.js';
import { diagnose, loadEnvironment } from './recovery.js';
import type { WorkerRequest, WorkerResult } from './process.js';
import type { JsonObject } from '../../contracts/json.js';

// Unwind the current business call and release its resources before requesting replay.
class Retry extends Error {
  constructor(
    readonly incidentId: string,
    reason: string,
  ) {
    super('Watchdog retry: ' + reason);
  }
}

const controller = new AbortController();
const stop = () =>
  controller.abort(new Error('Watchdog execution interrupted'));
process.once('disconnect', stop);
const send = (value: JsonObject): Promise<void> =>
  new Promise((resolve, reject) => {
    if (!process.connected || !process.send)
      return reject(new Error('Watchdog supervisor disconnected'));
    process.send(value, undefined, undefined, (error: Error | null) =>
      error ? reject(error) : resolve(),
    );
  });
const notify = (value: JsonObject): void => void send(value).catch(stop);

process.once('message', async (request: WorkerRequest) => {
  process.on('message', (message) => {
    if (
      message &&
      typeof message === 'object' &&
      'type' in message &&
      message.type === 'cancel'
    )
      stop();
  });
  let terminal: string | undefined;
  let outcome: WorkerResult;
  let redact = redactConfiguration();
  const addRedactor = (next: (message: string) => string) => {
    const previous = redact;
    redact = (message) => next(previous(message));
  };
  try {
    if (request.forwardLogs) {
      configureSync({
        contextLocalStorage: new AsyncLocalStorage(),
        sinks: {
          parent(record) {
            if (!process.connected) return;
            // Preserve structured CLI progress and file logging across the process boundary.
            const safe = JSON.stringify(record, (_key, value) =>
              value instanceof Error
                ? redact(errorText(value))
                : typeof value === 'string'
                  ? redact(value)
                  : value,
            );
            notify({ type: 'log', record: JSON.parse(safe) });
          },
        },
        loggers: [
          { category: ['arsi'], lowestLevel: 'trace', sinks: ['parent'] },
          { category: ['logtape', 'meta'], lowestLevel: null },
        ],
      });
    }
    let settings = request.settings;
    const environment = await loadEnvironment(settings, request);
    Object.assign(process.env, environment);
    redact = redactConfiguration({
      recipe: await readYaml(join(settings, 'recipe.yaml')),
      env: environment,
    });
    const runtime = await createRuntime(request.runtime);
    const checkCancellation = async (signal: AbortSignal) => {
      signal.throwIfAborted();
      const control = await optionalFact(
        runtime.manager.facts,
        'controls',
        request.id,
      );
      if (control?.cancel === true) throw new Error('Experiment cancelled');
      signal.throwIfAborted();
    };
    const persist = (incident: JsonObject) =>
      saveIncident(runtime.manager.facts, request.id, incident);
    const inspect = async (
      incident: JsonObject,
      signal: AbortSignal,
    ): Promise<string> => {
      const report = await diagnose(
        runtime.manager,
        { ...request, settings, incident },
        signal,
      );
      signal.throwIfAborted();
      const next = report.candidateSettings;
      if (typeof next === 'string') {
        addRedactor(
          redactConfiguration({
            recipe: await readYaml(join(next, 'recipe.yaml')),
            env: await loadEnvironment(next, request),
          }),
        );
      }
      if (report.decision === 'rollback') {
        const head = await StrategyHead.open(
          runtime.manager.records(request.id),
          request.id,
        );
        if (!head.previous)
          throw new Error('Rollback requires a previous Strategy checkpoint');
        report.rollbackRevision = head.previous.revision;
      }
      const decision =
        report.decision === 'rollback'
          ? 'retry'
          : ['pause', 'stop'].includes(string(report.decision))
            ? 'blocked'
            : string(report.decision);
      report.reason = redact(string(report.reason));
      for (const key of ['actions', 'evidence']) {
        if (Array.isArray(report[key]))
          report[key] = report[key].map((value) => redact(string(value)));
      }
      if (decision === 'retry') {
        if (incident.trigger === 'task-failed') {
          Object.assign(incident, report);
          throw new Error(
            'Cannot retry a committed task result. Continue or block recovery.',
          );
        }
        incident.interruptedAttempts = await interruptedAttempts(
          runtime.manager.records(request.id),
          Array.isArray(incident.interruptedCalls)
            ? incident.interruptedCalls.map((id) => string(id))
            : [],
        );
      }
      if (decision === 'continue' && incident.canContinue !== true)
        throw new Error('Watchdog cannot continue a failed experiment');
      signal.throwIfAborted();
      Object.assign(incident, report, {
        outcome:
          decision === 'retry'
            ? 'resuming'
            : decision === 'continue'
              ? 'continued'
              : 'blocked',
        ...(decision !== 'retry' && { finishedAt: new Date().toISOString() }),
      });
      await persist(incident);
      if (typeof next === 'string') settings = next;
      return decision;
    };
    const dispatch = new WatchdogDispatch(
      async (evidence, canContinue, signal) => {
        signal.throwIfAborted();
        const incident: JsonObject = {
          ...evidence,
          attemptId: request.attemptId,
          id: 'watchdog-' + randomUUID(),
          at: new Date().toISOString(),
          mode: request.config.mode,
          sourceDigest: request.sourceDigest,
          canContinue,
          outcome: 'diagnosing',
        };
        incident.detail = redact(string(incident.detail));
        if (incident.trigger === 'experiment-failed')
          incident.interruptedCalls = await interruptedCalls(
            runtime.manager.facts,
            request.id,
          );
        await persist(incident);
        let decision: string;
        try {
          decision = await inspect(incident, signal);
        } catch (error) {
          // The live signal includes the experiment deadline. The supervisor
          // signal remains usable for a repair after business has stopped.
          const reason: unknown = signal.reason;
          const budget =
            canContinue && !controller.signal.aborted
              ? reason instanceof ExperimentBudgetExceeded
                ? reason
                : reason instanceof DOMException &&
                    reason.name === 'TimeoutError'
                  ? new ExperimentBudgetExceeded('elapsedWallMs')
                  : undefined
              : undefined;
          incident.error = redact(errorText(budget ?? error));
          incident.outcome = budget
            ? 'interrupted'
            : signal.aborted
              ? 'cancelled'
              : 'blocked';
          if (budget) {
            incident.stopReason = 'budget-exhausted';
            incident.budgetMetric = budget.metric;
          }
          incident.finishedAt = new Date().toISOString();
          await persist(incident);
          throw budget ?? error;
        }
        if (decision === 'retry')
          throw new Retry(string(incident.id), string(incident.reason));
        if (decision === 'blocked')
          throw new Error('Watchdog blocked: ' + string(incident.reason));
      },
    );
    let result: JsonObject;
    try {
      await registerWorkerWatchdog(runtime.registry);
      result = await runtime.manager.run(request.recipePath, {
        ...(request.native ? { native: request.native } : {}),
        allowNativeAuthInDocker: request.allowNativeAuthInDocker === true,
        id: request.id,
        resume: request.resume,
        replaceStrategy: request.replaceStrategy,
        signal: controller.signal,
        onLogRedactor: addRedactor,
        ...(request.reportReused && {
          onReusedCalls: (receipts: JsonObject[]) =>
            notify({ type: 'reused', receipts }),
        }),
        [workerAttempt]: {
          dispatch,
          instructions: request.instructions,
          async prepare(signal) {
            // Cover cancellation during startup or diagnosis before the next IPC update.
            await checkCancellation(signal);
            if (request.incident) {
              const decision = await inspect(request.incident, signal);
              if (decision !== 'retry')
                throw new Error(
                  'Watchdog blocked: ' + string(request.incident.reason),
                );
              // Reload the environment captured at registration.
              if (
                Array.isArray(request.incident.changedFields) &&
                request.incident.changedFields.some(
                  (field) =>
                    typeof field === 'string' &&
                    field.startsWith('environment.'),
                )
              )
                throw new Retry(
                  string(request.incident.id),
                  string(request.incident.reason),
                );
            }
            const declaration = await readYaml(join(settings, 'recipe.yaml'));
            await checkCancellation(signal);
            return declaration;
          },
          business() {
            notify({ type: 'business' });
          },
          handoff(active, cleanupMs) {
            return send({
              type: 'handoff',
              active,
              ...(cleanupMs !== undefined && { cleanupMs }),
            });
          },
          terminal(status) {
            terminal = status;
            notify({ type: 'terminal', status });
          },
        },
      });
    } catch (error) {
      // A fatal call can cancel the business signal before its next admission.
      // Inspect it after cleanup, while this worker and its runtime still exist.
      if (terminal === 'failed' && !controller.signal.aborted) {
        const record = await runtime.manager.get(request.id);
        await dispatch.failed(
          errorText(error),
          controller.signal,
          record.stopReason === 'budget-exhausted' &&
            typeof record.budgetMetric === 'string'
            ? record.budgetMetric
            : undefined,
        );
      }
      throw error;
    } finally {
      await runtime.dispose();
    }
    outcome = { status: 'completed', result };
  } catch (error) {
    if (error instanceof Retry) {
      // Report the committed decision even if cancellation won during cleanup.
      outcome = { status: 'retry', incidentId: error.incidentId };
    } else if (controller.signal.aborted || terminal === 'cancelled') {
      outcome = { status: 'cancelled' };
    } else {
      process.exitCode = 1;
      outcome = { status: 'blocked', error: redact(errorText(error)) };
    }
  }
  if (process.connected) {
    await send({ type: 'result', outcome }).catch(stop);
    if (process.connected) process.disconnect();
  }
});
