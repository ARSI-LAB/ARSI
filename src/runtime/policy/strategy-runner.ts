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

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject, JsonValue } from '../../contracts/index.js';
import type {
  PolicyContext,
  StrategyFacts,
  StrategyArtifacts,
} from '../../contracts/typescript-policy.js';
import { OperationRejectedError } from '../../contracts/runtime/errors.js';
import { freezeSnapshot, json, object, string } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import type { Policy } from './policy.js';
import type { PolicyExecutionOptions } from './executor.js';
import {
  PolicySessions,
  sessionCommand,
  SessionWriteUncertain,
} from './session.js';
import {
  StrategyHead,
  type PendingRevision,
  type StrategySnapshot,
} from './strategy-head.js';

export type Coordination =
  | 'checkpoint'
  | 'yield'
  | 'safe-point'
  | 'session-completed'
  | 'policy-completed';
export interface PreparedRevision {
  policy: Policy;
  config?: JsonObject;
  snapshot: StrategySnapshot;
  publish(): Promise<void>;
  dispose(): Promise<void>;
}
export interface StrategyHost {
  head: StrategyHead;
  execution: StrategyExecution;
  revision: string;
  sourceRef?: string;
  view?: { facts: StrategyFacts; artifacts: StrategyArtifacts };
  invoke?(
    name: string,
    input: unknown,
    path: string,
    options?: { signal?: AbortSignal },
  ): Promise<unknown>;
  drain?(): Promise<void>;
  coordinate?(kind: Coordination, snapshot: StrategySnapshot): Promise<void>;
  prepare?(
    pending: PendingRevision,
    current: StrategySnapshot,
  ): Promise<PreparedRevision>;
  record?(id: string, record: JsonObject): Promise<void>;
  progress?(value: JsonObject): void;
}

/** Scoped to one experiment. Nested operations inherit Step paths through awaits. */
export class StrategyExecution {
  private readonly steps = new AsyncLocalStorage<string[]>();
  bindings: JsonObject = {};
  completedPaths: string[] = ['initialize'];
  attempt?: string;
  readonly state = (name: string): JsonObject =>
    object((this.bindings[name] ??= {}));
  readonly stepPath = (): string[] => this.steps.getStore() ?? [];
  readonly sessionAttempt = (): string | undefined => this.attempt;
  readonly delivered = (): readonly string[] => this.completedPaths;
  step<T>(name: string, body: () => T | Promise<T>): Promise<T> {
    return this.steps.run(
      [...this.stepPath(), string(name, 'step name')],
      async () => body(),
    );
  }
}

