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

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject, RuntimeContext } from '../../contracts/index.js';
import type {
  PluginContext,
  StrategyArtifacts,
  StrategyFacts,
} from '../../contracts/operation.js';
import { safeId } from '../storage/index.js';
import type { CallExecutor, StrategyCalls } from './calls.js';

interface PluginServices {
  facts: StrategyFacts;
  artifacts: StrategyArtifacts;
}

/** Bound methods never expose the unrestricted storage handles from the Runtime. */
export async function pluginContext(
  ctx: RuntimeContext,
  config: JsonObject,
  inject: readonly string[],
  strategy: StrategyCalls,
  services: PluginServices,
  dispatch: CallExecutor['invokeNative'],
  admitted: () => boolean,
): Promise<PluginContext> {
  const { experimentId, bindingId, callId, signal, idempotencyKey } = ctx;
  const base = join(
    ctx.dataDirectory,
    'experiments',
    safeId(experimentId),
    'workspace',
  );
  const workspace = join(base, 'plugins', safeId(bindingId));
  const sharedWorkspace = join(base, 'shared');
  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(sharedWorkspace, { recursive: true }),
  ]);
  const assertCurrent = () => {
    signal.throwIfAborted();
    if (!admitted()) throw new Error('Strategy operation is no longer active');
  };
  assertCurrent();
  function invoke<T = JsonObject>(
    name: string,
    input: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<T>;
  async function invoke(
    name: string,
    input: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<unknown> {
    assertCurrent();
    if (name.startsWith('_'))
      throw new Error('System binding is unavailable to Strategy plugins');
    return dispatch(name, input, ctx, undefined, options);
  }
  const handles = Object.fromEntries(
    inject.map((name) => [
      name,
      {
        invoke: <T = JsonObject>(
          input: unknown,
          options?: { signal?: AbortSignal },
        ) => invoke<T>(name, input, options),
      },
    ]),
  );
  return {
    facts: {
      get(kind, key) {
        assertCurrent();
        return services.facts.get(kind, key);
      },
      list(kind, filters) {
        assertCurrent();
        return services.facts.list(kind, filters);
      },
      async *iterate(kind, filters) {
        assertCurrent();
        for await (const row of services.facts.iterate(kind, filters)) {
          assertCurrent();
          yield row;
        }
      },
    },
    artifacts: {
      put(value) {
        assertCurrent();
        return services.artifacts.put(value);
      },
      read(ref) {
        assertCurrent();
        return services.artifacts.read(ref);
      },
    },
    config,
    workspace,
    sharedWorkspace,
    state: strategy.state(bindingId),
    experimentId,
    bindingId,
    callId,
    signal,
    idempotencyKey,
    services: Object.freeze(handles),
    invoke,
    application(input) {
      assertCurrent();
      if (!['commit', 'validate'].includes(String(input.action)))
        throw new Error('Denied Application action');
      return ctx.application(input);
    },
    applicationMetadata() {
      assertCurrent();
      return ctx.applicationMetadata();
    },
    recordMeasurement(value) {
      assertCurrent();
      return ctx.recordMeasurement(value);
    },
    charge(metric, amount) {
      assertCurrent();
      return ctx.charge(metric, amount);
    },
    withInstance(candidateRef, capability, use) {
      assertCurrent();
      return ctx.withInstance(candidateRef, capability, use);
    },
  };
}
