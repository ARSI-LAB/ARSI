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

import type { JsonValue } from '../../contracts/json.js';

export function readAgentCollaboration(value: JsonValue | undefined): {
  tool: 'spawnAgent' | 'wait';
  targets: string[];
  message: string | null;
  states: { runId: string; status: string }[];
} | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.type !== 'collabAgentToolCall' && value.type !== 'collabToolCall')
    return null;
  if (value.tool !== 'spawnAgent' && value.tool !== 'wait') return null;
  const states = value.agentsStates;
  return {
    tool: value.tool,
    targets: Array.isArray(value.receiverThreadIds)
      ? value.receiverThreadIds.filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        )
      : [],
    message:
      value.tool === 'spawnAgent' &&
      typeof value.prompt === 'string' &&
      value.prompt.trim()
        ? value.prompt
        : null,
    states:
      states && typeof states === 'object' && !Array.isArray(states)
        ? Object.entries(states).flatMap(([runId, state]) =>
            state &&
            typeof state === 'object' &&
            !Array.isArray(state) &&
            typeof state.status === 'string'
              ? [{ runId, status: state.status }]
              : [],
          )
        : [],
  };
}
