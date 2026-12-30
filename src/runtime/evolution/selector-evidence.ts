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

import type { JsonObject } from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';

/** Only a contract declaration or a built-in receipt identifies a selector. */
export function isArtifactSelector(record: JsonObject): boolean {
  return (
    record.selectionEvidence === 'artifact-decision' ||
    record.contractId === 'contract.selector-artifacts' ||
    record.pluginId === 'selector.artifact'
  );
}

export function isSelector(record: JsonObject): boolean {
  return (
    isArtifactSelector(record) ||
    String(record.contractId).startsWith('contract.selector')
  );
}

/** Compare the decision with the original call, including reordered candidates. */
export function verifyArtifactDecision(
  input: JsonObject,
  output: JsonObject,
  decision: JsonObject,
) {
  if (
    decision.kind !== 'artifact-decision' ||
    typeof decision.reason !== 'string' ||
    !Array.isArray(decision.candidates) ||
    !Number.isSafeInteger(decision.selectedIndex) ||
    !Array.isArray(input.candidates)
  )
    throw new Error('Invalid artifact selection decision');
  const source = input.candidates;
  const used = new Set<number>();
  const candidates = decision.candidates.map((raw) => {
    const candidate = object(raw);
    const index = candidate.originalIndex;
    if (
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= source.length ||
      used.has(index)
    )
      throw new Error('Invalid artifact selection candidate index');
    used.add(index);
    const supplied = object(source[index]);
    if (
      supplied.candidateRef !== candidate.candidateRef ||
      supplied.measurementRef !== candidate.measurementRef
    )
      throw new Error(
        'Artifact selection does not match the observed candidates',
      );
    return {
      candidateRef: string(candidate.candidateRef),
      measurementRef: string(candidate.measurementRef),
    };
  });
  const chosen = candidates[Number(decision.selectedIndex)];
  if (
    used.size !== source.length ||
    !chosen ||
    chosen.candidateRef !== output.candidateRef ||
    chosen.measurementRef !== output.measurementRef ||
    (output.selectedCandidateRef !== undefined &&
      chosen.candidateRef !== output.selectedCandidateRef)
  )
    throw new Error('Artifact selection does not match the observed result');
  return { candidates, chosen };
}
