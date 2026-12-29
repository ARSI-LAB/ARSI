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

import type { JsonObject, JsonValue } from '../../contracts/index.js';
import type { PolicyStructure } from '../../shared/observation/policy-structure.js';
import { redactText, payloadSecrets } from '../../shared/secrets.js';
import { optionalFact } from '../../shared/optional-fact.js';
import type { ExperimentReader } from '../storage/experiment-reader.js';

function fields(value: JsonValue | undefined): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}

export async function strategyCheckpoint(
  reader: ExperimentReader,
): Promise<JsonObject | null> {
  const head = await optionalFact(reader, 'checkpoints', reader.id);
  return head?.schemaVersion === 'rsi.strategy-head/v1' ? head : null;
}

/** Submission and activation are separate. A newer decision cannot settle an older proposal. */
export function strategyReview(
  row: JsonObject,
  head: JsonObject | null,
): { status: string; reason: string | null } {
  const decision = fields(head?.decision);
  const status = typeof row.status === 'string' ? row.status : 'unknown';
  const reason = typeof row.reason === 'string' ? row.reason : null;
  if (status !== 'submitted' || typeof row.revision !== 'string')
    return { status, reason };
  if (fields(head?.pending).id === row.evolutionId)
    return { status: 'pending', reason };
  if (decision.id === row.evolutionId && decision.status === 'rejected')
    return {
      status: 'rejected',
      reason: typeof decision.reason === 'string' ? decision.reason : reason,
    };
  if (
    fields(head?.active).revision === row.revision ||
    fields(head?.previous).revision === row.revision
  )
    return { status: 'activated', reason };
  return { status, reason };
}

/** Project execution facts only. State, call payloads and Strategy files stay private. */
export async function queryPolicyStructure(
  reader: ExperimentReader,
  secrets: string[],
  selected?: string,
): Promise<PolicyStructure> {
  const redact = (value: string) => redactText(value, secrets);
  const [current, progress] = await Promise.all([
    strategyCheckpoint(reader),
    optionalFact(reader, 'strategy-progress', reader.id),
  ]);
  const active = fields(current?.active);
  const decision = fields(current?.decision);
  const text = (value: JsonValue | undefined) =>
    typeof value === 'string' ? redact(value) : null;
  const labels = (value: JsonValue | undefined) =>
    Array.isArray(value)
      ? value
          .filter((entry): entry is string => typeof entry === 'string')
          .map(redact)
      : [];
  const model: PolicyStructure = {
    experimentId: reader.id,
    active: text(active.revision),
    pending: text(fields(current?.pending).revision),
    selected: selected ? redact(selected) : null,
    completed: typeof active.completed === 'number' ? active.completed : null,
    decision:
      typeof decision.status === 'string'
        ? { status: redact(decision.status), reason: text(decision.reason) }
        : null,
    progress:
      (!selected || selected === progress?.revision) &&
      typeof progress?.name === 'string' &&
      typeof progress.current === 'number'
        ? {
            name: redact(progress.name),
            current: progress.current,
            total: typeof progress.total === 'number' ? progress.total : null,
            revision: text(progress.revision),
          }
        : null,
    attempts: [],
    calls: [],
    reviews: [],
    notice: null,
  };
  for await (const row of reader.scan('strategy-attempts')) {
    if (selected && row.revision !== selected) continue;
    if (typeof row.attempt !== 'string' || typeof row.id !== 'string') continue;
    model.attempts.push({
      id: redact(row.attempt),
      session: redact(row.id),
      name: text(row.name) ?? redact(row.id),
      status: text(row.status) ?? 'unknown',
      revision: text(row.revision),
    });
  }
  for await (const row of reader.compact('calls')) {
    if (
      selected &&
      row.policyRevisionRef !== selected &&
      row.revisionRef !== selected
    )
      continue;
    if (typeof row.callId !== 'string') continue;
    const error = row.error ?? row.errorPreview;
    model.calls.push({
      id: redact(row.callId),
      parent: text(row.parentCallId),
      binding: text(row.bindingId) ?? 'unknown',
      status: text(row.status) ?? 'unknown',
      startedAt: text(row.startedAt),
      session: text(row.sessionId),
      attempt: text(row.sessionAttemptId),
      steps: labels(row.stepPath),
      revision: text(row.policyRevisionRef ?? row.revisionRef),
      error:
        typeof error === 'string'
          ? redactText(error, payloadSecrets(row.input, secrets))
          : null,
    });
  }
  model.calls.sort((a, b) =>
    (a.startedAt ?? '').localeCompare(b.startedAt ?? ''),
  );
  for await (const row of reader.compact('evolution-runs')) {
    if (row.kind !== 'reflection' || typeof row.evolutionId !== 'string')
      continue;
    if (selected && row.revision !== selected && row.parentRef !== selected)
      continue;
    const review = strategyReview(row, current);
    model.reviews.push({
      id: redact(row.evolutionId),
      status: redact(review.status),
      parent: text(row.parentRef),
      revision: text(row.revision),
      reason: text(review.reason),
      changes: labels(row.changes),
    });
  }
  if (!current)
    model.notice =
      'No Strategy checkpoint was recorded. Historical calls may lack Session, Attempt and Step details.';
  else if (!model.calls.length)
    model.notice = 'No calls have been recorded for this Strategy revision.';
  return model;
}
