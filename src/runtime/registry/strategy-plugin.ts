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

import type { RuntimeContext } from '../../contracts/runtime/context.js';
import type {
  OperationDefinition,
  PluginContext,
  PluginDefinition,
} from '../../contracts/operation.js';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import { defineContract } from '../../contracts/contract.js';
import { OperationRejectedError } from '../../contracts/runtime/errors.js';
import { json } from '../../shared/json.js';
import { memoryProjection } from '../evolution/memory-visibility.js';
import { validateSchemaDefinition } from '../../shared/schema.js';
import type { Registry } from './index.js';

type LocalPlugin = PluginDefinition<unknown, unknown>;
const plugins = new WeakMap<OperationDefinition, LocalPlugin>();

export interface NativeValue {
  input: unknown;
  output?: unknown;
}

export const strategyInvocations = new WeakMap<
  RuntimeContext,
  {
    value?: NativeValue;
    context(
      config: JsonObject,
      inject: readonly string[],
    ): Promise<PluginContext>;
  }
>();

export function nativeDefinition(definition: OperationDefinition): boolean {
  const plugin = plugins.get(definition);
  return plugin !== undefined && !plugin.contract;
}

export function injectedBindings(
  definition: OperationDefinition,
): readonly string[] {
  return plugins.get(definition)?.inject ?? [];
}

export function strategyMigration(
  definition: OperationDefinition,
): LocalPlugin['migrateState'] {
  return plugins.get(definition)?.migrateState;
}

/** A missing or broken projection cannot change an already produced business result. */
export function observeValue(value: unknown): JsonValue {
  try {
    json(value);
    if (Buffer.byteLength(JSON.stringify(value)) > 16384)
      return { omitted: true, reason: 'size' };
    return memoryProjection(value, 'training');
  } catch {
    return { omitted: true, reason: 'unavailable' };
  }
}

function checkPlugin(plugin: unknown): asserts plugin is LocalPlugin {
  if (!plugin || typeof plugin !== 'object')
    throw new Error('Strategy plugin must be a definition object');
  const factory = 'create' in plugin && typeof plugin.create === 'function';
  const executable =
    'execute' in plugin && typeof plugin.execute === 'function';
  if (factory === executable)
    throw new Error('Strategy plugin requires either execute or create');
  for (const key of [
    'create',
    'execute',
    'dispose',
    'observe',
    'migrateState',
  ]) {
    if (key in plugin && typeof Reflect.get(plugin, key) !== 'function')
      throw new Error('Strategy plugin ' + key + ' must be a function');
  }
  if (
    'concurrency' in plugin &&
    (typeof plugin.concurrency !== 'number' ||
      !Number.isSafeInteger(plugin.concurrency) ||
      plugin.concurrency < 1)
  )
    throw new Error('Strategy plugin concurrency must be a positive integer');
  if (
    'inject' in plugin &&
    (!Array.isArray(plugin.inject) ||
      plugin.inject.some((name) => typeof name !== 'string' || !name))
  )
    throw new Error('Strategy plugin inject must list binding names');
  if ('configSchema' in plugin) {
    const schema = plugin.configSchema;
    json(schema);
    if (
      typeof schema !== 'boolean' &&
      (!schema || typeof schema !== 'object' || Array.isArray(schema))
    )
      throw new Error('Invalid Strategy plugin configSchema');
    validateSchemaDefinition(schema, 'Strategy plugin configSchema');
  }
}

/** Adapt local authoring syntax at the ordinary operation registration boundary. */
export function registerStrategyPlugin(
  registry: Registry,
  id: string,
  plugin: unknown,
  implementationDigest: string,
): () => void {
  checkPlugin(plugin);
  const contract = defineContract(
    plugin.contract ?? {
      id: 'contract.local.' + id,
      input_schema: true,
      output_schema: true,
    },
  );
  const release = registry.registerOperation({
    id,
    implementationDigest,
    contract,
    configSchema: plugin.configSchema ?? { type: 'object' },
    ...(plugin.description ? { description: plugin.description } : {}),
    ...(plugin.concurrency
      ? { concurrency: { maxInFlight: plugin.concurrency } }
      : {}),
    async create(config, ctx) {
      const instance =
        'create' in plugin
          ? await plugin.create(config, {
              bindingId: ctx.bindingId,
              event: ctx.event,
              signal: ctx.signal,
            })
          : plugin;
      if (
        !instance ||
        typeof instance.execute !== 'function' ||
        (instance.dispose !== undefined &&
          typeof instance.dispose !== 'function')
      )
        throw new Error(
          'Strategy plugin ' + id + ' factory must return an operation',
        );
      return {
        async execute(input, context) {
          const invocation = strategyInvocations.get(context);
          if (!invocation)
            throw new Error('Strategy plugin requires a managed Strategy call');
          const services = await invocation.context(
            config,
            plugin.inject ?? [],
          );
          const argument = invocation.value ? invocation.value.input : input;
          let output: unknown;
          try {
            output = await instance.execute(argument, services);
          } catch (error) {
            if (
              context.signal.aborted ||
              !(error instanceof Error) ||
              'status' in error ||
              error.constructor !== Error ||
              error.name !== 'Error'
            )
              throw error;
            throw new OperationRejectedError(error.message, { cause: error });
          }
          if (!invocation.value) {
            json(output);
            return output;
          }
          invocation.value.output = output;
          try {
            return observeValue(
              plugin.observe
                ? plugin.observe({ input: argument, output })
                : output,
            );
          } catch {
            return { omitted: true, reason: 'observation failed' };
          }
        },
        async dispose() {
          await instance.dispose?.();
        },
      };
    },
  });
  plugins.set(registry.get(id), plugin);
  return release;
}
