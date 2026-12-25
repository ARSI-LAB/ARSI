import type { RuntimeEvolutionTrigger } from '../../contracts/runtime-evolution.js';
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
    return { on: 'after-step', every: 1, ...trigger };
  }
  if (trigger.step !== undefined) {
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
  return { on: 'loop', every: 1, ...trigger };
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
