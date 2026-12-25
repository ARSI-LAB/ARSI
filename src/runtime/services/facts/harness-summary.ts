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
    return [...first.values()].slice(0, 4);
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
      visible.push({ source: position, ...aggregate(source) });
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
  for (const c of selected) {
    const base = caseFacts(c, multiple);
    sample.push(base);
    if (evidenceBytes(summary) > cap) {
      sample.pop();
      break;
    }
    const detail = await c.source.sample(c.item, request);
    for (const [key, value] of Object.entries(detail)) {
      base[key] = value;
      if (evidenceBytes(summary) > cap) {
        delete base[key];
        base.truncated = true;
      }
    }
    if (evidenceBytes(summary) > cap) {
      sample.pop();
      break;
    }
  }
  return summary;
}
