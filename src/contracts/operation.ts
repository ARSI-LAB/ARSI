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
import type { PluginContract } from './contract.js';
import type { RuntimeContext } from './runtime/context.js';
import { gridProposerContract } from './plugin-types/proposer-grid.js';

/** Only a contract can say whether a validated reply exhausts the operation. */
export function isExhaustedResult(
  contract: PluginContract,
  result: JsonValue,
): boolean {
  return (
    contract.id === gridProposerContract.id &&
    result !== null &&
    typeof result === 'object' &&
    !Array.isArray(result) &&
    result.status === 'exhausted'
  );
}

/** A concrete plugin uses the input and output types owned by its public contract. */
export interface Operation<
  I extends JsonValue = JsonValue,
  O extends JsonValue = JsonValue,
> {
  execute(input: I, context: RuntimeContext): Promise<O>;
  dispose(): Promise<void>;
}
/** C describes supplied configuration; fields with Schema defaults may be optional. */
export interface OperationDefinition<
  I extends JsonValue = JsonValue,
  O extends JsonValue = JsonValue,
  C extends JsonObject = JsonObject,
> {
  id: string;
  description?: string;
  implementationDigest?: string;
  capabilities?: import('./plugin-evolution.js').PluginCapabilities;
  concurrency?: { maxInFlight: number };
  contract: PluginContract;
  configSchema: JsonSchema;
  /** Trusted evaluator adapters can identify local scoring inputs inside opaque SDK configuration. */
  evaluationResources?(config: JsonObject): readonly {
    pointer: string;
    reference: string;
    kind: 'file' | 'directory';
  }[];
  create(config: C, context: RuntimeContext<C>): Promise<Operation<I, O>>;
}

export type StrategyFactKind =
  | 'calls'
  | 'candidates'
  | 'measurements'
  | 'acceptance';
export interface StrategyFactFilters {
  binding?: string;
  status?: string;
  sessionId?: string;
  step?: string;
  offset?: number;
  limit?: number;
}

/** Queries apply the current delivery and task boundaries before any filters. */
export interface StrategyFacts {
  get(kind: StrategyFactKind, id: string): Promise<JsonObject | undefined>;
  list(
    kind: StrategyFactKind,
    filters?: StrategyFactFilters,
  ): Promise<JsonObject[]>;
  iterate(
    kind: StrategyFactKind,
    filters?: StrategyFactFilters,
  ): AsyncIterable<JsonObject>;
}

export interface StrategyArtifacts {
  put(value: JsonValue): Promise<string>;
  read(ref: string): Promise<JsonValue>;
}

export interface PluginHandle {
  invoke<T = JsonObject>(
    input: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<T>;
}

/** Per-call access to a Strategy binding. Only state is checkpointed. */
export interface PluginContext<C extends JsonObject = JsonObject> {
  readonly config: Readonly<C>;
  readonly state: JsonObject;
  readonly workspace: string;
  readonly sharedWorkspace: string;
  readonly signal: AbortSignal;
  readonly experimentId: string;
  readonly callId: string;
  readonly bindingId: string;
  readonly idempotencyKey: string;
  readonly facts: StrategyFacts;
  readonly artifacts: StrategyArtifacts;
  readonly services: Readonly<Record<string, PluginHandle>>;
  invoke<T = JsonObject>(
    binding: string,
    input: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<T>;
  application(input: JsonObject): Promise<JsonObject>;
  applicationMetadata(): Promise<JsonObject>;
  recordMeasurement(value: JsonObject): Promise<string>;
  charge(metric: string, amount: number): Promise<void>;
  withInstance<T>(
    candidateRef: string,
    capability: string,
    use: (execution: JsonObject) => Promise<T>,
  ): Promise<T>;
}

interface PluginInstance<I, O, C extends JsonObject> {
  execute(input: I, context: PluginContext<C>): O | Promise<O>;
  dispose?(): void | Promise<void>;
}

/** A factory can register subscriptions during preparation. Production handles are supplied only to execute. */
export type PluginDefinition<
  I = JsonObject,
  O = unknown,
  C extends JsonObject = JsonObject,
> = {
  id?: string;
  description?: string;
  contract?: PluginContract;
  configSchema?: JsonSchema;
  concurrency?: number;
  inject?: readonly string[];
  observe?(call: { input: I; output: O }): JsonValue;
  migrateState?(previous: JsonObject): JsonObject;
} & (
  | PluginInstance<I, O, C>
  | {
      create(
        config: C,
        context: Pick<RuntimeContext, 'bindingId' | 'event' | 'signal'>,
      ): PluginInstance<I, O, C> | Promise<PluginInstance<I, O, C>>;
    }
);

/** Keep definitions inert until the Runtime prepares a binding. */
export function definePlugin<
  I = JsonObject,
  O = unknown,
  C extends JsonObject = JsonObject,
>(definition: PluginDefinition<I, O, C>): PluginDefinition<I, O, C> {
  return definition;
}
