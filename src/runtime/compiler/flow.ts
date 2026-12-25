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
  JsonObject,
  JsonSchema,
  PluginContract,
} from '../../contracts/index.js';
import { scopeRoots, validateTemplate, type Scope } from './scope.js';
import {
  ForEachStep,
  IfStep,
  LoopStep,
  type Step,
  type StepValidationContext,
  type Template,
} from '../policy/steps.js';
import { type FlowIndex, type StepLocation } from '../evolution/trigger.js';

export interface ContinuationScope {
  next: number;
  completed: ReadonlySet<string>;
  active?: string;
  branch?: string;
}

export function compileFlow(
  policy: {
    inputDefaults: JsonObject;
    stateInitial: JsonObject;
    stateSchema: JsonSchema;
    steps: readonly Step[];
    output: Template;
    partialOutput?: { when: Template; value: Template };
    requirements: Readonly<Record<string, PluginContract>>;
    defaults: JsonObject;
  },
  continuation?: ReadonlyMap<string, ContinuationScope>,
): FlowIndex {
  const locations: StepLocation[] = [];
  const base: Scope = {
    names: scopeRoots,
    frames: [],
    parallel: false,
    loopDepth: 0,
  };
  validateTemplate(
    policy.inputDefaults,
    { ...base, names: ['application', 'config'] },
    'policy.input',
  );
  validateTemplate(
    policy.stateInitial,
    { ...base, names: ['application', 'config', 'input'] },
    'policy.state',
  );
  function visit(
    steps: readonly Step[],
    scope: Scope,
    label: string,
    output?: Template,
    possiblyParallel = false,
  ): Scope {
    const completed = new Set<string>();
    const cursor = continuation?.get(label);
    const local = {
      ...scope,
      frames: [
        ...scope.frames,
        { declared: new Set(steps.map((step) => step.id)), completed },
      ],
    };
    for (const [index, step] of steps.entries()) {
      const active = cursor?.active === step.id;
      if (cursor && index < cursor.next && !active) {
        if (cursor.completed.has(step.id)) completed.add(step.id);
        continue;
      }
      const context: StepValidationContext = {
        label: `${label}/${step.id}`,
        requirements: policy.requirements,
        stateSchema: policy.stateSchema,
        parallel: local.parallel,
        loopDepth: local.loopDepth,
        names: local.names,
        validateTemplate(template, locals = []) {
          if (active && step instanceof IfStep) return;
          if (active && step instanceof ForEachStep) return;
          validateTemplate(template, local, this.label, locals);
        },
        validateSteps(children, options) {
          if (
            active &&
            step instanceof IfStep &&
            cursor?.branch !== options.scope
          )
            return;
          visit(
            children,
            {
              ...local,
              names: [...local.names, ...(options.locals ?? [])],
              parallel: local.parallel || (options.parallel ?? false),
              loopDepth: options.loopDepth ?? local.loopDepth,
            },
            options.scope === 'then' || options.scope === 'else'
              ? `${this.label}/${options.scope}/steps`
              : `${this.label}/steps`,
            options.output,
            possiblyParallel ||
              (step instanceof ForEachStep && step.concurrency !== 1),
          );
        },
      };
      step.validate(context);
      // Later iterations run the whole body but still see this visit's outer frames.
      if (
        active &&
        (step instanceof LoopStep || step instanceof ForEachStep) &&
        cursor?.branch
      ) {
        visit(
          step.steps,
          {
            ...local,
            names: [
              ...local.names,
              step instanceof LoopStep ? 'loop' : step.itemName,
            ],
            loopDepth: step instanceof LoopStep ? local.loopDepth + 1 : 0,
          },
          `${context.label}/future/steps`,
          step instanceof ForEachStep ? step.output : undefined,
        );
      }
      if (step.type !== 'control') completed.add(step.id);
      locations.push({
        step,
        location: context.label,
        parallel: possiblyParallel,
      });
    }
    if (output !== undefined)
      validateTemplate(output, local, `${label}.output`);
    return local;
  }
  const scope = visit(policy.steps, base, 'steps', policy.output);
  if (policy.partialOutput) {
    validateTemplate(policy.partialOutput.when, scope, 'partial_output.when');
    validateTemplate(policy.partialOutput.value, scope, 'partial_output.value');
  }
  return { locations };
}
