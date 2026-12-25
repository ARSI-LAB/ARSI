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

import type { FactStore, JsonObject } from '../../contracts/index.js';
import type { ExperimentFinishedEvent } from '../../contracts/runtime/events.js';

export type ExperimentStatus = 'running' | ExperimentFinishedEvent['status'];
export interface ExperimentRecord extends JsonObject {
  status: ExperimentStatus;
}
/** Persisted lifecycle state is validated before a resumed execution can mutate resources. */
export function readExperimentRecord(value: JsonObject): ExperimentRecord {
  const status = value.status;
  switch (status) {
    case 'running':
    case 'succeeded':
    case 'degraded':
    case 'failed':
    case 'cancelled':
      return { ...value, status };
    default:
      throw new Error(`Experiment status is unsupported: ${String(status)}`);
  }
}

export type PersistedCleanupState =
  | 'absent'
  | 'resolved'
  | 'unresolved'
  | 'invalid';

/** Only the cleanup fact keyed by the experiment owns its resource-release state. */
export function experimentCleanupState(
  value: JsonObject,
  experimentId: string,
): Exclude<PersistedCleanupState, 'absent'> {
  if (value.experimentId !== experimentId) return 'invalid';
  switch (value.status) {
    case 'succeeded':
    case 'reconciled':
      return 'resolved';
    case 'failed':
    case 'unconfirmed':
      return 'unresolved';
    default:
      return 'invalid';
  }
}

export async function readExperimentCleanupState(
  facts: FactStore,
  experimentId: string,
): Promise<PersistedCleanupState> {
  try {
    return experimentCleanupState(
      await facts.read('cleanup', experimentId),
      experimentId,
    );
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return 'absent';
    throw error;
  }
}
