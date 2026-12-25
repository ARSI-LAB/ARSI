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
import {
  canonical,
  digest,
  freezeSnapshot,
  object,
  string,
  strings,
  unknownKeys,
} from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { compileFlow, type ContinuationScope } from '../compiler/flow.js';
import { evaluateTemplate } from './expression.js';
import { checkRevisionStart } from './typescript-runner.js';
import type { Policy } from './policy.js';
import {
  ForEachStep,
  IfStep,
  LoopStep,
  safeIdentifier,
  type Step,
  type StepBlock,
} from './steps.js';

/** A cursor belongs to one visit, not to a declaration or the last completed step. */
export interface ExecutionFrame {
  path: string;
  block: StepBlock;
  next: number;
  declared: Set<string>;
  outputs: JsonObject;
  visited: Set<string>;
  active?: Step;
  control?: 'break' | 'continue';
}

interface Position {
  key: string;
  checkpoint?: string;
  policy: Policy;
  frames: readonly ExecutionFrame[];
  state: JsonObject;
  inputs: JsonObject;
}

export interface PolicySwitch {
  finalOutput?: JsonValue;
  record: JsonObject;
  policy: Policy;
  state: JsonObject;
  hidden: JsonObject;
  stack: {
    frame: ExecutionFrame;
    block: StepBlock;
    next: number;
    active?: Step;
  }[];
}

export function policyBody(policy: Policy): JsonObject {
  if (policy.implementation.kind === 'typescript')
    return {
      source: policy.implementation.source,
      state_schema: policy.stateSchema,
    };
  const { steps, output, state_schema, state } = policy.toJSON();
  return {
    steps: steps!,
    output: output!,
    state_schema: state_schema!,
    state: state!,
  };
}

function blockFor(step: Step, branch: string): StepBlock {
  if (step instanceof IfStep && (branch === 'then' || branch === 'else'))
    return branch === 'then' ? step.thenBranch : step.elseBranch;
  if (step instanceof LoopStep) return { steps: step.steps, output: null };
  if (step instanceof ForEachStep) return step;
  throw new Error('Lost active scope ' + step.id);
}

function fields(body: JsonObject): JsonObject {
  return object(object(body.state_schema).properties ?? {});
}

function validateExtension(before: JsonObject, after: JsonObject): void {
  const old = fields(before);
  const additions = fields(after);
  const initial = object(after.state);
  const schema = object(after.state_schema);
  const prior = object(before.state_schema);
  const { properties: _properties, required: _required, ...rest } = schema;
  if (
    canonical({ ...rest, properties: old, required: prior.required ?? [] }) !==
    canonical({ ...prior, properties: old, required: prior.required ?? [] })
  )
    throw new Error(
      'Only state_schema.properties and required may be extended',
    );
  const required = strings(schema.required ?? []);
  const wasRequired = strings(prior.required ?? []);
  for (const key of wasRequired)
    if (!required.includes(key))
      throw new Error('Cannot remove required state.' + key);
  for (const key of required)
    if (
      !wasRequired.includes(key) &&
      (Object.hasOwn(old, key) || !Object.hasOwn(additions, key))
    )
      throw new Error('Only new State fields can become required: ' + key);
  for (const [key, value] of Object.entries(old))
    if (
      !Object.hasOwn(additions, key) ||
      canonical(value) !== canonical(additions[key])
    )
      throw new Error('Cannot redefine state_schema.properties.' + key);
  for (const [key, value] of Object.entries(object(before.state)))
    if (
      !Object.hasOwn(initial, key) ||
      canonical(value) !== canonical(initial[key])
    )
      throw new Error('Cannot replace state.' + key);
  for (const key of Object.keys(additions))
    if (
      !Object.hasOwn(old, key) &&
      (!safeIdentifier.test(key) ||
        !Object.hasOwn(initial, key) ||
        Object.hasOwn(object(before.state), key))
    )
      throw new Error(
        'New state.' + key + ' requires a fresh name and initializer',
      );
  for (const key of Object.keys(initial))
    if (
      !Object.hasOwn(object(before.state), key) &&
      (Object.hasOwn(old, key) || !Object.hasOwn(additions, key))
    )
      throw new Error('Initializer must belong to a new state field: ' + key);
}

