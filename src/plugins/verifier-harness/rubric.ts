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

import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { OperationRejectedError } from '../../contracts/index.js';
import { parseConfig } from '../../shared/schema.js';
import {
  criteria,
  extensionSchema,
  type Diagnosis,
  type Grade,
  type Ratings,
  type Rubric,
  type RubricExtension,
  type VerifierConfig,
} from './schema.js';

export async function loadRubric(
  config: VerifierConfig['rubric'],
): Promise<Rubric> {
  if (!config.enabled) return {};
  const rubric: Rubric = Object.fromEntries(
    config.dimensions.map((id) => [id, criteria[id]]),
  );
  for (const path of config.extensions) {
    const file = parseConfig<RubricExtension>(
      extensionSchema,
      parse(await readFile(path, 'utf8')),
      'rubric.extensions ' + path,
    );
    for (const { id, criterion } of file.dimensions) {
      if (Object.hasOwn(rubric, id))
        throw new Error('Duplicate rubric dimension ' + id);
      if (Object.keys(rubric).length >= 20)
        throw new Error('rubric supports at most 20 dimensions');
      rubric[id] = criterion;
    }
  }
  return rubric;
}

export function rubricPrompt(rubric: Rubric, comparison = false): string {
  if (!Object.keys(rubric).length) return '';
  return (
    ' Rate each behavioral criterion ' +
    (comparison
      ? 'for BEFORE only. The after ratings are fixed. Explain important changes.'
      : 'for this rollout, separately from the native score.') +
    ' Use pass for demonstrated compliance, partial for incomplete behavior, fail for a demonstrated defect. Cite 1-3 displayed steps per observed rating.' +
    (comparison
      ? ''
      : ' For partial/fail you can instead cite one evidence-backed issue by its 1-based number in issues (field issue).') +
    ' Use unknown for insufficient or omitted evidence and not-applicable for irrelevant criteria. Omit references for both. Do not infer failure from silence.'
  );
}

export function checkRatings(
  ratings: Ratings | undefined,
  steps: number[],
  issues?: Diagnosis['issues'],
): void {
  for (const [id, r] of Object.entries(ratings ?? {})) {
    const reject = (why: string) => {
      throw new OperationRejectedError('ratings.' + id + ' ' + why);
    };
    if (r.grade === 'unknown' || r.grade === 'not-applicable') {
      if (r.steps || r.issue !== undefined) reject('should omit references');
      continue;
    }
    if (r.steps?.some((n) => !steps.includes(n)))
      reject('must cite displayed steps');
    if (r.issue !== undefined) {
      const issue = issues?.[r.issue - 1];
      if (
        r.grade === 'pass' ||
        !issue ||
        (!issue.steps.length && !issue.checkIds.length)
      )
        reject('requires an evidence-backed issue for partial or fail');
    } else if (!r.steps?.length) reject('requires evidence or unknown');
  }
}

const rank: Partial<Record<Grade, number>> = { fail: 0, partial: 1, pass: 2 };
type Transition = {
  dimension: string;
  before: Grade;
  after: Grade;
  change: 'improved' | 'regressed' | 'unchanged' | 'unassessed';
};
export function transitions(before: Ratings, after: Ratings): Transition[] {
  return Object.entries(before).map(([dimension, r]) => {
    const a = rank[r.grade],
      b = rank[after[dimension].grade];
    return {
      dimension,
      before: r.grade,
      after: after[dimension].grade,
      change:
        a === undefined || b === undefined
          ? 'unassessed'
          : a < b
            ? 'improved'
            : a > b
              ? 'regressed'
              : 'unchanged',
    };
  });
}

export function summarizeBehavior(
  rubric: Rubric,
  diagnoses: Diagnosis[],
  pairs: { behavior?: Transition[] }[],
): {
  dimension: string;
  counts: Record<Grade, number>;
  assessed: number;
  regressions: number;
  improvements: number;
}[] {
  return Object.keys(rubric).map((dimension) => {
    const counts = {
      pass: 0,
      partial: 0,
      fail: 0,
      unknown: 0,
      'not-applicable': 0,
    };
    for (const diagnosis of diagnoses)
      counts[diagnosis.ratings![dimension].grade]++;
    const changes = pairs
      .flatMap((p) => p.behavior ?? [])
      .filter((t) => t.dimension === dimension);
    return {
      dimension,
      counts,
      assessed: counts.pass + counts.partial + counts.fail,
      regressions: changes.filter((t) => t.change === 'regressed').length,
      improvements: changes.filter((t) => t.change === 'improved').length,
    };
  });
}
