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

import type { Binding as BindingData } from '../../contracts/recipe.js';
import { bindingDeclarationSchema } from '../../contracts/recipe.js';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import type { PluginContract } from '../../contracts/contract.js';
import type { OperationDefinition } from '../../contracts/operation.js';
import { object, string, freezeSnapshot } from '../../shared/json.js';
import { bindingReferences } from '../../shared/config-fields.js';
import { validate, validateResolved } from '../../shared/schema.js';
import type { Policy } from '../policy/policy.js';
import { injectedBindings } from '../registry/strategy-plugin.js';
import type { Registry } from '../registry/index.js';
import { resolvePaths } from './config.js';

export interface BindingSource {
  /** Raw declaration data is validated before any internal merge. */
  declaration: unknown;
  directory: string;
}

export interface ResolveBindingOptions {
  name: string;
  required: PluginContract;
  registry: Registry;
  defaults?: BindingSource;
  override?: BindingSource;
  resolved?: boolean;
}

const pointerPart = (part: string): string =>
  part.replaceAll('~', '~0').replaceAll('/', '~1');
const isObject = (value: JsonValue | undefined): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Merge nested objects, replacing arrays atomically and retaining each value's source directory. */
export function mergeDeclarations(
  defaults: JsonObject,
  override: JsonObject,
  defaultsDirectory: string,
  overrideDirectory: string,
): {
  value: JsonObject;
  directory(pointer: string): string;
} {
  const overridden = new Set<string>();
  const merge = (
    base: JsonObject,
    extra: JsonObject,
    pointer: string,
  ): JsonObject => {
    const result = structuredClone(base);
    for (const [key, value] of Object.entries(extra)) {
      const child = `${pointer}/${pointerPart(key)}`;
      if (isObject(value) && isObject(result[key]))
        result[key] = merge(result[key], value, child);
      else {
        result[key] = structuredClone(value);
        overridden.add(child);
      }
    }
    return result;
  };
  return {
    value: merge(defaults, override, ''),
    directory(pointer) {
      let current = pointer;
      while (current.includes('/')) {
        if (overridden.has(current)) return overrideDirectory;
        current = current.slice(0, current.lastIndexOf('/'));
      }
      return defaultsDirectory;
    },
  };
}

/** Assembly owns configuration; plugin instances and their lifecycle belong to Runtime. */
export class Binding {
  readonly name: string;
  readonly definition: OperationDefinition;
  readonly config: JsonObject;

  private constructor(
    name: string,
    definition: OperationDefinition,
    config: JsonObject,
  ) {
    this.name = name;
    this.definition = Object.freeze({
      ...definition,
      contract: freezeSnapshot(structuredClone(definition.contract)),
      configSchema: freezeSnapshot(structuredClone(definition.configSchema)),
    });
    this.config = freezeSnapshot(config);
    Object.freeze(this);
  }

  get pluginId(): string {
    return this.definition.id;
  }

  static fromPolicy(
    name: string,
    policy: Policy,
    registry: Registry,
    provided: JsonObject,
    recipeDirectory: string,
    resolved = false,
    complete = false,
  ): Binding {
    if (
      [
        'contract.application',
        'contract.memory',
        'contract.memory.stage',
        'contract.reflection',
        'contract.watchdog',
      ].includes(policy.requirements[name]!.id)
    )
      throw new Error('System component cannot be a Strategy binding: ' + name);
    const defaults = object(policy.defaults.bindings ?? {});
    const binding = Binding.resolve({
      name,
      resolved,
      required: policy.requirements[name]!,
      registry,
      ...(!complete &&
        Object.hasOwn(defaults, name) && {
          defaults: {
            declaration: defaults[name],
            directory: policy.directory,
          },
        }),
      ...(Object.hasOwn(provided, name) && {
        override: { declaration: provided[name], directory: recipeDirectory },
      }),
    });
    for (const dependency of injectedBindings(registry.get(binding.pluginId))) {
      if (!Object.hasOwn(policy.requirements, dependency))
        throw new Error(
          'Binding ' + name + ' injects undeclared dependency ' + dependency,
        );
    }
    for (const [pointer, { reference, contracts }] of bindingReferences(
      binding.definition.configSchema,
      binding.config,
    )) {
      for (const contract of contracts) {
        if (policy.requirements[reference]?.id !== contract)
          throw new Error(
            `Binding ${name}.config${pointer.replaceAll('/', '.')} must select a declared ${contract} binding (got ${reference})`,
          );
      }
    }
    if (Object.hasOwn(policy.bindingSchemas, name))
      validate(
        policy.bindingSchemas[name]!,
        binding.toJSON(),
        `Binding ${name}`,
      );
    return binding;
  }

  static resolve(options: ResolveBindingOptions): Binding {
    const { name, required, registry } = options;
    const label = `Binding ${name}`;
    const parse = (
      source: BindingSource | undefined,
      kind: string,
    ): JsonObject => {
      if (!source) return {};
      const declaration = object(
        structuredClone(source.declaration),
        `${label} ${kind}`,
      );
      validate(bindingDeclarationSchema, declaration, `${label} ${kind}`);
      return declaration;
    };
    const defaults = parse(options.defaults, 'default');
    const override = parse(options.override, 'override');
    const pluginId = string(
      override.plugin ?? defaults.plugin,
      `${label}.plugin`,
    );
    try {
      registry.assertContract(required, pluginId, name);
    } catch (error) {
      throw new Error(
        `${label}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const definition = registry.get(pluginId);
    const switched =
      defaults.plugin !== undefined &&
      override.plugin !== undefined &&
      defaults.plugin !== override.plugin;
    const fallbackDirectory =
      options.defaults?.directory ?? options.override?.directory ?? '.';
    const merged = mergeDeclarations(
      switched ? {} : object(defaults.config ?? {}),
      object(override.config ?? {}),
      switched ? options.override!.directory : fallbackDirectory,
      options.override?.directory ?? fallbackDirectory,
    );
    (options.resolved ? validateResolved : validate)(
      definition.configSchema,
      merged.value,
      `${label}.config`,
    );
    const config = resolvePaths(
      merged.value,
      definition.configSchema,
      merged.directory,
    );
    return new Binding(name, definition, config);
  }

  /** The caller supplies a full configuration with already prepared resource paths. */
  withConfig(config: JsonObject): Binding {
    const owned = structuredClone(
      object(config, `Binding ${this.name}.config`),
    );
    validate(
      this.definition.configSchema,
      owned,
      `Binding ${this.name}.config`,
    );
    return new Binding(this.name, this.definition, owned);
  }

  toJSON(): BindingData {
    return { plugin: this.pluginId, config: structuredClone(this.config) };
  }
}
