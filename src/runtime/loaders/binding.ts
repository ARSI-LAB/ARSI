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

import { dirname } from 'node:path';
import type { Binding as BindingData } from '../../contracts/recipe.js';
import { bindingDeclarationSchema } from '../../contracts/recipe.js';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import type { PluginContract } from '../../contracts/contract.js';
import type { OperationDefinition } from '../../contracts/operation.js';
import { object, string, freezeSnapshot } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import type { Policy } from '../policy/policy.js';
import type { Registry } from '../registry/index.js';
import { configPathFields } from '../../shared/paths.js';
import { evaluateTemplate } from '../policy/expression.js';
import {
  applyStrategyFields,
  validateStrategyFields,
  type ImportedBinding,
} from './strategy.js';
import { pointerParent, resolvePaths } from './config.js';

export interface BindingSource {
  /** Raw declaration data is validated before any internal merge. */
  declaration: unknown;
  directory: string;
}

export interface ResolveBindingOptions {
  name: string;
  required: PluginContract;
  registry: Registry;
  /** Validated application binding available to Policy default resource expressions. */
  application?: BindingData;
  defaults?: BindingSource;
  override?: BindingSource;
  strategy?: ImportedBinding;
}

const pointerPart = (part: string): string =>
  part.replaceAll('~', '~0').replaceAll('/', '~1');
const isObject = (value: JsonValue | undefined): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Merge nested objects, replacing arrays atomically and retaining each value's source directory. */
export function mergeDeclarations(
  defaults: JsonObject,
  override: JsonObject,
  defaultsDirectory: string | ((pointer: string) => string),
  overrideDirectory: string,
): {
  value: JsonObject;
  directory(pointer: string): string;
  expressions: ReadonlySet<string>;
} {
  const origins = new Map<string, string>();
  const expressions = new Set<string>();
  const recordOrigins = (
    value: JsonValue,
    pointer: string,
    directory: string | ((pointer: string) => string),
    inherited = false,
  ): void => {
    if (
      inherited &&
      typeof value === 'string' &&
      value.trimStart().startsWith('${{')
    )
      expressions.add(pointer);
    origins.set(
      pointer,
      typeof directory === 'string' ? directory : directory(pointer),
    );
    if (Array.isArray(value))
      value.forEach((entry, index) =>
        recordOrigins(entry, `${pointer}/${index}`, directory, inherited),
      );
    else if (isObject(value))
      for (const [key, entry] of Object.entries(value))
        recordOrigins(
          entry,
          `${pointer}/${pointerPart(key)}`,
          directory,
          inherited,
        );
  };
  const merge = (
    base: JsonObject,
    extra: JsonObject,
    pointer: string,
    directory: string,
  ): JsonObject => {
    const result = structuredClone(base);
    for (const [key, value] of Object.entries(extra)) {
      const child = `${pointer}/${pointerPart(key)}`;
      if (isObject(value) && isObject(result[key]))
        result[key] = merge(result[key], value, child, directory);
      else {
        result[key] = structuredClone(value);
        for (const known of origins.keys())
          if (known === child || known.startsWith(`${child}/`)) {
            origins.delete(known);
            expressions.delete(known);
          }
        recordOrigins(value, child, directory);
      }
    }
    return result;
  };
  recordOrigins(defaults, '', defaultsDirectory, true);
  const value = merge(defaults, override, '', overrideDirectory);
  return {
    value,
    expressions,
    directory(pointer) {
      let current = pointer;
      while (!origins.has(current) && current.includes('/'))
        current = current.slice(0, current.lastIndexOf('/'));
      return origins.get(current)!;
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
    application?: BindingData,
    strategy?: ImportedBinding,
  ): Binding {
    const defaults = object(policy.defaults.bindings ?? {});
    const binding = Binding.resolve({
      name,
      required: policy.requirements[name]!,
      registry,
      application,
      strategy,
      ...(Object.hasOwn(defaults, name) && {
        defaults: {
          declaration: defaults[name],
          directory: dirname(policy.sourcePath),
        },
      }),
      ...(Object.hasOwn(provided, name) && {
        override: { declaration: provided[name], directory: recipeDirectory },
      }),
    });
    if (strategy) validateStrategyFields(binding, strategy);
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
    if (options.strategy) applyStrategyFields(merged.value, options.strategy);
    if (options.application && merged.expressions.size) {
      const environment = { application: { ...options.application } };
      for (const { pointer, reference } of configPathFields(
        definition.configSchema,
        merged.value,
        merged.expressions,
      )) {
        if (!merged.expressions.has(pointer)) continue;
        const path = string(
          evaluateTemplate(reference, environment),
          `${label}.config${pointer}`,
        );
        const { parent, key } = pointerParent(merged.value, pointer);
        if (Array.isArray(parent)) parent[Number(key)] = path;
        else parent[key] = path;
      }
    }
    validate(definition.configSchema, merged.value, `${label}.config`);
    const config = resolvePaths(
      merged.value,
      definition.configSchema,
      (pointer) =>
        options.strategy && Object.hasOwn(options.strategy.resources, pointer)
          ? options.override!.directory
          : merged.directory(pointer),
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