/** Only the executor moves a live cursor. Previewing a proposal never modifies a frame. */
export class PolicyContinuation {
  constructor(private readonly onSwitch?: (key: string) => void) {}

  private position?: Position;
  private hidden: JsonObject = {};
  private readonly changes = new Map<string, JsonObject>();
  private readonly declarations = new Map<string, string>();
  private pending?: PolicySwitch;
  private readonly consumed = new Set<string>();

  enter(position: Position): void {
    this.position = position;
  }

  private get current(): Position {
    if (!this.position) throw new Error('No live Policy boundary');
    return this.position;
  }

  get body(): JsonObject {
    return policyBody(this.current.policy);
  }

  get boundary(): JsonObject {
    const { key, policy, frames } = this.current;
    return {
      key,
      policyDigest: policy.digest,
      ...(this.current.checkpoint
        ? {
            checkpoint: this.current.checkpoint,
            stateDigest: digest(this.current.state),
          }
        : {}),
      scopes: frames.map((frame) => ({
        path: frame.path,
        next: frame.next,
        active: frame.active?.id ?? null,
        completed: [...frame.visited],
        control: frame.control ?? null,
      })),
    };
  }

  /** Output names describe dependencies without disclosing the values outside the evidence view. */
  inspectScopes(): JsonObject[] {
    return this.current.frames.map((frame) => ({
      path: frame.path,
      available: Object.keys(frame.outputs),
      pending: frame.control
        ? []
        : frame.block.steps.slice(frame.next).map((step) => step.id),
    }));
  }

  private marker(frame: ExecutionFrame): string {
    return digest([this.boundary, frame.path]);
  }

  /** Insert protected separators into a private draft. They never enter the compiled DSL. */
  draft(body = this.body, cuts?: JsonObject): JsonObject {
    const draft = structuredClone(body);
    let block = draft;
    const frames = this.current.frames;
    for (const [i, frame] of frames.entries()) {
      const steps = block.steps;
      if (!Array.isArray(steps))
        throw new Error('Missing active steps at ' + frame.path);
      const active =
        frame.active &&
        steps.find((step) => object(step).id === frame.active!.id);
      const recorded = cuts?.[frame.path];
      let next = frame.next;
      if (recorded !== undefined) {
        if (
          typeof recorded !== 'number' ||
          !Number.isSafeInteger(recorded) ||
          recorded < 0 ||
          recorded > steps.length
        )
          throw new Error('Invalid saved boundary at ' + frame.path);
        next = recorded;
      } else if (canonical(body) !== canonical(this.body)) {
        const left = new Set(
          frame.block.steps.slice(0, frame.next).map((s) => s.id),
        );
        const right = new Set(
          frame.block.steps.slice(frame.next).map((s) => s.id),
        );
        const lo = steps.reduce<number>(
          (last, s, i) => (left.has(string(object(s).id)) ? i + 1 : last),
          0,
        );
        const hi = steps.findIndex((s) => right.has(string(object(s).id)));
        if (lo !== (hi < 0 ? steps.length : hi))
          throw new Error('Ambiguous historical boundary at ' + frame.path);
        next = lo;
      }
      steps.splice(next, 0, { boundary: this.marker(frame) });
      const child = frames[i + 1];
      if (child) {
        const parent = object(active, 'Lost active container at ' + frame.path);
        block =
          parent.type === 'if'
            ? object(parent[child.path.split('/').at(-1)!])
            : parent;
      }
    }
    return draft;
  }

