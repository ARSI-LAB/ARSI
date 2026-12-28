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

import type { PluginContract } from './contract.js';
import type { JsonObject } from './json.js';
import type { OperationDefinition } from './operation.js';
import type { RuntimeContext } from './runtime/context.js';

export interface DoctorCheck {
  id: string;
  binding?: string;
  pluginId?: string;
  status: 'passed' | 'failed' | 'unchecked';
  reason?: string;
  /** Observations establish only the scope described by this check. */
  details?: JsonObject;
}

export interface DoctorResult {
  checks: {
    id: string;
    status: 'passed' | 'failed' | 'unchecked';
    reason?: string;
    details?: JsonObject;
  }[];
}

export interface DoctorRule {
  id: string;
  /** A completed probe may still lack evidence for either success or failure. */
  check?: (
    signal: AbortSignal,
  ) => boolean | 'unchecked' | Promise<boolean | 'unchecked'>;
  reason: string;
  details?: JsonObject;
  /** null delegates time limits to a native diagnostic workflow. */
  timeoutMs?: number | null;
}

export interface DoctorReport {
  recipeId: string | null;
  checks: DoctorCheck[];
}

export interface DoctorBinding<C extends JsonObject = JsonObject> {
  readonly name: string;
  readonly pluginId: string;
  readonly config: C;
  readonly definition: OperationDefinition;
}

/** Effective bindings and Policy configuration; shared by the temporary diagnostic instances. */
export interface DoctorRecipe {
  readonly application: DoctorBinding;
  readonly bindings: Readonly<Record<string, DoctorBinding>>;
  readonly policyConfig: JsonObject;
}

/** Registration queries available to diagnostics without a concrete Registry dependency. */
export interface DoctorRegistry {
  get(id: string): OperationDefinition;
  assertContract(
    required: PluginContract,
    pluginId: string,
    binding: string,
  ): void;
}

/** The runner owns temporary storage, result aggregation and redaction. */
export interface DoctorContext<C extends JsonObject = JsonObject> {
  readonly binding: DoctorBinding<C>;
  readonly recipe: DoctorRecipe;
  readonly registry: DoctorRegistry;
  readonly runtime: RuntimeContext;
  readonly directory: string;
  readonly signal: AbortSignal;
}

/** A handler for the binding instance’s `rsi/doctor` event. */
export type OperationDoctor<C extends JsonObject = JsonObject> = (
  context: DoctorContext<C>,
) => DoctorRule[] | Promise<DoctorRule[]>;
