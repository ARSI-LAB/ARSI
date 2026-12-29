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

import type { JsonObject, JsonValue } from '../../contracts/index.js';
import { AgentDeliveryIncompleteError } from '../../contracts/runtime/errors.js';
import {
  canonical,
  freezeSnapshot,
  object,
  strings,
} from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { readStepResult } from './checkpoint.js';
import type { ExecutionFrame } from './continuation.js';
import type { PolicyRuntime } from './executor.js';
import { evaluateTemplate } from './expression.js';
import { PolicySources } from './sources.js';
import type {
  ItemResult,
  Step,
  StepContext,
  StepResult,
  Template,
} from './steps.js';

interface Environment {
  frames: readonly ExecutionFrame[];
  locals: JsonObject;
  control?: string[];
  branches?: string[];
  returned?: Set<string>;
}

function changedFields(
  before: JsonObject,
  after: JsonObject,
  explicit: readonly string[] = [],
): JsonObject {
  const result: JsonObject = {};
  for (const [key, value] of Object.entries(after))
    if (
      explicit.includes(key) ||
      !Object.hasOwn(before, key) ||
      canonical(before[key]) !== canonical(value)
    )
      result[key] = structuredClone(value);
  return result;
}
/** The Policy finished its steps but a confirmed Agent rejection left a required output unavailable. */
export class PolicyOutputUnavailableError extends Error {}

/** A lazy output lets an unrelated step, or an unselected expression branch, proceed. */
export function unavailableStep(reason: string): JsonObject {
  return Object.freeze({
    status: 'unavailable',
    reason,
    get output(): never {
      throw new PolicyOutputUnavailableError(reason);
    },
  });
}

/** Indexing a successful slot is independent of missing siblings. Reading the entire array visits them all. */
export function partialForEachStep(items: ItemResult[]): JsonObject {
  const output: JsonValue[] = [];
  for (const [index, item] of items.entries()) {
    if (item.kind === 'completed') output[index] = structuredClone(item.output);
    else
      Object.defineProperty(output, index, {
        enumerable: true,
        get() {
          throw new PolicyOutputUnavailableError(item.reason);
        },
      });
  }
  return { status: 'partial', output };
}

