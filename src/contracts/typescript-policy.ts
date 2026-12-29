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

import type {
  MetricAnalyzerInput,
  MetricAnalyzerOutput,
} from './plugin-types/analyzer-metrics.js';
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
export type { JsonObject, JsonSchema, JsonValue };

type Contracts = {
  'contract.analyzer-metrics': [MetricAnalyzerInput, MetricAnalyzerOutput];
  'contract.verifier': [VerifierInput, VerifierOutput];
  'contract.proposer': [ProposerInput, ProposerOutput];
  'contract.proposer-grid': [GridProposerInput, GridProposerOutput];
  'contract.selector-metrics': [MetricSelectorInput, MetricSelectorOutput];
  'contract.inferencebench': [InferencebenchInput, InferencebenchOutput];
  'contract.operatorbench': [OperatorbenchInput, OperatorbenchOutput];
  'contract.agentbench': [AgentbenchInput, AgentbenchOutput];
  'contract.agent': [AgentInput, AgentOutput];
};
type Operation<C> = C extends keyof Contracts
  ? Contracts[C]
  : [JsonValue, JsonValue];
declare const marker: unique symbol;
interface Checkpoint<Name extends string = string> {
  readonly [marker]: Name;
}
type Requirements = Record<string, string>;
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

export interface PolicyContext<
  R extends Requirements,
  State extends object = JsonObject,
  Name extends string = string,
  Config extends object = JsonObject,
> {
  readonly input: Readonly<JsonObject>;
  readonly config: Readonly<Config>;
  readonly application: { readonly initialCandidate: string };
  readonly signal: AbortSignal;
  readonly resume?: { readonly name: Name; readonly state: Readonly<State> };
  /** Group subsequent managed calls. Await all operations before changing groups. */
  readonly session: {
    start(id: string): Promise<void>;
    end(): Promise<void>;
  };
  /** Journal a deterministic note. Only candidate and measurement references from this experiment are accepted. */
  readonly memory: {
    write(note: {
      id: string;
      text: string;
      refs?: readonly string[];
    }): Promise<void>;
  };
  /** Calls settle independently. Join all outstanding calls before checkpoint or return. */
  invoke<K extends keyof R & string>(
    binding: K,
    input: Operation<R[K]>[0],
    options?: { id: string },
  ): Promise<Operation<R[K]>[1]>;
  /** Return this token immediately. The next invocation receives a JSON copy of state. */
  checkpoint(
    state: 'round-end' extends Name ? NoInfer<State> : never,
  ): Checkpoint<'round-end'>;
  checkpoint<N extends NoInfer<Name>>(
    name: N,
    state: NoInfer<State>,
  ): Checkpoint<N>;
}
export interface PolicyDefinition<
  R extends Requirements,
  State extends object = JsonObject,
  Name extends string = string,
  Config extends ConfigDefaults = ConfigDefaults,
  Schema extends JsonObject = JsonObject,
> {
  id: string;
  description?: string;
  require: R;
  inputSchema?: JsonObject;
  input?: JsonObject;
  config?: Config;
  configSchema?: Schema;
  stateSchema?: JsonObject;
  checkpoints?: Name[];
  outputSchema?: JsonSchema;
  defaults?: JsonObject;
  /** The first call receives undefined. Later calls receive an owned copy of the saved state. */
  run: (
    ctx: PolicyContext<
      R,
      NoInfer<State>,
      Name,
      string extends keyof Config
        ? SchemaObject<Schema>
        : { [K in keyof Config]: Widen<Config[K]> }
    >,
    state?: State,
  ) => Promise<JsonValue | object>;
}
/** Single-file Policy entrypoint. Metadata must be JSON literals for static loading. */
export function definePolicy<
  const R extends Requirements,
  State extends object = JsonObject,
  Name extends string = string,
  const Config extends ConfigDefaults = ConfigDefaults,
  const Schema extends JsonObject = JsonObject,
>(
  definition: PolicyDefinition<R, State, Name, Config, Schema>,
): PolicyDefinition<R, State, Name, Config, Schema> {
  return definition;
}
