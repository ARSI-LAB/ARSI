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

import type { AgentInput } from '../contracts/plugin-types/agent.js';

export function memoryInstructions(
  memory: NonNullable<AgentInput['memory']>,
): string {
  return (
    memory.guidance +
    (memory.findings.length
      ? '\n\nReference findings\n' + JSON.stringify(memory.findings)
      : '')
  );
}

/** Native transports with one text channel receive a separate reference section on the first turn. */
export function nativeTask(request: AgentInput): string {
  return request.memory && !request.sessionId
    ? memoryInstructions(request.memory) +
        '\n\nOriginal task\n' +
        request.message
    : request.message;
}
