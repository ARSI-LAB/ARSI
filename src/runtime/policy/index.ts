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

export { Policy } from './policy.js';
export type { ContractResolver, CompilePolicyOptions } from './policy.js';
export { evaluateTemplate } from './expression.js';
export {
  InvokeStep,
  StateStep,
  IfStep,
  LoopStep,
  ForEachStep,
  ControlStep,
  type Step,
  type StepType,
  type StepResult,
  type StepBlock,
  type StepContext,
  type StepValidationContext,
  type ControlAction,
  type Template,
} from './steps.js';
export type { PolicyOptions } from './executor.js';