/** Only the YAML interpreter needs template scopes, control frames and State patches. */
export async function runYaml(
  runtime: PolicyRuntime,
): Promise<Exclude<StepResult, { kind: 'partial' }>> {
  const { signal, journal, options, boundary } = runtime;
  const { input, config, application } = runtime.context;
  const { continuation } = options;
  const origins = options.traceSources ? new PolicySources() : undefined;
  function updateState(patch: JsonObject, parallel: boolean): JsonObject {
    if (parallel)
      throw new Error('parallel execution cannot write shared state');
    continuation?.assertWritable(patch);
    const before = runtime.state;
    const proposed = structuredClone({ ...runtime.state, ...patch });
    validate(runtime.policy.stateSchema, proposed, 'policy.state');
    const committed = changedFields(before, proposed, Object.keys(patch));
    runtime.state = freezeSnapshot(proposed);
    return committed;
  }
  function environment(scope: Environment, extra: JsonObject = {}): JsonObject {
    const outputs: JsonObject = {};
    for (const frame of scope.frames) {
      for (const name of frame.declared) delete outputs[name];
      for (const [name, value] of Object.entries(frame.outputs))
        if (frame.declared.has(name)) outputs[name] = value;
    }
    return {
      ...runtime.context,
      state: runtime.state,
      steps: outputs,
      ...scope.locals,
      ...extra,
    };
  }
  function evaluate(
    template: Template,
    scope: Environment,
    extra?: JsonObject,
    sources?: Set<string>,
    fields?: Map<string, Set<string>>,
  ): JsonValue {
    return structuredClone(
      evaluateTemplate(
        template,
        environment(scope, extra),
        origins && sources
          ? (parts, key) => {
              for (const path of origins.read(
                parts,
                scope.frames,
                runtime.state,
              )) {
                sources.add(path);
                if (fields && key) {
                  const refs = fields.get(key) ?? new Set<string>();
                  refs.add(path);
                  fields.set(key, refs);
                }
              }
            }
          : undefined,
      ),
    );
  }
  async function executeStep(
    step: Step,
    scope: Environment,
    path: string,
    parallel: boolean,
    stepPath: string,
  ): Promise<StepResult> {
    let result: StepResult;
    const frame = scope.frames.at(-1)!;
    const replayContainer =
      Object.hasOwn(journal, stepPath) &&
      (continuation?.contains(stepPath) ||
        options.incrementalCheckpoint?.needsStateReplay?.(stepPath));
    if (Object.hasOwn(journal, stepPath) && !replayContainer) {
      const record = object(journal[stepPath]);
      const patch = object(record.patch);
      origins?.restore(stepPath, record);
      if (Object.keys(patch).length) updateState(patch, parallel);
      result = readStepResult(record.result);
    } else {
      const before = runtime.state;
      const dependencies = new Set(scope.control ?? []);
      const fields = new Map<string, Set<string>>();
      const returned = new Set<string>();
      const context: StepContext = {
        input,
        config,
        application,
        get state() {
          return runtime.state;
        },
        signal,
        stepPath,
        parallel,
        currentStep: () => frame.active ?? step,
        evaluate(template, locals) {
          return evaluate(
            template,
            scope,
            locals,
            dependencies,
            step.type === 'state' ? fields : undefined,
          );
        },
        async decision(key, choose) {
          const path = `${stepPath}/@${key}`;
          const previous = journal[path];
          if (previous !== undefined) {
            for (const source of strings(object(previous).sources ?? []))
              dependencies.add(source);
            const saved = readStepResult(object(previous).result);
            if (saved.kind !== 'completed')
              throw new Error(`Invalid saved decision ${path}`);
            return saved.output;
          }
          const value = choose();
          if (!options.routing || value === false) return value;
          const record = {
            result: { kind: 'completed', output: value },
            patch: {},
            ...(origins ? { sources: [...dependencies] } : {}),
          };
          await runtime.record(path, record);
          return value;
        },
        invoke(binding, payload) {
          return runtime.invoke(
            binding,
            payload,
            stepPath,
            parallel,
            dependencies,
            undefined,
            scope.branches ?? [],
          );
        },
        updateState(patch) {
          signal.throwIfAborted();
          const changes = updateState(patch, parallel);
          origins?.write(changes, fields, scope.control ?? []);
          return changes;
        },
        runSteps(children, settings) {
          return runSteps(
            children,
            {
              frames: scope.frames,
              branches: settings.parallel
                ? [...(scope.branches ?? []), `${stepPath}/${settings.scope}`]
                : scope.branches,
              ...(origins ? { control: [...dependencies], returned } : {}),
              locals: { ...scope.locals, ...settings.locals },
            },
            `${stepPath}/${settings.scope}`,
            parallel || (settings.parallel ?? false),
            settings.output,
          );
        },
        async boundary(iteration, finalIteration) {
          if (path === 'steps')
            await boundary(scope, `${stepPath}/iteration-${iteration}`, {
              boundary: 'iteration-completed',
              stepId: step.id,
              stepPath,
              iteration,
              ...(finalIteration ? { finalIteration: true } : {}),
            });
        },
      };
      try {
        result = await step.execute(context);
      } catch (error) {
        if (
          !(
            error instanceof AgentDeliveryIncompleteError ||
            error instanceof PolicyOutputUnavailableError
          )
        )
          throw error;
        result = {
          kind: 'unavailable',
          reason:
            error instanceof AgentDeliveryIncompleteError
              ? `${stepPath}: ${error.message}`
              : error.message,
        };
      }
      signal.throwIfAborted();
      if (replayContainer) {
        const saved = object(journal[stepPath]);
        if (canonical(saved.result) !== canonical(result))
          throw new Error(
            'Committed container result differs on replay at ' + stepPath,
          );
        origins?.restore(stepPath, saved);
        return result;
      }
      for (const path of returned) dependencies.add(path);
      await runtime.record(
        stepPath,
        {
          ...origins?.commit(
            stepPath,
            step.type === 'invoke' ? [stepPath] : dependencies,
            !parallel && step.type !== 'invoke' && step.type !== 'control',
          ),
          result: structuredClone(result),
          patch: changedFields(before, runtime.state),
        },
        { completed: true, stateWrite: step.type === 'state' && !!origins },
      );
    }
    return result;
  }
  async function runSteps(
    steps: readonly Step[],
    inherited: Environment,
    path: string,
    parallel: boolean,
    output: Template = null,
  ): Promise<Exclude<StepResult, { kind: 'partial' }>> {
    const frame: ExecutionFrame = {
      path,
      next: 0,
      block: { steps, output },
      visited: new Set(),
      declared: new Set(steps.map((step) => step.id)),
      outputs: {},
    };
    const scope: Environment = {
      ...inherited,
      frames: [...inherited.frames, frame],
    };
    while (frame.next < frame.block.steps.length) {
      signal.throwIfAborted();
      const step = frame.block.steps[frame.next]!;
      const stepPath = path + '/' + step.id;
      const location = { stepId: step.id, stepPath };
      const start = stepPath + '/@step-starting';
      if (
        options.events &&
        !parallel &&
        (!Object.hasOwn(journal, stepPath) || continuation?.has(start))
      ) {
        await boundary(scope, start, {
          ...location,
          boundary: 'step-starting',
        });
        // A before-step switch may replace the entire pending suffix.
        if (frame.block.steps[frame.next] !== step) continue;
      }
      frame.next++;
      frame.active = step;
      if (options.dispatch && step.type !== 'invoke')
        await options.dispatch.wait();
      const execute = () => executeStep(step, scope, path, parallel, stepPath);
      const result =
        step.type === 'invoke' ? await runtime.admit(execute) : await execute();
      frame.active = undefined;
      frame.visited.add(step.id);
      if (result.kind === 'partial')
        frame.outputs[step.id] = partialForEachStep(result.items);
      else if (result.kind === 'unavailable')
        frame.outputs[step.id] = unavailableStep(result.reason);
      else if (result.kind === 'completed')
        frame.outputs[step.id] = freezeSnapshot({
          status: 'completed',
          output: structuredClone(result.output),
        });
      else frame.control = result.kind;
      if (!parallel) {
        if (step.type === 'loop' && path === 'steps')
          await boundary(scope, stepPath + '/@loop-completed', {
            ...location,
            boundary: 'loop-completed',
          });
        await boundary(scope, stepPath + '/@step-completed', {
          ...location,
          boundary: 'step-completed',
        });
      }
      if (result.kind === 'break' || result.kind === 'continue') return result;
    }
    signal.throwIfAborted();
    if (path === 'steps')
      await boundary(scope, 'policy-completed', {
        boundary: 'policy-completed',
      });
    try {
      return {
        kind: 'completed',
        output: evaluate(frame.block.output, scope, undefined, scope.returned),
      };
    } catch (error) {
      if (!(error instanceof PolicyOutputUnavailableError)) throw error;
      return { kind: 'unavailable', reason: error.message };
    }
  }

  return runSteps(
    runtime.policy.steps,
    { frames: [], locals: {} },
    'steps',
    false,
    runtime.policy.output,
  );
}