  private original?: Policy;
  prepare(
    raw: JsonObject,
    rollback = false,
    saved?: JsonObject,
    plugins: JsonObject = {},
  ): PolicySwitch {
    const { key, policy, frames, state, inputs } = this.current;
    if (policy.isTypescript) {
      if (key === 'policy-completed')
        throw new Error('TS Policy can only evolve at a checkpoint');
      const revised = policy.withBody(raw, plugins);
      validate(
        revised.stateSchema,
        structuredClone(state),
        'Revised TS Policy state',
      );
      // Check new drafts before activation. Previously committed turns are replayed from their journal.
      if (saved === undefined && revised.digest !== policy.digest) {
        try {
          checkRevisionStart(revised, {
            ...inputs,
            resume: { name: string(this.current.checkpoint), state },
          });
        } catch {
          // A draft can throw arbitrary values derived from private checkpoint data.
          throw new Error(
            'Revised TS Policy failed before its first dispatch at ' +
              this.current.checkpoint,
          );
        }
      }
      return {
        policy: revised,
        state,
        hidden: {},
        stack: [],
        record: {
          boundary: this.boundary,
          body: policyBody(revised),
          cuts: {},
          added: {},
          rollback,
        },
      };
    }
    const body = structuredClone(raw);
    unknownKeys(
      body,
      ['steps', 'output', 'state', 'state_schema'],
      'Policy draft',
    );
    if (!Object.hasOwn(body, 'output'))
      throw new Error('Policy draft requires output');
    const cuts: JsonObject = {};
    let source = body;
    for (const [i, frame] of frames.entries()) {
      const steps = source.steps;
      if (!Array.isArray(steps)) throw new Error('Lost steps at ' + frame.path);
      const marker = this.marker(frame);
      const index = steps.findIndex(
        (step) => canonical(step) === canonical({ boundary: marker }),
      );
      if (index < 0)
        throw new Error('Lost execution boundary at ' + frame.path);
      steps.splice(index, 1);
      cuts[frame.path] = index;
      const child = frames[i + 1];
      if (child) {
        const active = object(
          steps.find((step) => object(step).id === frame.active?.id),
          'Lost active container ' + child.path,
        );
        source =
          active.type === 'if'
            ? object(active[child.path.split('/').at(-1)!])
            : active;
      }
    }
    if (!rollback) validateExtension(this.body, body);
    this.original ??= policy;
    const revised = this.original.withBody(body, plugins);
    const scopes = new Map<string, ContinuationScope>();
    const stack: PolicySwitch['stack'] = [];
    let block: StepBlock = revised;
    let location = 'steps';
    for (const [i, frame] of frames.entries()) {
      const next = cuts[frame.path];
      if (typeof next !== 'number')
        throw new Error('Lost boundary at ' + frame.path);
      const previous = new Map(
        frame.block.steps.map((step, j) => [step.id, j < frame.next]),
      );
      for (const [j, step] of block.steps.entries()) {
        const crossed = previous.get(step.id);
        if (
          (crossed !== undefined && crossed !== j < next) ||
          (j >= next && frame.visited.has(step.id))
        )
          throw new Error(
            'Step crosses execution boundary: ' + frame.path + '/' + step.id,
          );
      }
      if (key === 'policy-completed' && next !== block.steps.length)
        throw new Error('Policy steps are already completed');
      const active =
        frame.active &&
        block.steps.slice(0, next).find((s) => s.id === frame.active!.id);
      if (frame.active && (!active || active.type !== frame.active.type))
        throw new Error(
          'Lost active container ' + frame.path + '/' + frame.active.id,
        );
      if (
        frame.active instanceof ForEachStep &&
        active instanceof ForEachStep &&
        (frame.active.itemName !== active.itemName || active.concurrency !== 1)
      )
        throw new Error('Cannot change active foreach scope ' + frame.path);
      const branch = frames[i + 1]?.path.split('/').at(-1);
      scopes.set(location, {
        next,
        completed: new Set(Object.keys(frame.outputs)),
        active: active?.id,
        branch,
      });
      stack.push({ frame, block, next, active });
      if (active && branch) {
        block = blockFor(active, branch);
        location +=
          '/' +
          active.id +
          (active instanceof IfStep ? '/' + branch : '') +
          '/steps';
      }
    }
    compileFlow(revised, scopes);
    const hidden = { ...this.hidden };
    const view = { ...state };
    const added: JsonObject = {};
    const old = fields(this.body),
      current = fields(body);
    for (const key of Object.keys(old)) {
      if (Object.hasOwn(current, key) || !Object.hasOwn(view, key)) continue;
      hidden[key] = view[key]!;
      delete view[key];
    }
    for (const [name, shape] of Object.entries(current)) {
      const prior = this.declarations.get(name);
      if (
        prior &&
        prior !== canonical([shape, revised.stateInitial[name] ?? null])
      )
        throw new Error('Incompatible historical State field ' + name);
      if (Object.hasOwn(old, name)) continue;
      if (Object.hasOwn(hidden, name)) {
        view[name] = hidden[name]!;
        delete hidden[name];
      } else {
        if (Object.hasOwn(view, name))
          throw new Error('State name already used: ' + name);
        const value = saved
          ? saved[name]
          : evaluateTemplate(revised.stateInitial[name]!, inputs);
        if (value === undefined)
          throw new Error('Missing initialization for state.' + name);
        added[name] = view[name] = structuredClone(value);
      }
    }
    const checked = structuredClone(view);
    validate(revised.stateSchema, checked, 'Revised Policy state');
    if (canonical(checked) !== canonical(view))
      throw new Error('State defaults cannot modify a live state view');
    let output: JsonValue | undefined;
    if (key === 'policy-completed') {
      output = evaluateTemplate(revised.output, {
        ...inputs,
        state: view,
        steps: Object.fromEntries(
          Object.entries(frames[0]!.outputs).filter(([id]) =>
            revised.steps.some((step) => step.id === id),
          ),
        ),
      });
      validate(
        revised.outputSchema,
        structuredClone(output),
        'Revised Policy output',
      );
    }
    return {
      ...(output !== undefined ? { finalOutput: output } : {}),
      policy: revised,
      stack,
      state: freezeSnapshot(view),
      hidden,
      record: {
        boundary: this.boundary,
        body: policyBody(revised),
        ...(Object.keys(plugins).length ? { plugins } : {}),
        cuts,
        added,
        rollback,
      },
    };
  }

