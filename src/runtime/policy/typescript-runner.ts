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

import { isDeepStrictEqual } from 'node:util';
import { createContext, Script } from 'node:vm';
import type { JsonObject, JsonValue } from '../../contracts/json.js';
import { definePolicy } from '../../contracts/typescript-policy.js';
import { freezeSnapshot, json, object, string } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import type { Policy } from './policy.js';
import type { PolicyRuntime } from './executor.js';
import {
  segmentOperations,
  checkRequest,
  type SegmentOperations,
  type Invocation,
} from './typescript-operations.js';
import { PolicySessions, sessionCommand } from './session.js';
import { loopGuard } from './typescript-compiler.js';

const computationMs = 1000;
const drain = new Script('');

/** A fresh module per segment, inside Runtime. The VM bounds computation, not privileges. */
function* segmentTurns(
  javascript: string,
  context: JsonObject,
  signal: AbortSignal,
  operations: Pick<SegmentOperations, 'size'>,
): Generator<Invocation[], JsonObject, () => void> {
  signal.throwIfAborted();
  const calls: Invocation[] = [];
  const turn: {
    result?:
      | { output: JsonValue }
      | { checkpoint: JsonObject }
      | { error: unknown };
  } = {};
  let checkpoint: JsonObject | undefined;
  const token = Object.freeze({});
  let invalid = false;
  let deadline = performance.now() + computationMs;
  function checkTime(): void {
    signal.throwIfAborted();
    if (performance.now() > deadline)
      throw new Error('TS Policy computation timed out');
  }
  const realm = createContext(
    {
      [loopGuard]: checkTime,
      exports: {},
      require(id: string) {
        if (id !== 'arsi/policy') throw new Error('Unsupported Policy import');
        return { definePolicy };
      },
      structuredClone,
      ctx: {
        ...structuredClone(context),
        signal,
        checkpoint(...args: [unknown] | [unknown, unknown]) {
          const [name, state] =
            args.length === 1 ? ['round-end', args[0]] : args;
          if (checkpoint || calls.length || operations.size) invalid = true;
          checkpoint = {
            name: string(name),
            state: object(structuredClone(state)),
          };
          return token;
        },
      },
      request(
        resolve: (value: JsonValue) => void,
        reject: Invocation['reject'],
        binding: unknown,
        input: unknown,
        options?: { id: unknown },
      ) {
        if (checkpoint) {
          invalid = true;
          throw new Error('TS Policy cannot invoke after checkpoint');
        }
        const value = structuredClone(input);
        json(value);
        calls.push({
          request: {
            binding: string(binding),
            input: value,
            ...(options ? { id: string(options.id) } : {}),
          },
          resolve,
          reject,
        });
      },
      complete(value: unknown) {
        if (checkpoint) {
          if (value !== token) invalid = true;
          turn.result = { checkpoint };
        } else {
          const output = structuredClone(value);
          json(output);
          turn.result = { output };
        }
      },
      fail(error: unknown) {
        turn.result = { error };
      },
    },
    {
      microtaskMode: 'afterEvaluate',
      codeGeneration: { strings: false, wasm: false },
    },
  );

  const start = new Script(
    `
    const nondeterministic = () => {throw new Error('TS Policy cannot use the clock or randomness');};
    Date = class extends Date {
      constructor(...args) { if (!args.length) nondeterministic(); super(...args); }
      static now() { return nondeterministic(); }
    };
    Math.random = nondeterministic;
    (function(exports, require) {
      ${javascript}
    })(exports, require);
    ctx.invoke = (...args) => {
      const {promise, resolve, reject} = Promise.withResolvers();
      promise.catch(() => {});
      request(resolve, (name, message) => {
        const error = new Error(message);
        error.name = name;
        reject(error);
      }, ...args);
      return promise;
    };
    const control = (name, input) => ctx.invoke(name, input).then(() => undefined);
    ctx.session = Object.freeze({
      start: id => control('@session.start', id),
      end: () => control('@session.end', null),
    });
    ctx.memory = Object.freeze({write: note => control('@memory.write', note)});
    Promise.resolve(exports.default.run(ctx, ctx.resume?.state)).then(value => complete(value)).catch(error => fail(error));
  `,
    { filename: 'policy.ts' },
  );
  start.runInContext(realm);
  for (;;) {
    checkTime();
    const { result } = turn;
    if (result && 'error' in result) throw result.error;
    if (invalid || ((calls.length || operations.size) && result))
      throw new Error(
        'Await all plugin calls and return the checkpoint directly',
      );
    if (result) return result;
    if (!calls.length && !operations.size)
      throw new Error('TS Policy stalled without a pending plugin call');
    const deliver = yield calls.splice(0);
    signal.throwIfAborted();
    deadline = performance.now() + computationMs;
    deliver();
    // Drain the native promise continuations before delivering another outcome.
    drain.runInContext(realm);
  }
}

