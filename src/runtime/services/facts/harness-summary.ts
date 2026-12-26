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

import type { JsonObject } from '../../../contracts/index.js';
import type { HarnessEvidenceRequest } from '../../../contracts/runtime/services.js';
import type { HarnessItem } from '../../../plugins/shared/evaluator-adapter/evidence-index.js';
import type { EvidenceSource } from '../../../plugins/shared/evaluator-adapter/evidence-source.js';
import {
  publicTask,
  row,
  rows,
} from '../../../plugins/shared/evaluator-adapter/evidence-fields.js';
import { canonical } from '../../../shared/json.js';

export interface EvidenceCase {
  id: string;
  position: number;
  source: EvidenceSource;
  item: HarnessItem;
}
export function evidenceCases(sources: EvidenceSource[]): EvidenceCase[] {
  let n = 0;
  return sources.flatMap((source, position) =>
    source.items.map((item) => ({ id: 'c' + ++n, position, source, item })),
  );
}
export function caseFacts(
  { id, position, item, source }: EvidenceCase,
  multiple: boolean,
): JsonObject {
  return {
    id,
    ...(multiple ? { source: position } : {}),
    ...source.binding,
    ...(source.binding && item.totalTokens !== null
      ? {
          knownTokens: item.totalTokens,
          ...(item.complete !== true && { usage: 'partial' }),
        }
      : {}),
    ...(source.training
      ? {
          outcome: item.outcome,
          ...(item.score === null ? {} : { score: item.score }),
        }
      : {}),
    solveMs: item.solveMs,
    ...(item.timeout ? { timeout: true } : {}),
  };
}
function aggregate(source: EvidenceSource): JsonObject {
  const { items } = source;
  const cases = items.length;
  const known = items.filter((i) => i.totalTokens !== null);
  const result: JsonObject = {
    cases,
    selected: items.filter((i) => i.attemptId).length,
    knownTokens: known.length
      ? known.reduce((n, i) => n + (i.totalTokens ?? 0), 0)
      : null,
    usage: !known.length
      ? 'unknown'
      : known.length === cases && known.every((i) => i.complete === true)
        ? 'complete'
        : 'partial',
  };
  if (source.training) {
    const count = (s: string) => items.filter((i) => i.outcome === s).length;
    Object.assign(result, source.metrics, {
      passed: count('passed'),
      failed: count('failed'),
      unjudged: count('pending') + count('unavailable'),
    });
    if (count('score_only')) result.scoreOnly = count('score_only');
  }
  return result;
}

function representatives(
  items: EvidenceCase[],
  request: HarnessEvidenceRequest,
): EvidenceCase[] {
  if (request.view === 'execution') {
    const first = new Map<number, EvidenceCase>();
    for (const c of items) if (!first.has(c.position)) first.set(c.position, c);
    // Several INV slots can precede every DOM slot. Reserve a sample for
    // each actual arm before filling spare slots with additional executions.
    const byRole = new Map<string, EvidenceCase>();
    for (const c of first.values()) {
      const role = c.source.binding?.role;
      if (role && !byRole.has(role)) byRole.set(role, c);
    }
    return [...new Set([...byRole.values(), ...first.values()])].slice(0, 4);
  }
  const priority = ['failed', 'passed', 'score_only', 'unavailable', 'pending'];
  const sample: EvidenceCase[] = [];
  for (const outcome of priority) {
    const chosen = items.find((c) => c.item.outcome === outcome);
    if (chosen) sample.push(chosen);
    if (sample.length === 2) break;
  }
  return sample;
}

export function evidenceBytes(value: JsonObject): number {
  return Buffer.byteLength(canonical(value));
}

function completeTask(detail: JsonObject): string | undefined {
  const task = row(detail.task);
  if (
    typeof task.prompt === 'string' &&
    task.prompt.length &&
    !task.redacted &&
    !task.truncated &&
    !task.issue &&
    !detail.otherInputs
  )
    return canonical(task);
}

function toolCount(detail: JsonObject): number | undefined {
  const behavior = row(detail.behavior);
  if (
    behavior.complete !== true ||
    behavior.truncated ||
    !Array.isArray(behavior.tools)
  )
    return;
  let calls = 0;
  for (const tool of rows(behavior.tools)) {
    if (typeof tool.calls !== 'number') return;
    calls += tool.calls;
  }
  return calls;
}

