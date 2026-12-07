import { join } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { configureSync } from '@logtape/logtape';
import { createRuntime } from '../context.js';
import { errorText, redactConfiguration } from '../../shared/errors.js';
import { string } from '../../shared/json.js';
import { readYaml } from '../loaders/yaml.js';
import { recordWatchdogDecision } from './records.js';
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
          async prepare(signal) {
            let settings = request.settings;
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
              const report = await diagnose(
                runtime.manager,
                { ...request, incident: request.incident },
                signal,
              );
              const { settings: next, ...publicReport } = report;
              if (typeof next === 'string') {
                const env = await loadEnvironment(next);
                redact = redactConfiguration({
                  previous: source,
                  repaired: await readYaml(join(next, 'recipe.yaml')),
                  env,
                });
              }
              // Keep credentials quoted by the Agent out of the public incident record.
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
              const delivery = { ...cleaned, ...(next && { settings: next }) };
              await recordWatchdogDecision(
                runtime.manager.facts,
                request.id,
                string(request.incident.id),
                delivery,
              );
              if (report.decision !== 'retry')
                throw new Error('Watchdog blocked: ' + string(cleaned.reason));
              if (typeof next === 'string') {
                settings = next;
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
            void send({ type: 'terminal', status }).catch(stop);
          },
        },
      });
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
