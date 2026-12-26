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

import type { JsonObject, RuntimeContext } from '../../../contracts/index.js';
import { object } from '../../../shared/json.js';

/** Identifies the delivery journal when a resumed Policy call changes its admitted request. */
export const agentDeliveryKey = Symbol('Agent delivery journal');

/** A replay using the original operation charge may only publish an already-sealed delivery. */
export const sealedAgentReplay = Symbol('Sealed Agent replay');

/** Only Memory can supply a matching receipt's guidance, after checking its request digest. */
export const replayGuidance = Symbol('Recovered Memory guidance');

export function guidanceForReplay(
  context: RuntimeContext & { [replayGuidance]?: string },
): string | undefined {
  return context[replayGuidance];
}

/** Keep the original guidance for identity checks only. The Agent receives the current input. */
export function replayInput(input: JsonObject, guidance?: string): JsonObject {
  return guidance === undefined || !input.memory
    ? input
    : { ...input, memory: { ...object(input.memory), guidance } };
}
