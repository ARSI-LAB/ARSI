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
  RuntimeEvolutionKind,
  RuntimeEvolutionTrigger,
} from '../../contracts/runtime-evolution.js';
import type { Step } from '../policy/steps.js';

export interface StepLocation {
  step: Step;
  location: string;
  parallel: boolean;
}
export interface FlowIndex {
  checkpoints?: readonly string[];
  locations: readonly StepLocation[];
}

export function stepLocations(index: FlowIndex, id: string): StepLocation[] {
  const matches = index.locations.filter((entry) => entry.step.id === id);
  if (!matches.length) throw new Error('Unknown runtime evolution step ' + id);
  return matches;
}
export function compileTrigger(
  kind: RuntimeEvolutionKind,
  trigger: Partial<RuntimeEvolutionTrigger>,
  index: FlowIndex,
): RuntimeEvolutionTrigger {
  if (
    (trigger.step !== undefined) !==
    (trigger.on === 'after-step' || trigger.on === 'before-step')
  )
    throw new Error(
      'trigger.step is required exactly for before-step and after-step',
    );
  if (index.checkpoints && trigger.step !== undefined) {
    if (
      trigger.on !== 'after-step' ||
      !index.checkpoints.includes(trigger.step)
    )
      throw new Error(
        'Expected after-step with a declared TS checkpoint: ' + trigger.step,
      );
  } else if (trigger.step !== undefined) {
    const matches = stepLocations(index, trigger.step);
    if (matches.length !== 1)
      throw new Error(
        'Ambiguous runtime evolution trigger.step: ' + trigger.step,
      );
    if (matches.some((match) => match.parallel))
      throw new Error(
        'Runtime evolution trigger inside a parallel foreach: ' + trigger.step,
      );
  }
  if (kind === 'memory' && trigger.on === 'before-step')
    throw new Error('Memory cannot run before a step');
  if (
    trigger.on === 'policy-completed' ||
    (kind === 'memory' && !trigger.on && trigger.every === undefined)
  ) {
    if (
      kind !== 'memory' ||
      (trigger.every !== undefined && trigger.every !== 1)
    )
      throw new Error('Invalid policy-completed trigger');
    return { on: 'policy-completed', every: 1 };
  }
  return { on: 'loop', every: kind === 'reflection' ? 3 : 1, ...trigger };
}
/** Match a canonical AST location, preserving IDs even when they resemble runtime path segments. */
export function matchesStepPath(path: string, location: string): boolean {
  const stable = path.split('/');
  const parts = location.split('/');
  let cursor = 0;
  for (let index = 0; index < parts.length; ) {
    if (
      parts[index++] !== 'steps' ||
      (cursor === 0 && stable[cursor++] !== 'steps')
    )
      return false;
    if (parts[index++] !== stable[cursor++]) return false;
    if (index === parts.length) return true;
    if (parts[index] === 'then' || parts[index] === 'else') {
      if (stable[cursor++] !== parts[index++]) return false;
    } else if (
      !/^(?:iteration-\d+|key-[a-f0-9]{64})$/.test(stable[cursor++] ?? '')
    )
      return false;
  }
  return cursor === stable.length;
}
