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

import * as evaluator from 'arsi-evaluator';
import type { JsonObject } from '../../../contracts/json.js';

// The release used by older installations predates the read-only exports.
// Narrow only at the package boundary. Never load code from a run directory.
export interface AttemptKey {
  runId: string;
  unitId: string;
  attemptId: string;
}

export interface EvidenceView {
  readonly snapshot: string;
  readonly runId: string;
  getAttempt(key: AttemptKey, fields: string[]): Promise<unknown>;
  listAttempts(unitId: string, page: JsonObject): Promise<unknown>;
  readEvidence(ref: string, page: JsonObject): Promise<unknown>;
  readSteps(key: AttemptKey, query: JsonObject): Promise<unknown>;
}

export interface EvidenceApi {
  openHarnessEvidence(options: {
    directory: string;
    unitIds: string[];
    fields: string[];
    signal: AbortSignal;
  }): Promise<EvidenceView>;
  compareHarnessRuns(
    a: EvidenceView,
    b: EvidenceView,
    controlled: string[],
  ): Promise<unknown>;
}

function supported(api: object): api is EvidenceApi {
  return (
    'openHarnessEvidence' in api &&
    typeof api.openHarnessEvidence === 'function' &&
    'compareHarnessRuns' in api &&
    typeof api.compareHarnessRuns === 'function'
  );
}

export function evidenceSdk(): EvidenceApi | undefined {
  return supported(evaluator) ? evaluator : undefined;
}

export function evidenceIssue(error: unknown, signal: AbortSignal): string {
  signal.throwIfAborted();
  if (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    if (error.code === 'ENOENT') return 'missing';
    if (
      [
        'denied',
        'missing',
        'unsupported',
        'too_large',
        'integrity_failure',
        'invalid_query',
        'snapshot_changed',
      ].includes(error.code)
    )
      return error.code;
  }
  return 'integrity_failure';
}
