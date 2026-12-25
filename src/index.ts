export type {
  RuntimeFactStore,
  AttemptWrite,
  OperationCharge,
} from './runtime/storage/experiment-records.js';
export { doctor, type DoctorOptions } from './runtime/doctor/index.js';
export {
  createRuntime,
  type Runtime,
  type HostContext,
  type RuntimeOptions,
} from './runtime/context.js';
export { Registry } from './runtime/registry/index.js';
export { Manager } from './runtime/manager/index.js';
export {
  backfillMemory,
  type MemoryBackfillOptions,
} from './runtime/evolution/memory-backfill.js';
export {
  Policy,
  evaluateTemplate,
  type ContractResolver,
  type PolicyOptions,
} from './runtime/policy/index.js';
export { defineContract } from './contracts/contract.js';
export { RuntimeContext } from './contracts/runtime/context.js';
export {
  invokeAgentWithResult,
  type AgentResultSpec,
} from './shared/agent-result.js';
export * from './contracts/plugin-types/index.js';
export type * from './contracts/index.js';
export {
  runtimeEvolutionNames,
  runtimeEvolutionTriggerSchema,
  runtimeEvolutionDeclarationSchema,
  runtimeEvolutionFileSchema,
} from './contracts/runtime-evolution.js';
export {
  prepareAgentProject,
  type AgentRole,
} from './plugins/shared/agent-editing/project.js';

export { Recipe } from './runtime/loaders/recipe.js';
export { Binding } from './runtime/loaders/binding.js';
export {
  InvokeStep,
  StateStep,
  IfStep,
  LoopStep,
  ForEachStep,
  ControlStep,
} from './runtime/policy/steps.js';

// Extensions can request edits without committing candidates before domain validation.
export {
  requestFileEdit,
  agentConfigSchema,
} from './plugins/shared/agent-editing/index.js';

export type {
  AttemptSummary,
  CallDetail,
  CallTrace,
  CallInstructions,
  HistoryChange,
  HistoryPage,
  ExperimentUpdates,
} from './contracts/observation.js';
