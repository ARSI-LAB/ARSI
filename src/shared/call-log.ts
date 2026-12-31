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

import type { JsonObject, JsonValue } from '../contracts/index.js';
import type { MetricSelectorOutput } from '../contracts/plugin-types/selector-metrics.js';

export function formatDuration(milliseconds: number): string {
  const seconds = milliseconds / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
}

/** Strategy calls append an opaque invocation id to the optional Step path. */
export function policyStepPath(path: string): string {
  return path.replace(/\/call-[0-9a-f-]{36}$/, '');
}

export function callLabel(
  binding: string,
  path?: string,
  action?: JsonValue,
): string {
  const stepPath = path && policyStepPath(path);
  const step = stepPath === 'steps' ? undefined : stepPath?.split('/').at(-1);
  if (binding === '_application') {
    if (action === 'commit') return 'application.commit';
    return step || (typeof action === 'string' ? action : binding);
  }
  return step && step !== binding ? `${binding} (${step})` : binding;
}

export function scalarMetric(
  metrics: JsonValue | undefined,
  name: string,
): number | undefined {
  const record = (value?: JsonValue): JsonObject | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value
      : undefined;
  const entry = record(record(metrics)?.[name]);
  const value = record(entry?.value);
  if (
    entry?.status === 'available' &&
    value?.kind === 'scalar' &&
    typeof value.value === 'number' &&
    Number.isFinite(value.value)
  )
    return value.value;
}

export type SelectionLogDetails = Pick<
  MetricSelectorOutput,
  'accepted' | 'metric' | 'incumbentValue' | 'candidateValue' | 'selectedValue'
>;

export function selectionLogDetails(
  output: unknown,
): SelectionLogDetails | undefined {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return;
  const { accepted, metric, incumbentValue, candidateValue, selectedValue } =
    output as Partial<Record<keyof SelectionLogDetails, unknown>>;
  if (
    typeof accepted === 'boolean' &&
    typeof metric === 'string' &&
    typeof incumbentValue === 'number' &&
    (candidateValue === null || typeof candidateValue === 'number') &&
    typeof selectedValue === 'number'
  )
    return { accepted, metric, incumbentValue, candidateValue, selectedValue };
}
