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

/** Marks managed supplements, including checkpoint recovery without a native session ID. */
export const deliverySupplement = Symbol('Agent delivery supplement');

/** Project-relative tools either accompany a task or require an independent session. */
export const agentToolProject = Symbol('Agent tool project');

/** A scoped reader may close between model requests. Its host still enforces admission. */
export const agentToolAvailable = Symbol('Agent tool availability');

export function availableAgentTools<T extends { name: string }>(
  context: object,
  tools: T[],
): T[] {
  if (!(agentToolAvailable in context)) return tools;
  const available = context[agentToolAvailable];
  return typeof available === 'function'
    ? tools.filter((tool) => available(tool.name))
    : tools;
}

/** Only callers that declare a terminal delivery can recover before the backend returns text. */
export const terminalAgentTool = Symbol('Terminal Agent tool');

const supplementCeiling = 3;

export function agentSupplementLimit(
  value: unknown = supplementCeiling,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > supplementCeiling
  )
    throw new Error(
      `maxSupplements must be an integer from 0 to ${supplementCeiling}.`,
    );
  return value;
}

/** Effective access for one Watchdog diagnosis. */
export const watchdogAccess = Symbol('Watchdog access');