const handoff = Symbol('Strategy handoff');
function session(value: unknown): { id: string; name: string } | undefined {
  if (!value) return;
  const entry = object(value);
  return { id: string(entry.id), name: string(entry.name) };
}
export async function runStrategy(
  initial: Policy,
  options: PolicyExecutionOptions,
): Promise<JsonValue> {
  const host = options.strategy;
  const head =
    host?.head ??
    new StrategyHead(options.restore, async (snapshot) => {
      if (!options.checkpoint)
        throw new Error('Strategy checkpoint storage is required');
      await options.checkpoint(snapshot);
    });
  const resuming = !!head.active;
  const execution = host?.execution ?? new StrategyExecution();
  const sessions = options.sessions ?? new PolicySessions();
  const signal = options.context.signal;
  const app = object(options.application);
  const application = freezeSnapshot({
    ...(app.config ? { config: object(structuredClone(app.config)) } : {}),
    initialCandidate:
      typeof app.initialCandidate === 'string' ? app.initialCandidate : '',
  });
  const root = options.context.dataDirectory;
  const workspace =
    root && options.context.experimentId
      ? join(root, 'experiments', options.context.experimentId, 'workspace')
      : '';
  if (workspace)
    await Promise.all(
      ['policy', 'shared'].map((name) =>
        mkdir(join(workspace, name), { recursive: true }),
      ),
    );
  let policy = initial;
  let config = structuredClone(options.config ?? {});
  const revision = host?.revision ?? policy.digest;
  if (!head.active)
    await head.save({
      revision,
      state: structuredClone(policy.stateInitial),
      bindings: {},
      delivered: ['initialize'],
      completed: 0,
      ...(host?.sourceRef ? { sourceRef: host.sourceRef } : {}),
    });
  if (head.active?.revision !== revision)
    throw new Error('Loaded Strategy does not match the active checkpoint');
  const info = options.events
    ? { ...options.events.info, policyId: policy.id }
    : undefined;
  if (info)
    await options.context.event.serial('rsi/policy-started', {
      ...info,
      resumed: resuming,
    });
  for (;;) {
    const program = policy.implementation;
    if (program.kind !== 'strategy') throw new Error('Expected a Strategy');
    const working = structuredClone(head.active!);
    execution.bindings = working.bindings;
    execution.completedPaths = working.delivered;
    const state = working.state;
    const input = structuredClone({
      ...policy.inputDefaults,
      ...options.input,
    });
    validate(policy.inputSchema, input, 'policy.input');
    validate(policy.configSchema, config, 'policy.config');
    validate(policy.stateSchema, state, 'policy.state');
    const once = object((working.once ??= {}));
    let resume = session(working.session);
    let current: ReturnType<typeof session>;
    let retired = false,
      coordinating = false;
    let fatal: unknown;
    let replacement: PreparedRevision | undefined;
    const inFlight = new Set<Promise<unknown>>();
    const initialization = new Map<string, Promise<unknown>>();
    const live = () => {
      if (retired) throw new Error('Strategy execution has retired');
      signal.throwIfAborted();
      if (fatal) throw fatal;
    };
    function admit() {
      live();
      if (coordinating)
        throw new Error('Cannot start new work during Strategy coordination');
    }
    async function managed<T>(start: () => Promise<T>): Promise<T> {
      admit();
      const task = start();
      inFlight.add(task);
      try {
        const result = await task;
        live();
        return result;
      } finally {
        inFlight.delete(task);
      }
    }
    // Coordination from inside nested callbacks must wait for siblings, never its own callers.
    const stack = new AsyncLocalStorage<readonly Promise<void>[]>();
    const callbacks = new Set<Promise<void>>();
    let initialized = false;
    async function callback<T>(body: () => T | Promise<T>): Promise<T> {
      let release!: () => void;
      const done = new Promise<void>((resolve) => {
        release = resolve;
      });
      callbacks.add(done);
      try {
        return await stack.run([...(stack.getStore() ?? []), done], body);
      } finally {
        callbacks.delete(done);
        release();
      }
    }
    async function drain() {
      const ancestors = stack.getStore() ?? [];
      await Promise.all(
        [...callbacks].filter((task) => !ancestors.includes(task)),
      );
      while (inFlight.size) await Promise.allSettled([...inFlight]);
      await host?.drain?.();
      live();
    }
    async function record(status: string) {
      if (current && execution.attempt)
        await host?.record?.(execution.attempt, {
          ...current,
          attempt: execution.attempt,
          status,
          revision: working.revision,
        });
    }
    async function coordinate(kind: Coordination, name?: string) {
      admit();
      coordinating = true;
      try {
        await drain();
        const closed = kind === 'session-completed' ? current : undefined;
        if (closed) {
          working.completed++;
          working.lastSession = {
            ...closed,
            attempt: execution.attempt!,
            revision: working.revision,
          };
          delete working.session;
        }
        if (initialized || (kind !== 'yield' && kind !== 'policy-completed')) {
          validate(policy.stateSchema, state, 'policy.state');
          working.label = name ?? null;
          await head.save(working);
          initialized = false;
        }
        if (closed) {
          await sessions.apply({ action: 'end' }, closed.id + '/end', false);
          await record('completed');
          current = undefined;
          execution.attempt = undefined;
        }
        live();
        const latest = head.active!;
        if (
          info &&
          (kind === 'session-completed' || kind === 'policy-completed')
        ) {
          await options.context.event.serial('rsi/policy-boundary-completed', {
            ...info,
            boundary: kind,
            stepPath: closed ? 'sessions/' + closed.id : 'policy',
            completedSessions: latest.completed,
            ...(closed ? { sessionId: closed.id } : {}),
          });
        }
        await host?.coordinate?.(kind, latest);
        live();
        const pending = head.pending;
        if ((kind !== 'safe-point' && !closed) || !pending || !host?.prepare)
          return;
        try {
          replacement = await host.prepare(pending, latest);
        } catch (error) {
          signal.throwIfAborted();
          await head.reject(
            pending.id,
            error instanceof Error
              ? error.message
              : 'Strategy preparation failed',
          );
          return;
        }
        retired = true;
        throw handoff;
      } catch (error) {
        if (error !== handoff) fatal = error;
        throw error;
      } finally {
        coordinating = false;
      }
    }
    async function start(name: string, saved?: { id: string; name: string }) {
      admit();
      if (current) throw new Error('Cannot nest Sessions');
      coordinating = true;
      try {
        await drain();
        current = saved ?? {
          id: 'session-' + randomUUID(),
          name: string(name, 'Session name'),
        };
        resume = undefined;
        execution.attempt = 'attempt-' + randomUUID();
        working.session = current;
        await sessions.apply(
          { action: 'start', id: current.id },
          current.id + '/start',
          !!saved,
        );
        await record('running');
      } finally {
        coordinating = false;
      }
    }
    async function interrupted(status: string) {
      if (!current) return;
      await record(status);
      sessions.current = 'default';
      current = undefined;
      execution.attempt = undefined;
      delete working.session;
    }
    async function invoke<T = JsonObject>(
      binding: string,
      payload: unknown,
      opts?: { signal?: AbortSignal },
    ): Promise<T> {
      admit();
      opts?.signal?.throwIfAborted();
      const parts = execution.stepPath().map(encodeURIComponent);
      const path = ['steps', ...parts, 'call-' + randomUUID()].join('/');
      options.traceSources?.(
        path,
        execution.completedPaths.filter((source) => source !== 'initialize'),
      );
      const request = async (): Promise<unknown> => {
        if (host?.invoke) return host.invoke(binding, payload, path, opts);
        json(payload);
        return options.invoke(binding, payload, path, inFlight.size > 0);
      };
      const task = request();
      inFlight.add(task);
      try {
        const value = await task;
        live();
        execution.completedPaths.push(path);
        return value as T;
      } catch (error) {
        if (
          !(error instanceof OperationRejectedError) &&
          !opts?.signal?.aborted
        )
          fatal = error;
        throw error;
      } finally {
        inFlight.delete(task);
      }
    }
    const ctx: PolicyContext = {
      state,
      config: freezeSnapshot(config),
      input: freezeSnapshot(input),
      application,
      signal,
      workspace: workspace ? join(workspace, 'policy') : '',
      sharedWorkspace: workspace ? join(workspace, 'shared') : '',
      get facts() {
        live();
        if (!host?.view) throw new Error('Facts require a managed experiment');
        const { facts } = host.view;
        return {
          get: (...args) => managed(() => facts.get(...args)),
          list: (...args) => managed(() => facts.list(...args)),
          async *iterate(...args) {
            admit();
            const iterator = facts.iterate(...args)[Symbol.asyncIterator]();
            try {
              for (;;) {
                const item = await managed(() => iterator.next());
                if (item.done) return;
                yield item.value;
              }
            } finally {
              await iterator.return?.();
            }
          },
        } satisfies StrategyFacts;
      },
      get artifacts() {
        live();
        if (!host?.view)
          throw new Error('Artifacts require a managed experiment');
        const { artifacts } = host.view;
        return {
          put: (value) => managed(() => artifacts.put(value)),
          read: (ref) => managed(() => artifacts.read(ref)),
        } satisfies StrategyArtifacts;
      },
      invoke,
      session: {
        get current() {
          return current?.id ?? 'default';
        },
        get resumable() {
          return resume && { ...resume };
        },
        start,
        async resume(id) {
          if (!resume || resume.id !== id)
            throw new Error('Unknown saved Session');
          await start(resume.name, resume);
        },
        async end() {
          if (!current) throw new Error('No open Session');
          await coordinate('session-completed');
        },
        async run(name, body) {
          await start(name);
          try {
            const result = await callback(body);
            await ctx.session.end();
            return result;
          } catch (error) {
            if (!retired)
              await interrupted(signal.aborted ? 'cancelled' : 'failed');
            throw error;
          }
        },
      },
      step(name, body) {
        admit();
        return callback(() =>
          execution.step(name, async () => {
            const value = await body();
            live();
            if (info)
              options.context.event.emit('rsi/policy-step-completed', {
                ...info,
                stepPath: execution.stepPath().join('/'),
              });
            return value;
          }),
        );
      },
      async once<T extends JsonValue>(
        key: string,
        init: () => T | Promise<T>,
      ): Promise<T> {
        admit();
        string(key, 'initialization key');
        if (Object.hasOwn(once, key)) return structuredClone(once[key]) as T;
        const existing = initialization.get(key);
        if (existing) return structuredClone(await existing) as T;
        const work = callback(async () => {
          const value = await init();
          live();
          json(value);
          Object.defineProperty(once, key, {
            value: structuredClone(value),
            enumerable: true,
            configurable: true,
          });
          initialized = true;
          return value;
        });
        initialization.set(key, work);
        try {
          // Share the initialization, never the coordinator that drains its callers.
          const value = await work;
          if (!coordinating) await coordinate('checkpoint', 'once/' + key);
          return value;
        } finally {
          initialization.delete(key);
        }
      },
      checkpoint: (name) => coordinate('checkpoint', name),
      yield: () => coordinate('yield'),
      safePoint: () => coordinate('safe-point'),
      reportProgress(progress) {
        admit();
        json(progress);
        host?.progress?.({ ...progress });
      },
      memory: {
        async write(note) {
          admit();
          const parsed = sessionCommand('@memory.write', {
            ...note,
            refs: [...(note.refs ?? [])],
          });
          if (parsed)
            await managed(async () => {
              try {
                await sessions.apply(
                  parsed,
                  'note/' + note.id,
                  false,
                  execution.completedPaths.filter(
                    (path) => path !== 'initialize',
                  ),
                );
              } catch (error) {
                if (error instanceof SessionWriteUncertain) fatal = error;
                throw error;
              }
            });
        },
      },
    };
    let result: unknown;
    try {
      result = await program.run(ctx);
      if (!retired) {
        live();
        if (current) throw new Error('Policy returned with an open Session');
        json(result);
        validate(policy.outputSchema, result, 'policy.output');
        await coordinate('policy-completed');
        if (info) options.context.event.emit('rsi/policy-completed', info);
        return result;
      }
    } catch (error) {
      if (!retired) {
        await interrupted(signal.aborted ? 'cancelled' : 'failed');
        throw error;
      }
      if (error !== handoff) {
        await replacement?.dispose();
        throw error;
      }
    } finally {
      retired = true;
    }
    if (!replacement || !head.pending)
      throw new Error('Missing handoff decision');
    try {
      signal.throwIfAborted();
      await host?.drain?.();
      await head.activate(head.pending.id, replacement.snapshot);
      await replacement.publish();
    } catch (error) {
      await replacement.dispose();
      throw error;
    }
    policy = replacement.policy;
    config = structuredClone(replacement.config ?? config);
    sessions.current = 'default';
    execution.attempt = undefined;
  }
}
