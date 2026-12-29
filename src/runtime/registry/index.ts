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

import { createIsolatedInstance } from '../manager/instances.js';
import { managedAgentOperation } from '../services/agent-execution/task.js';
import { agentContract } from '../../contracts/plugin-types/agent.js';
import { applicationContract } from '../../contracts/plugin-types/application.js';
import { Context } from '@deepseek-ai/cordis';
import type {
  JsonObject,
  JsonValue,
  Operation,
  OperationDefinition,
  RuntimeContext,
} from '../../contracts/index.js';
import {
  defineContract,
  type PluginContract,
} from '../../contracts/contract.js';
import {
  parseConfig,
  validate,
  validateResolved,
} from '../../shared/schema.js';
import { json, digest, object } from '../../shared/json.js';
import {
  agentExecutionTimeoutMs,
  withAgentExecutionTimeout,
} from '../../shared/agent-deadline.js';

interface Registration {
  definition: OperationDefinition;
  createManaged(
    config: JsonObject,
    context: RuntimeContext,
  ): Promise<Operation>;
  implementationId: string;
}

export class Registry {
  readonly context = new Context();
  private readonly registrations = new Map<string, Registration>();
  private readonly policyFiles = new Map<string, string>();
  private readonly references = new Map<string, number>();
  private readonly contracts = new Map<string, PluginContract>();
  registerContract(value: PluginContract): PluginContract {
    const contract = defineContract(value);
    const previous = this.contracts.get(contract.id);
    if (previous && digest(previous) !== digest(contract))
      throw new Error(`Conflicting contract declaration ${contract.id}`);
    if (previous) return previous;
    this.contracts.set(contract.id, contract);
    return contract;
  }
  /** Copy trusted registrations once before applying experiment-local revisions. */
  experimentView(): Registry {
    const view = new Registry();
    for (const [k, v] of this.registrations) view.registrations.set(k, v);
    for (const [k, v] of this.contracts) view.contracts.set(k, v);
    for (const [k, v] of this.policyFiles) view.policyFiles.set(k, v);
    return view;
  }
  /** Install an already prepared definition without rewrapping it or losing native metadata. */
  adoptOperation(staging: Registry, id: string): () => void {
    const registration = staging.registration(id);
    if (this.policyFiles.has(id)) throw new Error('Duplicate ID ' + id);
    const previous = this.registrations.get(id);
    const { contract } = registration.definition;
    this.registerContract(contract);
    this.registrations.set(id, registration);
    return () => {
      if (this.registrations.get(id) !== registration) return;
      if (previous) this.registrations.set(id, previous);
      else this.registrations.delete(id);
    };
  }
  findContract(id: string): PluginContract | undefined {
    return this.contracts.get(id);
  }
  contract(id: string): PluginContract {
    const contract = this.contracts.get(id);
    if (!contract) throw new Error(`Unknown contract ${id}`);
    return contract;
  }
  assertContract(
    required: PluginContract,
    pluginId: string,
    binding: string,
  ): void {
    const actual = this.get(pluginId).contract;
    if (required.id !== actual.id || digest(required) !== digest(actual))
      throw new Error(
        `Binding ${binding}: requires contract ${required.id}, but ${pluginId} implements ${actual.id} with different type or schemas`,
      );
  }
  constructor() {
    this.context.provide('rsiRegistry', this);
  }
  retain(id: string): () => void {
    this.get(id);
    this.references.set(id, (this.references.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.references.set(id, (this.references.get(id) ?? 1) - 1);
    };
  }
  registerOperation<
    I extends JsonValue,
    O extends JsonValue,
    C extends JsonObject,
  >(definition: OperationDefinition<I, O, C>): () => void {
    const unknown = Object.keys(definition).find(
      (key) =>
        ![
          'id',
          'description',
          'contract',
          'configSchema',
          'implementationDigest',
          'evaluationResources',
          'concurrency',
          'create',
        ].includes(key),
    );
    if (unknown) throw new Error(`Plugin definition: unknown field ${unknown}`);
    if (typeof definition.create !== 'function')
      throw new Error(`Plugin ${definition.id}: create must be a function`);
    if (
      this.registrations.has(definition.id) ||
      this.policyFiles.has(definition.id)
    )
      throw new Error(`Duplicate ID ${definition.id}`);
    const contract = this.registerContract(definition.contract);
    const create = async (
      config: JsonObject,
      services: RuntimeContext,
      resolved = false,
    ): Promise<Operation> => {
      json(config);
      const configuration = parseConfig<C>(
        definition.configSchema,
        config,
        'plugin config',
        resolved ? validateResolved : validate,
      );
      const timeoutMs =
        contract.id === agentContract.id
          ? agentExecutionTimeoutMs(definition.configSchema, configuration)
          : undefined;
      const instantiate = async (
        runtime: RuntimeContext,
      ): Promise<Operation> => {
        const operation = await definition.create(configuration, runtime);
        return contract.id === agentContract.id
          ? withAgentExecutionTimeout(
              managedAgentOperation(operation),
              timeoutMs,
            )
          : operation;
      };
      if (services.event) return instantiate(services);
      const context = services.extend({
        bindingId: services.bindingId ?? definition.id,
      });
      return (await createIsolatedInstance(context, instantiate)).operation;
    };
    const registered: OperationDefinition = {
      ...definition,
      contract,
      async create(config, services) {
        const operation = await create(config, services);
        return {
          async execute(input, context) {
            json(input);
            validate(contract.input_schema, input, 'plugin input');
            if (contract.id === applicationContract.id)
              context.signal?.throwIfAborted();
            const output = await operation.execute(input as I, context);
            json(output);
            validate(contract.output_schema, output, 'plugin output');
            if (
              contract.id === applicationContract.id &&
              object(output).action !== object(input).action
            )
              throw new Error('Application returned wrong action');
            return output;
          },
          dispose: () => operation.dispose(),
        };
      },
    };
    const registration: Registration = {
      definition: registered,
      createManaged: (config, context) =>
        create(
          config,
          context,
          !!context.bindingId && !context.bindingId.startsWith('_'),
        ),
      implementationId:
        definition.implementationDigest ??
        digest({
          factory: definition.create.toString(),
          ...(definition.evaluationResources
            ? { evaluationResources: definition.evaluationResources.toString() }
            : {}),
          contract,
          config: definition.configSchema,
        }),
    };
    this.registrations.set(definition.id, registration);
    const fiber = this.context.plugin({
      name: definition.id,
      apply: (ctx: Context) => {
        ctx.provide(definition.id, registered);
        ctx.effect(() => () => {
          if (this.registrations.get(definition.id) === registration)
            this.registrations.delete(definition.id);
        });
      },
    });
    return () => {
      if (this.registrations.get(definition.id) !== registration) return;
      if (this.references.get(definition.id))
        throw new Error(`Plugin ${definition.id} is still in use`);
      this.registrations.delete(definition.id);
      void fiber.dispose();
    };
  }
  registerPolicy(id: string, path: string): void {
    if (this.registrations.has(id) || this.policyFiles.has(id))
      throw new Error(`Duplicate ID ${id}`);
    this.policyFiles.set(id, path);
  }
  get(id: string): OperationDefinition {
    return this.registration(id).definition;
  }
  /** Internal Manager factory: config is checked; CallExecutor owns IO validation and receipts. */
  createManagedOperation(
    id: string,
    config: JsonObject,
    context: RuntimeContext,
  ): Promise<Operation> {
    return this.registration(id).createManaged(config, context);
  }
  private registration(id: string): Registration {
    const registration = this.registrations.get(id);
    if (!registration) throw new Error(`Unknown plugin ${id}`);
    return registration;
  }
  policy(id: string): string {
    const path = this.policyFiles.get(id);
    if (!path) throw new Error(`Unknown policy ${id}`);
    return path;
  }
  catalog(): { plugins: string[]; policies: string[] } {
    return {
      plugins: [...this.registrations.keys()],
      policies: [...this.policyFiles.keys()],
    };
  }
  identity(id: string): string {
    const registration = this.registration(id);
    const d = registration.definition;
    return digest({
      id,
      contract: d.contract,
      config: d.configSchema,
      implementation: registration.implementationId,
    });
  }
  async dispose(): Promise<void> {
    if ([...this.references.values()].some((count) => count > 0))
      throw new Error('Runtime plugins are still in use');
    await this.context.fiber.dispose();
    this.registrations.clear();
    this.policyFiles.clear();
    this.contracts.clear();
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    rsiRegistry: Registry;
  }
}
