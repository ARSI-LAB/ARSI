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

import type { PolicyContext } from '../../contracts/typescript-policy.js';
import { readFile } from 'node:fs/promises';
import {
  compileTypescript,
  type CompiledProgram,
} from './typescript-compiler.js';
import { defineContract } from '../../contracts/contract.js';
import { dirname, resolve } from 'node:path';
import type {
  JsonObject,
  JsonValue,
  JsonSchema,
  PluginContract,
} from '../../contracts/index.js';
import {
  digest,
  object,
  string,
  unknownKeys,
  freezeSnapshot,
} from '../../shared/json.js';
import { validate, validateSchemaDefinition } from '../../shared/schema.js';
import {
  runtimeEvolutionDeclarationSchema,
  runtimeEvolutionFileSchema,
} from '../../contracts/runtime-evolution.js';
import { compileFlow } from '../compiler/flow.js';
import { readPolicyDocument } from '../compiler/document.js';
import { runPolicy, type PolicyExecutionOptions } from './executor.js';
import type { FlowIndex } from '../evolution/trigger.js';
import {
  parseSteps,
  safeIdentifier,
  type Step,
  type StepBlock,
  type Template,
} from './steps.js';
export interface ContractResolver {
  contract(id: string): PluginContract;
}
interface StrategyProgram {
  readonly kind: 'strategy';
  run(ctx: PolicyContext): Promise<unknown>;
  migrateState?(previous: JsonObject): JsonObject;
}
export interface CompilePolicyOptions {
  strategy?: StrategyProgram;
  directory?: string;
  contracts?: ContractResolver;
  sourcePath?: string;
  resourceDirectories?: ReadonlyMap<string, string>;
}
const policyMemorySchema = {
  oneOf: [
    runtimeEvolutionDeclarationSchema,
    { ...runtimeEvolutionFileSchema('memory'), minProperties: 1 },
  ],
};
const emptyObjectSchema: JsonObject = {
  type: 'object',
  additionalProperties: false,
};
function schema(value: unknown, label: string, objectRoot = false): JsonSchema {
  const result = typeof value === 'boolean' ? value : object(value, label);
  validateSchemaDefinition(result, label);
  if (objectRoot && (typeof result === 'boolean' || result.type !== 'object'))
    throw new Error(`${label} root must be object`);
  return freezeSnapshot(result);
}
/** Immutable validated declaration with a fresh execution environment for each run. */
export class Policy {
  private readonly legacyMemoryOptOut: boolean = false;
  readonly implementation:
    | (StepBlock & { readonly kind: 'yaml' })
    | CompiledProgram
    | StrategyProgram;

  /** Existing YAML SDK accessors. Internal dispatch uses the discriminated implementation. */
  get steps(): readonly Step[] {
    if (this.implementation.kind !== 'yaml')
      throw new Error('Only YAML Policies have steps');
    return this.implementation.steps;
  }
  get output(): Template {
    if (this.implementation.kind !== 'yaml')
      throw new Error('Only YAML Policies have an output template');
    return this.implementation.output;
  }
  get strategy(): boolean {
    return this.implementation.kind === 'strategy';
  }
  get isTypescript(): boolean {
    return this.strategy || this.implementation.kind === 'typescript';
  }
  get checkpoints(): readonly string[] | undefined {
    return this.implementation.kind === 'typescript'
      ? this.implementation.checkpoints
      : undefined;
  }

  readonly id: string;
  readonly description?: string;
  readonly sourcePath: string;
  readonly directory: string;
  private readonly resourceDirectories: ReadonlyMap<string, string>;
  readonly inputSchema: JsonSchema;
  readonly configSchema: JsonSchema;
  readonly stateSchema: JsonSchema;
  readonly outputSchema: JsonSchema;
  readonly inputDefaults: JsonObject;
  readonly stateInitial: JsonObject;
  readonly requirements: Readonly<Record<string, PluginContract>>;
  readonly bindingSchemas: Readonly<Record<string, JsonSchema>>;
  readonly defaults: JsonObject;
  readonly flowIndex: FlowIndex;
  readonly partialOutput?: Readonly<{
    when: Template;
    value: Template;
    schema: JsonSchema;
  }>;
  readonly digest: string;

