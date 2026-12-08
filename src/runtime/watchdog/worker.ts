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
import { diagnose, loadEnvironment } from './recovery.js';
import type { WorkerRequest } from './supervisor.js';
import type { JsonObject } from '../../contracts/json.js';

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
    const runtime = await createRuntime({
      rootDirectory: request.rootDirectory,
      directory: request.directory,
      pluginDirectories: request.pluginDirectories,
      homeDirectory: request.homeDirectory,
    });
    let settings = request.settings;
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
      const { settings: next, ...publicReport } = report;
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
      Object.assign(incident, cleaned, {
        outcome:
          decision === 'retry'
            ? 'resuming'
            : decision === 'continue'
              ? 'continued'
              : 'blocked',
        ...(next && { settings: next }),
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
          incident.error = redact(errorText(error));
          incident.outcome = signal.aborted ? 'cancelled' : 'blocked';
          incident.finishedAt = new Date().toISOString();
          await persist(incident);
          throw error;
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
            const inherited = new Map<string, string | undefined>();
            if (settings) {
              const env = await loadEnvironment(settings);
              for (const key of Object.keys(env))
                inherited.set(key, process.env[key]);
              Object.assign(process.env, env);
            }
            const source = await readYaml(
              settings ? join(settings, 'recipe.yaml') : request.recipePath,
            );
            redact = redactConfiguration(source);
            if (request.incident) {
              const decision = await inspect(request.incident, signal);
              if (decision !== 'retry')
                throw new Error(
                  'Watchdog blocked: ' + string(request.incident.reason),
                );
              if (settings) {
                for (const [key, value] of inherited) {
                  if (value === undefined) delete process.env[key];
                  else process.env[key] = value;
                }
                Object.assign(process.env, await loadEnvironment(settings));
              }
            }
            return {
              resume: request.resume,
              declarationFile: settings && join(settings, 'recipe.yaml'),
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
      if (terminal === 'failed' && !controller.signal.aborted)
        await dispatch.failed(errorText(error), controller.signal);
      throw error;
    } finally {
      await runtime.dispose();
    }
    await send({ type: 'result', result });
  } catch (error) {
    process.exitCode = 1;
    if (process.connected)
      await send({ type: 'error', error: redact(errorText(error)) }).catch(
        () => {},
      );
  } finally {
    if (process.connected) process.disconnect();
  }
});