async function runSegment(
  javascript: string,
  context: JsonObject,
  signal: AbortSignal,
  operations: SegmentOperations,
): Promise<JsonObject> {
  const turns = segmentTurns(javascript, context, signal, operations);
  try {
    let turn = turns.next();
    while (!turn.done) {
      const deliver = await operations.next(turn.value);
      turn = turns.next(deliver);
    }
    return turn.value;
  } finally {
    await operations.drain();
  }
}

function checkCheckpoint(policy: Policy, checkpoint: JsonObject): void {
  const name = string(checkpoint.name);
  if (!policy.checkpoints?.includes(name))
    throw new Error('Undeclared TS checkpoint ' + name);
  validate(
    policy.stateSchema,
    object(checkpoint.state),
    'policy.checkpoint.state',
  );
}

/** Test only the pending segment's first turn. No dispatch, journal writes or simulated results. */
export function checkRevisionStart(policy: Policy, context: JsonObject): void {
  const program = policy.implementation;
  if (program.kind !== 'typescript')
    throw new Error('Expected a TypeScript Policy');
  const first = segmentTurns(
    program.javascript,
    context,
    new AbortController().signal,
    { size: 0 },
  ).next();
  if (!first.done) {
    for (const { request } of first.value) {
      if (sessionCommand(request.binding, request.input)) {
        if (first.value.length !== 1)
          throw new Error('Await all calls before Session operations');
        continue;
      }
      const contract = checkRequest(policy, request);
      validate(
        contract.input_schema,
        request.input,
        request.binding + '.input',
      );
    }
  } else if (first.value.checkpoint !== undefined) {
    checkCheckpoint(policy, object(first.value.checkpoint));
  } else {
    validate(policy.outputSchema, first.value.output, 'policy.output');
  }
}

/** Revisit committed boundary records to restore activations. Only unfinished code runs again. */
export async function runSegments(
  host: PolicyRuntime,
): Promise<{ kind: 'completed'; output: JsonValue }> {
  const { journal, signal } = host;
  const sessions = host.options.sessions ?? new PolicySessions();
  let resume: JsonObject | undefined;
  const sources = host.options.traceSources
    ? { added: new Array<string>() }
    : undefined;
  const unconsumed = new Set(Object.keys(journal));
  function saved(path: string): JsonObject | undefined {
    if (!unconsumed.delete(path)) return;
    return object(object(object(journal[path]).result).output);
  }
  async function save(path: string, output: JsonObject): Promise<void> {
    const value = { result: { kind: 'completed', output }, patch: {} };
    await host.record(path, value);
  }
  for (let segment = 0; ; segment++) {
    signal.throwIfAborted();
    const path = 'steps/ts-' + segment;
    const policy = host.policy,
      program = policy.implementation;
    if (program.kind !== 'typescript')
      throw new Error('Expected a TypeScript Policy');
    const version = policy.digest;
    const operations = segmentOperations(
      host,
      path,
      sources,
      unconsumed,
      sessions,
      saved,
      save,
    );
    let entry = saved(path);
    if (!entry) {
      const result = await runSegment(
        program.javascript,
        { ...host.context, ...(resume ? { resume } : {}) },
        signal,
        operations,
      );
      if (unconsumed.size)
        throw new Error('TS Policy replay omitted a recorded operation');
      // An exhausted grid keeps its cursor. Returning the same checkpoint
      // here would spend the remaining budget requesting that cursor again.
      if (
        operations.exhaustedGridOnly &&
        resume &&
        isDeepStrictEqual(result.checkpoint, resume)
      )
        throw new Error(
          'TS Policy returned an exhausted grid to an unchanged checkpoint',
        );
      entry = { version, protocol: 2, count: operations.count, ...result };
    } else {
      if (
        entry.version !== version ||
        (entry.protocol !== undefined && entry.protocol !== 2) ||
        typeof entry.count !== 'number' ||
        entry.count > unconsumed.size / 2 ||
        !Number.isSafeInteger(entry.count) ||
        entry.count < 0
      )
        throw new Error('Corrupt TS segment ' + path);
      await operations.restore(entry.count, entry.protocol === undefined);
    }
    if (entry.checkpoint === undefined) {
      if (unconsumed.size || entry.output === undefined)
        throw new Error('Invalid TS Policy completion');
      validate(policy.outputSchema, entry.output, 'policy.output');
      if (!journal[path]) await save(path, entry);
      await host.boundary({ frames: [] }, 'policy-completed', {
        boundary: 'policy-completed',
      });
      return { kind: 'completed', output: entry.output };
    }
    resume = object(entry.checkpoint);
    const name = string(resume.name),
      state = object(resume.state);
    checkCheckpoint(policy, resume);
    if (!journal[path]) await save(path, entry);
    host.state = freezeSnapshot(state);
    await host.boundary({ frames: [] }, path + '/@step-completed', {
      boundary: 'step-completed',
      stepPath: path,
      stepId: name,
    });
  }
}
