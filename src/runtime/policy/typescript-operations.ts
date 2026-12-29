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

import type { JsonObject, JsonValue } from '../../contracts/json.js';
import { isExhaustedResult } from '../../contracts/operation.js';
import { OperationRejectedError } from '../../contracts/runtime/errors.js';
import { digest, object, string } from '../../shared/json.js';
import type { Policy } from './policy.js';
import type { PolicyRuntime } from './executor.js';
import {
  restoreCommand,
  sessionCommand,
  type PolicySessions,
  type SessionCommand,
} from './session.js';
import { safeIdentifier } from './steps.js';

export interface Invocation {
  request: JsonObject & { binding: string; input: JsonValue; id?: string };
  resolve(value: JsonValue): void;
  reject(name: string, message: string): void;
}

export function checkRequest(
  policy: Policy,
  request: Invocation['request'],
): Policy['requirements'][string] {
  if (!Object.hasOwn(policy.requirements, request.binding))
    throw new Error('Undeclared TS Policy binding ' + request.binding);
  if (request.id !== undefined && !safeIdentifier.test(request.id))
    throw new Error('Invalid operation id');
  return policy.requirements[request.binding]!;
}

interface Pending {
  slot: string;
  key: string;
  call: Invocation;
  parallel: boolean;
  dependencies: string[];
  sourceBase?: string;
  prior?: JsonObject;
  control?: SessionCommand;
}

type Ready = { item: Pending; outcome: JsonObject } | { error: unknown };

function checkOutcome(outcome: JsonObject, key: string, slot: string): void {
  if (
    outcome.key !== key ||
    (outcome.value === undefined) === (outcome.rejection === undefined)
  )
    throw new Error('Mismatched TS Policy receipt at ' + slot);
  if (outcome.rejection !== undefined) {
    const rejection = object(outcome.rejection);
    string(rejection.name);
    if (typeof rejection.message !== 'string')
      throw new Error('Invalid TS Policy rejection at ' + slot);
  }
}

export interface SegmentOperations {
  readonly size: number;
  readonly count: number;
  readonly onlyCallExhausted: boolean;
  drain(): Promise<void>;
  next(calls: Invocation[]): Promise<() => void>;
  restore(count: number, legacy: boolean): Promise<void>;
}

