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

import { assertAttemptRecord, inferenceResult } from 'arsi-evaluator';
import type { JsonObject } from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';
import { plain } from './data.js';

// The Evaluator persists units and versioned domain payloads. Project them to
// task evidence without modifying the original collected JSON.
export function projectSnapshot(raw: JsonObject, operator = false): JsonObject {
  const snapshot = structuredClone(raw);
  const run = plain(snapshot.run);
  if (!Array.isArray(run.units)) return snapshot;
  run.taskIds = run.units.map((unit) => string(object(unit).id));
  const inference = plain(run.protocol).root === 'measurements';
  if (inference) {
    run.evaluationKind = 'performance';
    run.resultLayout = {
      points: Object.fromEntries(
        run.units.map((unit) => {
          const point = object(unit);
          return [string(point.id), point.dimensions ?? null];
        }),
      ),
    };
  }
  snapshot.pendingTaskIds = snapshot.pendingUnitIds ?? [];
  // Attempt history contains allocation summaries, including never-started
  // attempts. Only their keys participate in the task join.
  for (const rawSummary of Array.isArray(snapshot.attemptHistory)
    ? snapshot.attemptHistory
    : []) {
    const summary = object(rawSummary);
    const { unitId, ...key } = object(summary.key);
    summary.key = { ...key, taskId: string(unitId) };
  }
  for (const row of Array.isArray(snapshot.records) ? snapshot.records : []) {
    const rec = object(row);
    if (inference) {
      const record: unknown = row;
      assertAttemptRecord(record);
      const result = inferenceResult(record);
      if (record.result && !result)
        throw new Error('Unexpected SDK measurement schema');
      rec.evaluationKind = 'performance';
      rec.solve = result?.measurement ?? null;
      if (result?.steps)
        rec.steps = result.steps.map((step) => ({
          name: step.name,
          solve: step.verdict && !step.errors.length ? step.measurement : null,
        }));
    }
    rec.scoreStatus = plain(rec.assessment).status ?? null;
    const key = object(rec.key);
    key.taskId = string(key.unitId);
    delete key.unitId;

    rec.verdict = null;
    if (rec.collection) {
      const collected = object(rec.collection);
      const groups = plain(collected.groups);
      for (const field of ['artifacts', 'trajectory'])
        collected[field] =
          plain(groups[field]).status ??
          collected.status ??
          collected[field] ??
          null;
    }
    if (rec.result) {
      const payload = plain(object(rec.result).payload ?? undefined);
      if (!inference) rec.solve = payload.solve ?? null;
      if (
        !operator &&
        !inference &&
        object(rec.result).schema === 'harness.result' &&
        payload.task
      ) {
        rec.task = {
          prompt: string(object(payload.task).prompt, 'SDK task.prompt'),
        };
      }
      rec.verdict = operator
        ? payload
        : (payload.verdict ?? (payload.passed !== undefined ? payload : null));
    }
  }

  return snapshot;
}
