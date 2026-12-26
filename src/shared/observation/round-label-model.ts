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

import { readIterationScopes } from '../iterations.js';
export function roundLabel(path: string | null | undefined): string | null {
  const scopes = readIterationScopes(path);
  if (!scopes.length) return null;
  return scopes
    .map((scope, index) => {
      const candidate =
        index > 0 && scopes[index - 1]?.suffix[0] === 'evaluate_batch';
      return `${candidate ? 'Candidate' : 'Round'} ${scope.index + 1}`;
    })
    .join(
      scopes.some((scope) => scope.suffix[0] === 'evaluate_batch')
        ? ' · '
        : ' / ',
    );
}
export function evaluationPathLabel(path: string): string | null {
  const round = roundLabel(path);
  const stage = /(?:^|\/)train(?:\/|$)/.test(path)
    ? 'Training'
    : /(?:^|\/)validate(?:\/|$)/.test(path)
      ? 'Validation'
      : /(?:^|\/)(?:test|final_test)(?:\/|$)/.test(path)
        ? 'Final test'
        : null;
  return round
    ? `${round} · ${stage ?? 'Evaluation'}`
    : /(?:^|\/)baseline(?:\/|$)/.test(path)
      ? 'Baseline evaluation'
      : stage;
}
import type { HarnessStage } from '../../contracts/dashboard.js';
export type { HarnessStage } from '../../contracts/dashboard.js';

export function evaluationGroup(
  refs: string[],
  harness: (ref: string) => HarnessStage | null,
  task: (ref: string) => string | null,
): string | null {
  if (!refs.length || refs.some((ref) => !harness(ref))) return null;
  const rounds = [...new Set(refs.map((ref) => harness(ref)!.round))];
  const taskNames = [
    ...new Set(refs.map(task).filter((name): name is string => name !== null)),
  ];
  return (
    rounds.join(' / ') +
    (taskNames.length === 1
      ? ` · ${taskNames[0]!.replace(/^workbuddy\//, '')}`
      : '')
  );
}