  publish(change: PolicySwitch): void {
    if (canonical(change.record.boundary) !== canonical(this.boundary))
      throw new Error('Stale Policy switch');
    this.pending = change;
  }

  restore(record: JsonObject): void {
    const key = string(object(record.boundary).key);
    if (this.changes.has(key))
      throw new Error('Duplicate Policy activation at ' + key);
    this.changes.set(key, record);
  }

  has(key: string): boolean {
    return this.changes.has(key);
  }
  contains(stepPath: string): boolean {
    for (const key of this.changes.keys())
      if (key.startsWith(stepPath + '/') && !key.startsWith(stepPath + '/@'))
        return true;
    return false;
  }

  checkRestored(boundaries: JsonObject): void {
    for (const key of this.changes.keys())
      if (!Object.hasOwn(boundaries, key))
        throw new Error('Missing Policy activation boundary ' + key);
  }

  assertWritable(patch: JsonObject): void {
    for (const name of Object.keys(patch))
      if (Object.hasOwn(this.hidden, name))
        throw new Error('Hidden State field ' + name);
  }

  leave(): PolicySwitch | undefined {
    const { key } = this.current;
    const saved = this.changes.get(key);
    let change = this.pending;
    if (saved && !this.consumed.has(key)) {
      if (canonical(saved.boundary) !== canonical(this.boundary))
        throw new Error('Policy execution stack differs at ' + key);
      change = this.prepare(
        this.draft(object(saved.body), object(saved.cuts)),
        saved.rollback === true,
        object(saved.added),
        object(saved.plugins ?? {}),
      );
      if (canonical(change.record) !== canonical(saved))
        throw new Error('Corrupt Policy switch at ' + key);
      this.consumed.add(key);
    }
    this.pending = undefined;
    this.position = undefined;
    if (!change) return;
    for (const { frame, block, next, active } of change.stack) {
      frame.block = block;
      frame.next = next;
      frame.active = active;
      frame.declared = new Set(block.steps.map((step) => step.id));
    }
    this.onSwitch?.(key);
    this.hidden = change.hidden;
    for (const [name, shape] of Object.entries(
      fields(policyBody(change.policy)),
    ))
      this.declarations.set(
        name,
        canonical([shape, change.policy.stateInitial[name] ?? null]),
      );
    return change;
  }
}
