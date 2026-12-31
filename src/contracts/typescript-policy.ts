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

import type { JsonObject, JsonSchema, JsonValue } from './json.js';
import type {
  GridProposerInput,
  GridProposerOutput,
} from './plugin-types/proposer-grid.js';
import type { ProposerInput, ProposerOutput } from './plugin-types/proposer.js';
import type {
  MetricSelectorInput,
  MetricSelectorOutput,
} from './plugin-types/selector-metrics.js';
import type {
  InferencebenchInput,
  InferencebenchOutput,
} from './plugin-types/inferencebench.js';
import type {
  AgentbenchInput,
  AgentbenchOutput,
} from './plugin-types/agentbench.js';
import type {
  OperatorbenchInput,
  OperatorbenchOutput,
} from './plugin-types/operatorbench.js';
import type { AgentInput, AgentOutput } from './plugin-types/agent.js';
import type { VerifierInput, VerifierOutput } from './plugin-types/verifier.js';
import type { BoardInput, BoardOutput } from './plugin-types/board.js';
import type { TeamMember, TeamOutput } from './plugin-types/team.js';
export type { JsonObject, JsonSchema, JsonValue, TeamMember, TeamOutput };
export { jsonArray, jsonObject } from './json.js';

type Contracts = {
  'contract.team': [Record<string, never>, TeamOutput];
  'contract.board': [BoardInput, BoardOutput];
  'contract.verifier': [VerifierInput, VerifierOutput];
  'contract.proposer': [ProposerInput, ProposerOutput];
  'contract.proposer-grid': [GridProposerInput, GridProposerOutput];
  'contract.selector-metrics': [MetricSelectorInput, MetricSelectorOutput];
  'contract.inferencebench': [InferencebenchInput, InferencebenchOutput];
  'contract.operatorbench': [OperatorbenchInput, OperatorbenchOutput];
  'contract.agentbench': [AgentbenchInput, AgentbenchOutput];
  'contract.agent': [AgentInput, AgentOutput];
};
type Operation<C> = C extends { contract: infer K }
  ? Operation<K>
  : C extends keyof Contracts
    ? Contracts[C]
    : [unknown, JsonObject];
export { definePlugin } from './operation.js';
import type { StrategyFacts, StrategyArtifacts } from './operation.js';
export type {
  StrategyFacts,
  StrategyArtifacts,
  PluginDefinition,
  PluginContext,
} from './operation.js';

type Requirements = Record<
  string,
  string | { contract: string; binding_schema?: JsonObject }
>;
type Scalar = string | number | boolean;
type ConfigDefaults = Record<string, Scalar>;
type Widen<T> = T extends string ? string : T extends number ? number : boolean;
type SchemaValue<S> = S extends { type: 'string' }
  ? string
  : S extends { type: 'integer' | 'number' }
    ? number
    : S extends { type: 'boolean' }
      ? boolean
      : S extends { type: 'null' }
        ? null
        : S extends { type: 'array'; items: infer Item }
          ? SchemaValue<Item>[]
          : S extends { type: 'object' }
            ? SchemaObject<S>
            : JsonValue;
type PresentKeys<S, P> =
  | (S extends { required: readonly (infer K)[] } ? K & keyof P : never)
  | {
      [K in keyof P]: P[K] extends { default: JsonValue } ? K : never;
    }[keyof P];
type SchemaObject<S> = S extends { properties: infer P }
  ? { [K in PresentKeys<S, P>]: SchemaValue<P[K]> } & {
      [K in Exclude<keyof P, PresentKeys<S, P>>]?: SchemaValue<P[K]>;
    }
  : JsonObject;

export interface PolicyInvokeOptions {
  signal?: AbortSignal;
  /** Run this call in a named Step nested under the current Step, if any. */
  step?: string;
}

export interface PolicyContext<
  R extends Requirements = Requirements,
  State extends object = JsonObject,
  Config extends object = JsonObject,
> {
  readonly input: Readonly<JsonObject>;
  readonly config: Readonly<Config>;
  readonly application: {
    readonly initialCandidate: string;
    readonly config?: JsonObject;
  };
  readonly signal: AbortSignal;
  readonly state: State;
  readonly workspace: string;
  readonly sharedWorkspace: string;
  readonly facts: StrategyFacts;
  readonly artifacts: StrategyArtifacts;
  readonly session: {
    readonly current: string;
    readonly resumable?: { id: string; name: string };
    start(name: string): Promise<void>;
    resume(id: string): Promise<void>;
    end(): Promise<void>;
    run<T>(name: string, callback: () => Promise<T>): Promise<T>;
  };
  readonly memory: {
    write(note: {
      id: string;
      text: string;
      refs?: readonly string[];
    }): Promise<void>;
  };
  invoke<K extends keyof R & string>(
    binding: K,
    input: Operation<R[K]>[0],
    options?: PolicyInvokeOptions,
  ): Promise<Operation<R[K]>[1]>;
  invoke<T = JsonObject>(
    binding: string,
    input: unknown,
    options?: PolicyInvokeOptions,
  ): Promise<T>;
  step<T>(name: string, callback: () => T | Promise<T>): Promise<T>;
  once<T extends JsonValue>(
    key: string,
    initialize: () => T | Promise<T>,
  ): Promise<T>;
  checkpoint(name?: string): Promise<void>;
  safePoint(): Promise<void>;
  yield(): Promise<void>;
  reportProgress(progress: {
    name: string;
    current: number;
    total?: number;
  }): void;
}
export interface PolicyDefinition<
  R extends Requirements = Requirements,
  State extends object = JsonObject,
  Config extends ConfigDefaults = ConfigDefaults,
  Schema extends JsonObject = JsonObject,
> {
  id?: string;
  description?: string;
  require?: R;
  inputSchema?: JsonObject;
  input?: JsonObject;
  config?: Config;
  configSchema?: Schema;
  stateSchema?: JsonObject;
  state?: State;
  outputSchema?: JsonSchema;
  defaults?: JsonObject;
  migrateState?(previous: JsonObject): State;
  run(
    ctx: PolicyContext<
      R,
      State,
      string extends keyof Config
        ? SchemaObject<Schema>
        : { [K in keyof Config]: Widen<Config[K]> }
    >,
  ): Promise<JsonValue | object>;
}
export function definePolicy<
  const R extends Requirements = Requirements,
  State extends object = JsonObject,
  const Config extends ConfigDefaults = ConfigDefaults,
  const Schema extends JsonObject = JsonObject,
>(
  definition: PolicyDefinition<R, State, Config, Schema>,
): PolicyDefinition<R, State, Config, Schema> {
  return definition;
}

export function defineBindings<T>(entries: T): T {
  return entries;
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}
function mergeBinding(base: unknown, over: unknown): unknown {
  if (!record(base) || !record(over)) return over;
  if (Object.hasOwn(over, 'plugin') && base.plugin !== over.plugin) return over;
  const merged = { ...base };
  for (const [key, value] of Object.entries(over)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key))
      throw new Error('Invalid binding key');
    merged[key] = mergeBinding(base[key], value);
  }
  return merged;
}
export function overrideBindings<D extends object, O extends object>(
  defaults: D,
  overrides: O,
): Omit<D, keyof O> & O {
  return mergeBinding(defaults, overrides) as Omit<D, keyof O> & O;
}
