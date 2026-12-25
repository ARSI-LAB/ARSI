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

import type { JsonValue, RuntimeContext } from '../../../contracts/index.js';
import { digest } from '../../../shared/json.js';
import { optionalFact } from '../../../shared/optional-fact.js';
const outstanding = new WeakMap<
  RuntimeContext['facts'],
  Map<string, Promise<JsonValue>>
>();
/** Write intent precedes dispatch. Never infer failure from a lost acknowledgement. */
export function oncePerEffect(
  ctx: RuntimeContext,
  method: string,
  args: JsonValue[],
  run: () => Promise<JsonValue>,
): Promise<JsonValue> {
  const key = digest({
    experimentId: ctx.experimentId,
    callId: ctx.callId,
    method,
    args,
  });
  const active =
    outstanding.get(ctx.facts) ?? new Map<string, Promise<JsonValue>>();
  outstanding.set(ctx.facts, active);
  const current = active.get(key);
  if (current) return current;
  const work = (async () => {
    const prior = await optionalFact(ctx.facts, 'plugin-effects', key);
    if (prior) {
      if (prior.status === 'committed') return prior.value!;
      throw new Error('Unconfirmed service write ' + method);
    }
    ctx.signal.throwIfAborted();
    const intent = {
      experimentId: ctx.experimentId,
      callId: ctx.callId,
      method,
      attempt: ctx.idempotencyKey,
      status: 'dispatched',
    };
    await ctx.facts.write('plugin-effects', key, intent);
    const value = await run();
    await ctx.facts.write('plugin-effects', key, {
      ...intent,
      status: 'committed',
      value,
    });
    return value;
  })().finally(() => active.delete(key));
  active.set(key, work);
  return work;
}
