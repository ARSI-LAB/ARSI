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