/** One segment owns all its calls. Only delivery transfers control back to JS. */
export function segmentOperations(
  host: PolicyRuntime,
  path: string,
  sources: { added: string[]; base?: string } | undefined,
  remaining: Set<string>,
  sessions: PolicySessions,
  saved: (path: string) => JsonObject | undefined,
  save: (path: string, output: JsonObject) => Promise<void>,
): SegmentOperations {
  const { signal, policy } = host;
  const pending = new Map<string, Pending>();
  const active = new Set<Promise<void>>();
  const ready: Ready[] = [];
  let wake: (() => void) | undefined;
  let issued = 0;
  let delivered = 0;
  let exhausted = false;
  let replaying = true;

  async function execute(item: Pending): Promise<JsonObject> {
    const {
      slot,
      key,
      call: { request },
      parallel,
      dependencies,
      sourceBase,
    } = item;
    return host.admit(async () => {
      let outcome: JsonObject;
      try {
        if (item.control) {
          host.options.incrementalCheckpoint?.assertStateRecovered?.();
          await sessions.apply(item.control, slot, false);
          outcome = { key, value: null, control: request };
        } else {
          const value = await host.invoke(
            request.binding,
            () => request.input,
            slot,
            parallel,
            dependencies,
            sourceBase,
          );
          outcome = { key, value };
        }
      } catch (error) {
        signal.throwIfAborted();
        if (
          !(error instanceof OperationRejectedError) ||
          ('status' in error && error.status !== 'failed')
        )
          throw error;
        outcome = {
          key,
          rejection: { name: error.name, message: error.message },
        };
      }
      await host.record(
        slot,
        { result: { kind: 'completed', output: outcome }, patch: {} },
        { completed: true },
      );
      return outcome;
    });
  }

  function enqueue(result: Ready): void {
    ready.push(result);
    wake?.();
    wake = undefined;
  }

  function launch(item: Pending): void {
    if (item.prior) {
      enqueue({ item, outcome: item.prior });
      return;
    }
    const job = execute(item)
      .then(
        (outcome) => enqueue({ item, outcome }),
        (error: unknown) => enqueue({ error }),
      )
      .finally(() => active.delete(job));
    active.add(job);
  }

  async function submit(calls: Invocation[]): Promise<Pending[]> {
    const parallel = pending.size + calls.length > 1;
    const group = digest(calls.map((call) => call.request));
    const missing: Pending[] = [];
    const items = calls.map((call) => {
      const { request } = call;
      const control = sessionCommand(request.binding, request.input);
      if (!control) checkRequest(policy, request);
      else if (parallel)
        throw new Error('Await all calls before Session operations');
      const slot = path + '/op-' + issued++;
      const key = digest({
        version: policy.digest,
        slot,
        group,
        after: delivered,
      });
      const intent = saved(slot + '/intent');
      const prior = saved(slot);
      if (intent && (intent.key !== key || missing.length))
        throw new Error('TS Policy replay diverged at ' + slot);
      // Share the previous input prefix, never its result. Siblings see the same deliveries.
      const dependencies = sources?.added ?? [];
      const sourceBase = sources?.base;
      if (!control && sources && dependencies.length) {
        sources.base = slot;
        sources.added = [];
      }
      const item = {
        slot,
        key,
        call,
        parallel,
        dependencies,
        sourceBase,
        prior,
        control,
      };
      if (!intent) missing.push(item);
      if (prior) {
        if (missing.length)
          throw new Error('Missing TS Policy intent at ' + slot);
        checkOutcome(prior, key, slot);
        if (control) {
          if (!prior.control || digest(prior.control) !== digest(request))
            throw new Error('Mismatched Session command');
        } else host.options.traceSources?.(slot, dependencies, sourceBase);
      }
      pending.set(slot, item);
      return item;
    });
    // A crash during submission can leave a prefix of intents, never an effect.
    if (missing.length && (remaining.size || items.some((item) => item.prior)))
      throw new Error('TS Policy replay diverged at ' + missing[0]!.slot);
    for (const { slot, key } of missing) await save(slot + '/intent', { key });
    return items;
  }

  return {
    get size() {
      return pending.size;
    },
    get count() {
      return issued;
    },
    get onlyCallExhausted() {
      return issued === 1 && exhausted;
    },
    async drain() {
      await Promise.all(active);
    },
    async next(calls: Invocation[]): Promise<() => void> {
      signal.throwIfAborted();
      const items = calls.length ? await submit(calls) : [];
      const delivery = path + '/delivery-' + delivered;
      const prior = saved(delivery);
      let result: Ready;
      if (prior) {
        const item = pending.get(string(prior.slot));
        if (!item?.prior || item.key !== prior.key)
          throw new Error('Invalid TS Policy delivery at ' + delivery);
        result = { item, outcome: item.prior };
      } else {
        // Replay the entire observed prefix before admitting any further effects.
        if (remaining.size)
          throw new Error('TS Policy replay omitted a recorded operation');
        for (const item of replaying ? pending.values() : items) launch(item);
        replaying = false;
        if (!ready.length)
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        result = ready.shift()!;
        if ('error' in result) throw result.error;
        const { slot, key } = result.item;
        await save(delivery, { slot, key });
      }
      const { item, outcome } = result;
      pending.delete(item.slot);
      if (issued === 1 && !item.control && outcome.value !== undefined)
        exhausted = isExhaustedResult(
          policy.requirements[item.call.request.binding]!,
          outcome.value,
        );
      if (item.control) {
        if (item.prior) await sessions.apply(item.control, item.slot, true);
      } else sources?.added.push(item.slot);
      delivered++;
      return () => {
        if (outcome.rejection !== undefined) {
          const rejection = object(outcome.rejection);
          item.call.reject(string(rejection.name), String(rejection.message));
        } else item.call.resolve(structuredClone(outcome.value!));
      };
    },
    async restore(count: number, legacy: boolean) {
      const controls = new Set<string>();
      const slots = new Map<string, string>();
      for (let n = 0; n < count; n++) {
        const slot = path + '/op-' + n;
        const intent = saved(slot + '/intent'),
          prior = saved(slot);
        if (!intent || !prior)
          throw new Error('Missing TS Policy receipt at ' + slot);
        const key = string(intent.key);
        checkOutcome(prior, key, slot);
        if (prior.control !== undefined) {
          if (
            legacy ||
            key !==
              digest({
                version: policy.digest,
                slot,
                group: digest([prior.control]),
                after: n,
              })
          )
            throw new Error('Invalid recorded Session command at ' + slot);
          await sessions.apply(restoreCommand(prior.control), slot, true);
          controls.add(slot);
        }
        slots.set(slot, key);
      }
      if (legacy) {
        for (const slot of slots.keys()) sources?.added.push(slot);
        return;
      }
      for (let n = 0; n < count; n++) {
        const record = saved(path + '/delivery-' + n);
        if (!record || slots.get(string(record.slot)) !== string(record.key))
          throw new Error('Invalid TS Policy delivery at ' + path);
        const slot = string(record.slot);
        slots.delete(slot);
        if (!controls.has(slot)) sources?.added.push(slot);
      }
    },
  };
}
