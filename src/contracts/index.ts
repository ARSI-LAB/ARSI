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

import './runtime/services.js';
import './runtime/execution.js';

export type { JsonValue, JsonObject, JsonSchema } from './json.js';
export { defineContract } from './contract.js';
export type { PluginContract } from './contract.js';
export * from './plugin-evolution.js';
export * from './evaluation-protocol.js';
export type { Operation, OperationDefinition } from './operation.js';
export type {
  DoctorBinding,
  DoctorCheck,
  DoctorContext,
  DoctorRecipe,
  DoctorRegistry,
  DoctorReport,
  DoctorResult,
  DoctorRule,
  OperationDoctor,
} from './doctor.js';
export type {
  Binding,
  BindingDeclaration,
  Recipe,
  RecipeDeclaration,
  WatchdogConfig,
} from './recipe.js';
export {
  bindingDeclarationSchema,
  recipeDeclarationSchema,
  watchdogConfigSchema,
} from './recipe.js';
export type {
  RuntimeEvolutionKind,
  RuntimeEvolutionEvidenceView,
  RuntimeEvolutionTrigger,
  RuntimeEvolutionBudget,
  RuntimeEvolutionDeclaration,
  MemoryConfiguration,
  ReflectionConfiguration,
} from './runtime-evolution.js';
export {
  runtimeEvolutionNames,
  runtimeEvolutionTriggerSchema,
  runtimeEvolutionDeclarationSchema,
  runtimeEvolutionFileSchema,
} from './runtime-evolution.js';
export type { Candidate } from './models/candidate.js';
export * from './models/measurement.js';
export type {
  Experience,
  Observation,
  MemoryMaterial,
  MemoryHit,
  MemoryChange,
  MemoryWrite,
} from './models/experience.js';
export {
  parseFileTree,
  type FileTreeFile,
  type FileTreeArtifact,
} from './models/file-tree.js';
export {
  OperationRejectedError,
  AgentOutputError,
  AgentSessionUnavailableError,
  AgentDeliveryIncompleteError,
} from './runtime/errors.js';
export { RuntimeContext } from './runtime/context.js';
export type { BudgetScope } from './runtime/execution.js';
export type {
  ArtifactStore,
  FactStore,
  Workspace,
  WorkspaceService,
} from './runtime/services.js';
export * from './runtime/events.js';
export * from './plugin-types/index.js';

export * from './models/agent-record.js';
export * from './runtime/agent-execution.js';
