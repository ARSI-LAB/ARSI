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
  PolicyInvokeOptions,
  StrategyFacts,
  StrategyArtifacts,
} from '../../contracts/typescript-policy.js';
import { OperationRejectedError } from '../../contracts/runtime/errors.js';
import { freezeSnapshot, json, object, string } from '../../shared/json.js';
import { validate, validateResolved } from '../../shared/schema.js';
import { ExecutionScope } from './execution-scope.js';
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
  handoff?(active: boolean): Promise<void> | undefined;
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
    // Direct Policy.execute calls supply raw initialization config. A managed
    // Revision already contains its complete configuration.
    const checkConfig = host ? validateResolved : validate;
    checkConfig(policy.configSchema, config, 'policy.config');
    validate(policy.stateSchema, state, 'policy.state');
    const once = object((working.once ??= {}));
    let resume = session(working.session);
    let current: ReturnType<typeof session>;
    const scope = new ExecutionScope(signal, () => host?.drain?.());
    let replacement: PreparedRevision | undefined;
    let activeCalls = 0;
    const initialization = new Map<string, Promise<unknown>>();
    let initialized = false;
    async function record(status: string) {
      if (current && execution.attempt)
        await host?.record?.(execution.attempt, {
          ...current,
          attempt: execution.attempt,
          status,
          revision: working.revision,
        });
    }
    function coordinate(kind: Coordination, name?: string) {
      return scope.coordinate(async () => {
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
        scope.live();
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
          scope.live();
        }
        await host?.coordinate?.(kind, latest);
        scope.live();
        const pending = head.pending;
        if ((kind !== 'safe-point' && !closed) || !pending || !host?.prepare)
          return;
        try {
          replacement = await host.prepare(pending, latest);
        } catch (error) {
          scope.live();
          await head.reject(
            pending.id,
            error instanceof Error
              ? error.message
              : 'Strategy preparation failed',
          );
          return;
        }
        scope.live();
        // Arm the external observer before old code can block in finally.
        await host.handoff?.(true);
        scope.retire();
      });
    }
    async function start(name: string, saved?: { id: string; name: string }) {
      if (current) throw new Error('Cannot nest Sessions');
      const next = saved ?? {
        id: 'session-' + randomUUID(),
        name: string(name, 'Session name'),
      };
      return scope.coordinate(async () => {
        current = next;
        resume = undefined;
        execution.attempt = 'attempt-' + randomUUID();
        working.session = current;
        await sessions.apply(
          { action: 'start', id: current.id },
          current.id + '/start',
          !!saved,
        );
        await record('running');
      });
    }
    async function interrupted(status: string) {
      if (!current) return;
      await record(status);
      sessions.current = 'default';
      current = undefined;
      execution.attempt = undefined;
      delete working.session;
    }
    function invoke<T = JsonObject>(
      binding: string,
      payload: unknown,
      opts?: PolicyInvokeOptions,
    ): Promise<T> {
      if (opts?.step !== undefined)
        return ctx.step(opts.step, () =>
          invoke<T>(binding, payload, { signal: opts.signal }),
        );
      return scope.run(async () => {
        opts?.signal?.throwIfAborted();
        const parts = execution.stepPath().map(encodeURIComponent);
        const path = ['steps', ...parts, 'call-' + randomUUID()].join('/');
        options.traceSources?.(
          path,
          execution.completedPaths.filter((source) => source !== 'initialize'),
        );
        const parallel = activeCalls++ > 0;
        try {
          let value: unknown;
          if (host?.invoke)
            value = await host.invoke(binding, payload, path, opts);
          else {
            json(payload);
            value = await options.invoke(binding, payload, path, parallel);
          }
          execution.completedPaths.push(path);
          return value as T;
        } catch (error) {
          // A confirmed rejection can inform later calls and notes just like a result.
          if (error instanceof OperationRejectedError)
            execution.completedPaths.push(path);
          else if (!opts?.signal?.aborted) scope.fail(error);
          throw error;
        } finally {
          activeCalls--;
        }
      });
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
        scope.live();
        if (!host?.view) throw new Error('Facts require a managed experiment');
        const { facts } = host.view;
        return {
          get: (...args) => scope.run(() => facts.get(...args)),
          list: (...args) => scope.run(() => facts.list(...args)),
          async *iterate(...args) {
            scope.admit();
            const iterator = facts.iterate(...args)[Symbol.asyncIterator]();
            try {
              for (;;) {
                const item = await scope.run(() => iterator.next());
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
        scope.live();
        if (!host?.view)
          throw new Error('Artifacts require a managed experiment');
        const { artifacts } = host.view;
        return {
          put: (value) => scope.run(() => artifacts.put(value)),
          read: (ref) => scope.run(() => artifacts.read(ref)),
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
            const result = await scope.run(body);
            await ctx.session.end();
            return result;
          } catch (error) {
            if (!scope.retired)
              await interrupted(signal.aborted ? 'cancelled' : 'failed');
            throw error;
          }
        },
      },
      step(name, body) {
        return scope.run(() =>
          execution.step(name, async () => {
            const value = await body();
            scope.live();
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
        scope.admit();
        string(key, 'initialization key');
        if (Object.hasOwn(once, key)) return structuredClone(once[key]) as T;
        const existing = initialization.get(key);
        if (existing) return structuredClone(await existing) as T;
        const work = scope.run(async () => {
          const value = await init();
          scope.live();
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
          if (!scope.coordinating)
            await coordinate('checkpoint', 'once/' + key);
          return value;
        } finally {
          initialization.delete(key);
        }
      },
      checkpoint: (name) => coordinate('checkpoint', name),
      yield: () => coordinate('yield'),
      safePoint: () => coordinate('safe-point'),
      reportProgress(progress) {
        scope.admit();
        json(progress);
        host?.progress?.({ ...progress });
      },
      memory: {
        async write(note) {
          scope.admit();
          const parsed = sessionCommand('@memory.write', {
            ...note,
            refs: [...(note.refs ?? [])],
          });
          if (parsed)
            await scope.run(async () => {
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
                if (error instanceof SessionWriteUncertain) scope.fail(error);
                throw error;
              }
            });
        },
      },
    };
    try {
      try {
        const result = await program.run(ctx);
        // A losing Promise.race branch may already be coordinating.
        if (scope.coordinating) await scope.coordinating;
        scope.live();
        if (current) throw new Error('Policy returned with an open Session');
        json(result);
        validate(policy.outputSchema, result, 'policy.output');
        await coordinate('policy-completed');
        if (info) options.context.event.emit('rsi/policy-completed', info);
        return result;
      } catch (error) {
        if (error !== scope.retirement) throw error;
      } finally {
        await scope.close();
      }
      if (!replacement || !head.pending)
        throw new Error('Missing handoff decision');
      await scope.drain();
      signal.throwIfAborted();
      await interrupted('interrupted');
      signal.throwIfAborted();
      await head.activate(head.pending.id, replacement.snapshot);
      await replacement.publish();
    } catch (error) {
      try {
        await replacement?.dispose();
      } finally {
        await interrupted(signal.aborted ? 'cancelled' : 'failed');
      }
      throw error;
    } finally {
      if (replacement) await host?.handoff?.(false);
    }
    policy = replacement.policy;
    config = structuredClone(replacement.config ?? config);
  }
}