  constructor(value: unknown, options: CompilePolicyOptions = {}) {
    let policy = object(structuredClone(value), 'policy');
    let program: CompiledProgram | undefined;
    if (policy.typescript !== undefined) {
      const savedDefaults = object(policy.defaults ?? {});
      const result = compileTypescript(string(policy.typescript, 'policy.ts'));
      program = result.program;
      policy = structuredClone(result.declaration);
      // Older TS snapshots locked an implicit opt-out. Preserve their digest
      // across retries and revisions without changing new source compilations.
      const defaults = object(policy.defaults);
      if (savedDefaults.memory === false && defaults.memory === undefined) {
        this.legacyMemoryOptOut = true;
        defaults.memory = false;
      }
    }
    unknownKeys(
      policy,
      [
        'schemaVersion',
        'typescript',
        'strategy',
        'id',
        'description',
        'input_schema',
        'input',
        'config_schema',
        'state_schema',
        'state',
        'output_schema',
        'partial_output',
        'require',
        'defaults',
        'steps',
        'output',
      ],
      'policy',
    );
    if (policy.schemaVersion !== 'rsi.policy/v1')
      throw new Error('policy.schemaVersion: only rsi.policy/v1 is supported');
    this.id = string(policy.id, 'policy.id');
    if (policy.description !== undefined)
      this.description = string(policy.description, 'policy.description');
    this.sourcePath = resolve(
      options.sourcePath ?? resolve(options.directory ?? '.', 'policy.yaml'),
    );
    this.directory = resolve(options.directory ?? dirname(this.sourcePath));
    this.resourceDirectories = new Map(options.resourceDirectories);
    this.inputSchema = schema(policy.input_schema, 'input_schema', true);
    this.configSchema = schema(
      policy.config_schema === undefined
        ? structuredClone(emptyObjectSchema)
        : policy.config_schema,
      'config_schema',
      true,
    );
    if (policy.state !== undefined && policy.state_schema === undefined)
      throw new Error(
        'state_schema is required when initial state is declared',
      );
    this.stateSchema = schema(
      policy.state_schema === undefined
        ? structuredClone(emptyObjectSchema)
        : policy.state_schema,
      'state_schema',
      true,
    );
    this.outputSchema = schema(policy.output_schema, 'output_schema');
    this.inputDefaults = freezeSnapshot(
      object(policy.input === undefined ? {} : policy.input, 'policy.input'),
    );
    this.stateInitial = freezeSnapshot(
      object(policy.state === undefined ? {} : policy.state, 'policy.state'),
    );
    const requirements: Record<string, PluginContract> = {};
    const bindingSchemas: Record<string, JsonSchema> = {};
    for (const [name, raw] of Object.entries(
      object(policy.require === undefined ? {} : policy.require, 'require'),
    )) {
      if (
        !name.split('.').every((part) => safeIdentifier.test(part)) ||
        name === 'reflection' ||
        name === 'memory'
      )
        throw new Error(`require: invalid or reserved dependency ${name}`);
      const entry = object(raw, `require.${name}`);
      unknownKeys(entry, ['contract', 'binding_schema'], `require.${name}`);
      if (entry.binding_schema !== undefined)
        bindingSchemas[name] = schema(
          entry.binding_schema,
          `require.${name}.binding_schema`,
          true,
        );
      const contractId = string(entry.contract, `require.${name}.contract`);
      if (!options.contracts)
        throw new Error(
          `require.${name}: contract resolver is required for ${contractId}`,
        );
      try {
        requirements[name] = freezeSnapshot(
          structuredClone(options.contracts.contract(contractId)),
        );
      } catch (error) {
        throw new Error(
          `require.${name}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    }
    this.requirements = Object.freeze(requirements);
    this.bindingSchemas = Object.freeze(bindingSchemas);
    this.defaults = freezeSnapshot(
      object(policy.defaults === undefined ? {} : policy.defaults, 'defaults'),
    );
    unknownKeys(
      this.defaults,
      ['bindings', 'memory', 'reflection'],
      'defaults',
    );
    for (const kind of ['memory', 'reflection'] as const)
      if (this.defaults[kind] !== undefined)
        validate(
          kind === 'memory'
            ? policyMemorySchema
            : runtimeEvolutionDeclarationSchema,
          this.defaults[kind],
          `defaults.${kind}`,
        );
    for (const [name, raw] of Object.entries(
      object(
        this.defaults.bindings === undefined ? {} : this.defaults.bindings,
        'defaults.bindings',
      ),
    )) {
      if (!Object.hasOwn(requirements, name))
        throw new Error(`Default binding ${name} is not declared in require`);
      const binding = object(raw, `defaults.bindings.${name}`);
      unknownKeys(binding, ['plugin', 'config'], `defaults.bindings.${name}`);
      if (binding.plugin !== undefined)
        string(binding.plugin, `defaults.bindings.${name}.plugin`);
      if (binding.config !== undefined)
        object(binding.config, `defaults.bindings.${name}.config`);
    }
    if (options.strategy) this.implementation = options.strategy;
    else if (program) this.implementation = program;
    else {
      const steps = parseSteps(policy.steps, 'policy');
      if (policy.output === undefined)
        throw new Error('policy.output is required');
      this.implementation = Object.freeze({
        kind: 'yaml',
        steps,
        output: freezeSnapshot(policy.output),
      });
    }
    if (policy.partial_output !== undefined) {
      const projection = object(policy.partial_output, 'partial_output');
      unknownKeys(projection, ['when', 'value', 'schema'], 'partial_output');
      if (projection.value === undefined)
        throw new Error('partial_output.value is required');
      this.partialOutput = freezeSnapshot({
        when: projection.when === undefined ? true : projection.when,
        value: projection.value,
        schema: schema(projection.schema, 'partial_output.schema'),
      });
    }
    this.flowIndex = options.strategy
      ? { locations: [] }
      : program
        ? freezeSnapshot({ locations: [], checkpoints: program.checkpoints })
        : compileFlow(this);
    this.digest = digest({ policy: this.toJSON(), contracts: requirements });
    Object.freeze(this);
  }

  static fromStrategy(
    value: unknown,
    sourcePath: string,
    contracts: ContractResolver,
    resourceDirectories?: ReadonlyMap<string, string>,
  ): Policy {
    if (
      !value ||
      typeof value !== 'object' ||
      !('run' in value) ||
      typeof value.run !== 'function'
    )
      throw new Error('policy.ts must export a Policy with run(ctx)');
    const run = value.run;
    const migrate = 'migrateState' in value ? value.migrateState : undefined;
    if (migrate !== undefined && typeof migrate !== 'function')
      throw new Error('Invalid Policy migrateState');
    const metadata = object(
      Object.fromEntries(
        Object.entries(value).filter(
          ([key]) => key !== 'run' && key !== 'migrateState',
        ),
      ),
    );
    const req = object(metadata.require ?? {});
    const configSchema = metadata.configSchema ??
      metadata.config_schema ?? {
        type: 'object',
        properties: Object.fromEntries(
          Object.entries(object(metadata.config ?? {})).map(([k, v]) => [
            k,
            { type: typeof v, default: v },
          ]),
        ),
      };
    const declaration = {
      schemaVersion: 'rsi.policy/v1',
      strategy: true,
      id: metadata.id ?? 'policy.local',
      ...(metadata.description !== undefined
        ? { description: metadata.description }
        : {}),
      input_schema: metadata.inputSchema ??
        metadata.input_schema ?? { type: 'object' },
      input: metadata.input ?? {},
      config_schema: configSchema,
      state: metadata.state ?? {},
      state_schema: metadata.stateSchema ??
        metadata.state_schema ?? { type: 'object' },
      output_schema: metadata.outputSchema ?? metadata.output_schema ?? true,
      require: Object.fromEntries(
        Object.entries(req).map(([k, v]) => [
          k,
          typeof v === 'string' ? { contract: v } : v,
        ]),
      ),
      defaults: metadata.defaults ?? {},
    };
    return new Policy(declaration, {
      contracts,
      sourcePath,
      resourceDirectories,
      strategy: {
        kind: 'strategy',
        run: async (ctx) => run(ctx),
        ...(typeof migrate === 'function'
          ? {
              migrateState: (previous: JsonObject) =>
                object(migrate(previous), 'migrateState output'),
            }
          : {}),
      },
    });
  }

  static async load(
    path: string,
    registry: ContractResolver,
    options?: { trust: 'strategy' },
  ): Promise<Policy> {
    if (
      !path.endsWith('.yaml') &&
      !path.endsWith('.yml') &&
      (!path.endsWith('.ts') || (path.endsWith('/policy.ts') && options))
    ) {
      const { Registry: RuntimeRegistry } = await import(
        '../registry/index.js'
      );
      if (!(registry instanceof RuntimeRegistry))
        throw new Error('Strategy requires Runtime registry');
      if (
        !options &&
        !registry
          .catalog()
          .policies.some((id) => resolve(registry.policy(id)) === resolve(path))
      )
        throw new Error(
          'Explicit Strategy trust required before module loading',
        );
      const { loadStrategyDirectory } = await import(
        '../loaders/strategy-directory.js'
      );
      const loaded = await loadStrategyDirectory(path, registry, {
        trust: 'strategy',
      });
      await loaded.registry.dispose();
      return loaded.policy;
    }
    if (path.endsWith('.ts'))
      return new Policy(
        { typescript: await readFile(path, 'utf8') },
        { sourcePath: path, contracts: registry },
      );
    const resourceDirectories = new Map<string, string>();
    const declaration = object(
      await readPolicyDocument(path, [], resourceDirectories),
      'policy',
    );
    if (declaration.typescript !== undefined)
      throw new Error('Use a .ts file for a TypeScript Policy');
    return new Policy(declaration, {
      resourceDirectories,
      sourcePath: path,
      contracts: registry,
    });
  }

  /** Recompile an editable body against the same declarations and resource origins. */
  withBody(body: JsonObject, plugins: JsonObject = {}): Policy {
    if (this.implementation.kind === 'typescript') {
      unknownKeys(body, ['source', 'state_schema'], 'TS Policy body');
      if (Object.keys(plugins).length)
        throw new Error('TS Policy cannot change plugin contracts');
      const revised = new Policy(
        {
          typescript: string(body.source),
          ...(this.legacyMemoryOptOut && { defaults: { memory: false } }),
        },
        {
          sourcePath: this.sourcePath,
          contracts: {
            contract: (id) => {
              const match = Object.values(this.requirements).find(
                (c) => c.id === id,
              );
              if (!match) throw new Error('Unknown Policy dependency ' + id);
              return match;
            },
          },
        },
      );
      const signature = (policy: Policy) =>
        digest({ ...policy.toJSON(), typescript: policy.checkpoints });
      if (
        signature(this) !== signature(revised) ||
        digest(body.state_schema ?? null) !== digest(this.stateSchema)
      )
        throw new Error(
          'TS Policy revision must preserve declarations and checkpoints',
        );
      return revised;
    }
    unknownKeys(
      body,
      ['steps', 'state', 'state_schema', 'output'],
      'Policy body',
    );
    const contracts = Object.values(this.requirements);
    const declaration = this.toJSON();
    const require = object(declaration.require ?? {});
    for (const [binding, entry] of Object.entries(plugins)) {
      if (binding === 'memory') continue;
      const contract = defineContract(object(entry).contract);
      const expected =
        this.requirements[binding] ??
        contracts.find((c) => c.id === contract.id);
      if (expected && digest(expected) !== digest(contract))
        throw new Error('Incompatible plugin contract ' + binding);
      if (!this.requirements[binding])
        require[binding] = { contract: contract.id };
      contracts.push(contract);
    }
    return new Policy(
      { ...declaration, ...body, require },
      {
        sourcePath: this.sourcePath,
        directory: this.directory,
        resourceDirectories: this.resourceDirectories,
        contracts: {
          contract(id) {
            const match = contracts.find((c) => c.id === id);
            if (!match) throw new Error('Unknown Policy dependency ' + id);
            return match;
          },
        },
      },
    );
  }

  /** Resolve runtime evolution resources relative to the YAML file that supplied each field, including local refs. */
  resourceDirectory(pointer: string): string {
    return this.resourceDirectories.get(pointer) ?? this.directory;
  }

  async execute(options: PolicyExecutionOptions): Promise<JsonValue> {
    return runPolicy(this, options);
  }

  toJSON(): JsonObject {
    return structuredClone({
      schemaVersion: 'rsi.policy/v1',
      id: this.id,
      ...(this.description === undefined
        ? {}
        : { description: this.description }),
      input_schema: this.inputSchema,
      config_schema: this.configSchema,
      state_schema: this.stateSchema,
      output_schema: this.outputSchema,
      input: this.inputDefaults,
      state: this.stateInitial,
      require: Object.fromEntries(
        Object.entries(this.requirements).map(([name, contract]) => [
          name,
          {
            contract: contract.id,
            ...(Object.hasOwn(this.bindingSchemas, name) && {
              binding_schema: this.bindingSchemas[name],
            }),
          },
        ]),
      ),
      defaults: this.defaults,
      ...(this.strategy
        ? { strategy: true }
        : this.implementation.kind === 'typescript'
          ? { typescript: this.implementation.source }
          : {
              steps: this.steps.map((step) => step.toJSON()),
              output: this.output,
            }),
      ...(this.partialOutput ? { partial_output: this.partialOutput } : {}),
    });
  }
}
