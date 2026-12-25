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

import type { AgentObservation, JsonValue } from '../../../contracts/index.js';

/** Protocol detail decoding may fail independently of task/result decoding. */
export function observeNative<T extends (JsonValue | object)[]>(
  observe: (...args: T) => void,
  record: (event: AgentObservation) => void,
  signal: AbortSignal,
): (...args: T) => void {
  return (...args) => {
    try {
      observe(...args);
    } catch (error) {
      // Preserve explicit execution cancellation while isolating decoder failures.
      signal.throwIfAborted();
      record({
        runId: 'main',
        event: {
          type: 'observation.gap',
          reason: error instanceof Error ? error.message : String(error),
        },
      });
    }
  };
}