// Use only paired observations of the same task. An incomplete count is
// still useful on its own, but subtracting it could invert a comparison.
function annotateComposition(
  cases: EvidenceCase[],
  details: JsonObject[],
): JsonObject | undefined {
  const tasks = details.map(completeTask);
  const base = cases.findIndex((c) => c.source.binding?.role === 'Base');
  const parent = cases[base];
  if (!parent || !tasks[base]) return;
  const reference = details[base];
  let shared = cases.length > 1;
  for (const [i, c] of cases.entries()) {
    if (c.item.id !== parent.item.id || tasks[i] !== tasks[base]) {
      shared = false;
      continue;
    }
    if (
      c.source.binding?.role === 'Base' ||
      !parent.source.measurementKey ||
      c.source.measurementKey !== parent.source.measurementKey
    )
      continue;
    const detail = details[i];
    const delta: JsonObject = {};
    if (
      c.item.complete &&
      parent.item.complete &&
      c.item.totalTokens !== null &&
      parent.item.totalTokens !== null
    )
      delta.knownTokens = c.item.totalTokens - parent.item.totalTokens;
    if (
      typeof detail.requests === 'number' &&
      typeof reference.requests === 'number' &&
      !detail.dropped &&
      !reference.dropped
    )
      delta.requests = detail.requests - reference.requests;
    const a = toolCount(reference),
      b = toolCount(detail);
    if (a !== undefined && b !== undefined) delta.toolCalls = b - a;
    if (Object.keys(delta).length)
      detail.deltaFromBase = { id: parent.id, ...delta };
  }
  if (!shared) return;
  const task = row(reference.task);
  for (const detail of details) delete detail.task;
  return { ...task, ids: cases.map((c) => c.id) };
}

// Split space evenly between non-identical public prompts. Keep room for
// actual execution facts even when the source text contains wide characters.
function fitTask(task: JsonObject, bytes: number): JsonObject {
  if (typeof task.prompt !== 'string') return task;
  const count = Array.from(task.prompt).length;
  const length = evidenceBytes(task);
  if (count <= 1000 && length <= bytes) return task;
  const size = Math.min(
    1000,
    Math.max(24, Math.floor((count * (bytes - 64)) / length)),
  );
  return { ...task, ...publicTask(task, size) };
}

// Whole-batch counts come only from the admitted official selection. The SDK
// is opened for at most two training examples or four execution sources.
export async function compactEvidence(
  sources: EvidenceSource[],
  request: HarnessEvidenceRequest,
  budget: number,
): Promise<JsonObject> {
  const cap = Math.min(budget, 4096);
  const multiple = sources.length > 1;
  const selected = representatives(evidenceCases(sources), request);
  const sample: JsonObject[] = [];
  const summary: JsonObject = multiple
    ? {
        sourceCount: sources.length,
        sources: [],
        omitted: sources.length,
        sample,
      }
    : { ...aggregate(sources[0]), sample };
  if (multiple) {
    const visible: JsonObject[] = [];
    summary.sources = visible;
    for (const [position, source] of sources.entries()) {
      visible.push({
        source: position,
        ...source.binding,
        ...aggregate(source),
      });
      if (evidenceBytes(summary) > cap / 2) {
        visible.pop();
        break;
      }
    }
    summary.omitted = sources.length - visible.length;
  }
  if (evidenceBytes(summary) > cap) {
    const issue = { status: 'budget_exhausted' };
    if (evidenceBytes(issue) > budget)
      throw new Error('Evidence budget too small');
    return issue;
  }
  const details: JsonObject[] = [];
  for (const c of selected) {
    const base = { ...caseFacts(c, multiple), truncated: true };
    sample.push(base);
    if (evidenceBytes(summary) > cap) {
      sample.pop();
      break;
    }
    details.push(await c.source.sample(c.item, request));
  }
  if (
    request.view === 'execution' &&
    sample.length &&
    selected[0].source.binding
  ) {
    const task = annotateComposition(selected.slice(0, sample.length), details);
    const room = Math.floor((cap - evidenceBytes(summary)) / 2);
    if (task) {
      summary.sharedTask = fitTask(task, room);
      if (evidenceBytes(summary) > cap) {
        delete summary.sharedTask;
        for (const detail of details) detail.truncated = true;
      }
    } else {
      for (const detail of details)
        if (detail.task)
          detail.task = fitTask(row(detail.task), room / sample.length);
    }
  }
  for (const [i, detail] of details.entries()) {
    const base = sample[i];
    let truncated = false;
    for (const [key, value] of Object.entries(detail)) {
      base[key] = value;
      if (evidenceBytes(summary) > cap) {
        delete base[key];
        truncated = true;
      }
    }
    if (!truncated && !detail.truncated) delete base.truncated;
  }
  return summary;
}
