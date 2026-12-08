import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { configureSync } from '@logtape/logtape';
import { createRuntime } from '../context.js';
import { errorText, redactConfiguration } from '../../shared/errors.js';
import { string } from '../../shared/json.js';
import { readYaml } from '../loaders/yaml.js';
import { interruptedCalls, saveIncident } from './records.js';
import { WatchdogDispatch } from './live.js';
import { ExperimentBudgetExceeded } from '../manager/budget.js';
import { diagnose, loadEnvironment } from './recovery.js';
import type { WorkerRequest } from './process.js';
import type { JsonObject } from '../../contracts/json.js';

// An extension may capture process.env during module evaluation or registration.
class RestartWithEnvironment extends Error {}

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
  let redact = redactConfiguration();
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
            void send({ type: 'log', record: JSON.parse(safe) }).catch(stop);
          },
        },
        loggers: [
          { category: ['arsi'], lowestLevel: 'trace', sinks: ['parent'] },
          { category: ['logtape', 'meta'], lowestLevel: null },
        ],
      });
    }
    let settings = request.settings;
    const environment = await loadEnvironment(settings);
    Object.assign(process.env, environment);
    redact = redactConfiguration({
      recipe: await readYaml(join(settings, 'recipe.yaml')),
      env: environment,
    });
    const runtime = await createRuntime({
      rootDirectory: request.rootDirectory,
      directory: request.directory,
      pluginDirectories: request.pluginDirectories,
      homeDirectory: request.homeDirectory,
    });
    let terminal: string | undefined;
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
      const { candidateSettings: next, ...publicReport } = report;
      if (typeof next === 'string') {
        const prior = redact;
        const repaired = redactConfiguration({
          recipe: await readYaml(join(next, 'recipe.yaml')),
          env: await loadEnvironment(next),
        });
        redact = (message) => repaired(prior(message));
      }
      if (publicReport.decision === 'continue' && incident.canContinue !== true)
        throw new Error('Watchdog cannot continue a failed experiment');
      const cleaned: JsonObject = {
        ...publicReport,
        reason: redact(string(publicReport.reason)),
      };
      for (const key of ['actions', 'evidence']) {
        if (Array.isArray(publicReport[key]))
          cleaned[key] = publicReport[key].map((value) =>
            redact(string(value)),
          );
      }
      const decision = string(report.decision);
      signal.throwIfAborted();
      Object.assign(incident, cleaned, {
        outcome:
          decision === 'retry'
            ? 'resuming'
            : decision === 'continue'
              ? 'continued'
              : 'blocked',
        ...(next && { candidateSettings: next }),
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
        if (decision !== 'continue')
          throw new Error(
            'Watchdog ' + decision + ': ' + string(incident.reason),
          );
      },
    );
    let result: JsonObject;
    try {
      result = await runtime.manager.runAttempt(request.recipePath, {
        id: request.id,
        resume: request.resume,
        signal: controller.signal,
        onLogRedactor(next) {
          const before = redact;
          redact = (message) => next(before(message));
        },
        ...(request.reportReused && {
          onReusedCalls: (receipts: JsonObject[]) =>
            void send({ type: 'reused', receipts }).catch(stop),
        }),
        watchdogAttempt: {
          dispatch,
          async prepare(signal) {
            if (request.incident) {
              const decision = await inspect(request.incident, signal);
              if (decision !== 'retry')
                throw new Error(
                  'Watchdog blocked: ' + string(request.incident.reason),
                );
              if (
                Array.isArray(request.incident.changedFields) &&
                request.incident.changedFields.some(
                  (field) =>
                    typeof field === 'string' &&
                    field.startsWith('environment.'),
                )
              )
                throw new RestartWithEnvironment();
            }
            return {
              resume: request.resume,
              declarationFile: join(settings, 'recipe.yaml'),
            };
          },
          business() {
            void send({ type: 'business' }).catch(stop);
          },
          terminal(status) {
            terminal = status;
            void send({ type: 'terminal', status }).catch(stop);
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
    await send({ type: 'result', result });
  } catch (error) {
    if (error instanceof RestartWithEnvironment) {
      await send({ type: 'restart-with-environment' });
      return;
    }
    process.exitCode = 1;
    if (process.connected)
      await send({ type: 'error', error: redact(errorText(error)) }).catch(
        () => {},
      );
  } finally {
    if (process.connected) process.disconnect();
  }
});
