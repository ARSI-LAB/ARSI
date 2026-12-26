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

import type {
  ArtifactStore,
  JsonObject,
  JsonValue,
} from '../../../contracts/index.js';
import { object } from '../../../shared/json.js';

export interface TrainingItem {
  detail: JsonObject;
  feedback: JsonObject | null;
  comparisonKey?: JsonValue;
}
export interface SummarySelection {
  previous?: JsonObject;
  itemIds?: string[];
  // Space left after reserving the initial share for execution previews.
  preferredBytes: number;
}

const bytes = (v: JsonValue): number => Buffer.byteLength(JSON.stringify(v));

function scalar(metrics: JsonObject, key: string): number | null {
  const metric = metrics[key];
  if (!metric || typeof metric !== 'object' || Array.isArray(metric))
    return null;
  const value = metric.value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return typeof value.value === 'number' ? value.value : null;
}

function scoreKey(item: JsonObject): string {
  const metric = object(item.metrics ?? {}).score;
  const definition =
    metric && typeof metric === 'object' && !Array.isArray(metric)
      ? metric.definitionRef
      : null;
  return JSON.stringify([item.id, item.comparisonKey, definition]);
}

/** Never fetch an implicit baseline. Only compare earlier measurements in this authorized read. */
export function previousTrainingMeasurement(
  measurements: JsonObject[],
  current: JsonObject,
): JsonObject | undefined {
  if (
    !current.comparisonKey ||
    !current.experimentId ||
    typeof current.startedAt !== 'string'
  )
    return;
  const start = Date.parse(current.startedAt);
  return measurements
    .filter(
      (m) =>
        m.experimentId === current.experimentId &&
        m.comparisonKey === current.comparisonKey &&
        m.status === 'succeeded' &&
        typeof m.startedAt === 'string' &&
        Date.parse(m.startedAt) < start &&
        typeof m.itemsRef === 'string',
    )
    .sort(
      (a, b) =>
        Date.parse(String(b.startedAt)) - Date.parse(String(a.startedAt)),
    )[0];
}

async function priorScores(
  previous: JsonObject | undefined,
  artifacts: ArtifactStore,
): Promise<Map<string, number>> {
  const scores = new Map<string, number>();
  if (typeof previous?.itemsRef !== 'string') return scores;
  const prior = object(await artifacts.readJson(previous.itemsRef));
  if (!Array.isArray(prior.items)) throw new Error('Invalid Measurement items');
  for (const value of prior.items) {
    const item = object(value);
    const score = scalar(object(item.metrics ?? {}), 'score');
    if (typeof item.id === 'string' && score !== null && item.comparisonKey)
      scores.set(scoreKey(item), score);
  }
  return scores;
}

function summarize(
  { detail, feedback, comparisonKey }: TrainingItem,
  prior: Map<string, number>,
) {
  const metrics = object(detail.metrics);
  const score = scalar(metrics, 'score');
  const previous = prior.get(
    scoreKey({ ...detail, comparisonKey: comparisonKey ?? null }),
  );
  const delta =
    previous !== undefined && score !== null ? score - previous : undefined;
  const checks = Array.isArray(feedback?.checks)
    ? feedback.checks.map((c) => object(c))
    : [];
  const failures = checks.filter(
    (c) => c.status === 'fail' || c.status === 'failed',
  );
  const summary = {
    id: detail.id!,
    status: detail.status!,
    score,
    passed: feedback?.passed ?? null,
    reportedChecks: checks.length,
    failedChecks: failures.length,
    checksComplete: feedback?.checksComplete ?? null,
    feedbackTruncated: feedback?.truncated === true,
    ...(delta !== undefined && { scoreDelta: delta }),
  };
  return {
    summary,
    score,
    delta,
    failure: failures[0]?.id ?? feedback?.executionStatus ?? null,
    failed:
      feedback?.passed === false ||
      failures.length > 0 ||
      detail.status === 'failed',
  };
}

/** Reserve room for all IDs before spending any bytes on per-task feedback. */
export async function selectTrainingItems(
  items: TrainingItem[],
  output: JsonObject,
  artifacts: ArtifactStore,
  budget: number,
  selection: SummarySelection,
): Promise<{ ordered: TrainingItem[]; limit: number; itemLimit: number }> {
  const prior = await priorScores(selection.previous, artifacts);
  const ranked = items.map((item) => ({ item, ...summarize(item, prior) }));
  const summaries = ranked.map((r) => r.summary);
  output.totalItems = items.length;
  if (selection.previous && summaries.some((s) => s.scoreDelta !== undefined))
    output.comparedTo = selection.previous.ref!;
  output.itemSummaries = summaries;
  output.omittedSummaries = 0;
  output.omittedItems = items.length;
  const focus = selection.itemIds && new Set(selection.itemIds);
  if (
    focus &&
    (!focus.size ||
      ranked.filter((r) => focus.has(String(r.summary.id))).length !==
        focus.size)
  )
    throw new Error(
      'readEvidence.itemIds must identify tasks in the supplied measurement',
    );

  // Task coverage takes precedence over verbose definitions and previews.
  const compact = ({
    id,
    score,
    status,
    passed,
  }: (typeof summaries)[number]) => ({ id, score, status, passed });
  if (Number.isFinite(budget) && bytes(output) > budget) {
    output.metricDefinitions = {};
    output.metricDefinitionsOmitted = true;
    if (bytes(output) > budget) {
      delete output.metrics;
      output.metricsOmitted = true;
    }
    if (bytes(output) > budget) {
      output.itemSummaries = summaries.map(compact);
    }
  }
  const byScore = (a: (typeof ranked)[number], b: (typeof ranked)[number]) =>
    Number(b.failed) - Number(a.failed) ||
    (a.score ?? Infinity) - (b.score ?? Infinity) ||
    String(a.summary.id).localeCompare(String(b.summary.id));
  const sorted = [...ranked].sort(byScore);
  if (Number.isFinite(budget) && bytes(output) > budget) {
    const small: JsonObject[] = [];
    output.itemSummaries = small;
    output.omittedSummaries = items.length;
    output.itemsTruncated = true;
    let remaining = budget - bytes(output);
    for (const { summary: s } of sorted) {
      const entry = compact(s);
      const cost = bytes(entry) + 1;
      if (cost > remaining) continue;
      small.push(entry);
      remaining -= cost;
    }
    output.omittedSummaries = items.length - small.length;
  }

  const eligible = sorted.filter(
    (r) => !focus || focus.has(String(r.summary.id)),
  );
  const order = new Set<TrainingItem>();
  if (eligible[0]) order.add(eligible[0].item);
  const regression = eligible
    .filter((v) => (v.delta ?? 0) < 0)
    .sort((a, b) => a.delta! - b.delta!)[0];
  if (regression) order.add(regression.item);
  const seen = new Set<JsonValue>();
  for (const r of eligible) {
    if (r.failed && !seen.has(r.failure)) {
      order.add(r.item);
      seen.add(r.failure);
    }
  }
  for (const r of eligible) order.add(r.item);
  const limit = Math.min(
    budget,
    Math.max(selection.preferredBytes, bytes(output)),
  );
  // A focused read gives one task the full remaining detail budget.
  const remaining = limit - bytes(output);
  const itemLimit =
    !Number.isFinite(remaining) ||
    eligible.reduce((n, r) => n + bytes(r.item.detail) + 1, 0) <= remaining
      ? Infinity
      : Math.floor(remaining / Math.max(1, Math.min(3, eligible.length)));
  return { ordered: [...order], limit, itemLimit };
}
