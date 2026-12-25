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

import type { Operation } from '../contracts/operation.js';
import type { JsonObject, JsonSchema, JsonValue } from '../contracts/json.js';

/** Standalone backend calls own their timer. Managed attempts inherit the invocation timer. */
export const timedAgentCall = Symbol('timed Agent call');

export function agentExecutionTimeoutMs(
  schema: JsonSchema,
  config: JsonObject,
): number | undefined {
  const field =
    typeof schema === 'object' ? schema['x-rsi-agent-timeout'] : undefined;
  if (field === undefined) return undefined;
  if (typeof field !== 'string' || !field)
    throw new Error('x-rsi-agent-timeout must name a configuration field');
  const value = config[field];
  if (value === undefined) return undefined;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 2147483647
  )
    throw new Error(
      `${field} must be an integer between 1 and 2147483647 milliseconds`,
    );
  return value;
}

export function agentExecutionDeadline(
  parent: AbortSignal,
  timeoutMs: number,
): Disposable & { signal: AbortSignal } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error('Agent execution timed out')),
    timeoutMs,
  );
  return {
    signal: AbortSignal.any([parent, controller.signal]),
    [Symbol.dispose]() {
      clearTimeout(timer);
    },
  };
}

/** A standalone invocation owns its deadline. Inner Agent operations inherit it. */
export function withAgentExecutionTimeout<
  I extends JsonValue,
  O extends JsonValue,
>(operation: Operation<I, O>, timeoutMs: number | undefined): Operation<I, O> {
  if (timeoutMs === undefined) return operation;
  return {
    async execute(input, context) {
      if (
        timedAgentCall in context &&
        context[timedAgentCall] === context.callId
      )
        return operation.execute(input, context);
      using deadline = agentExecutionDeadline(context.signal, timeoutMs);
      const output = await operation.execute(
        input,
        context.extend({
          signal: deadline.signal,
          [timedAgentCall]: context.callId,
        }),
      );
      deadline.signal.throwIfAborted();
      return output;
    },
    dispose: () => operation.dispose(),
  };
}
