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

import type { ArtifactStore, JsonObject } from '../../contracts/index.js';
import { definition } from '../shared/evaluator-adapter/metric.js';
export async function successRate(
  artifacts: ArtifactStore,
  summary: JsonObject | null,
  sourceRef: string | null,
): Promise<JsonObject> {
  const definitionRef = await definition(
    artifacts,
    'successRate',
    'ratio',
    'scalar',
    'success-rate.rate',
    'native selected/denominator rules; no independent reweighting',
  );
  const rate = summary?.rate;
  if (
    typeof rate === 'number' &&
    Number.isFinite(rate) &&
    rate >= 0 &&
    rate <= 1 &&
    sourceRef
  )
    return {
      definitionRef,
      status: 'available',
      value: { kind: 'scalar', value: rate },
      source: { artifactRef: sourceRef, pointer: '/metrics/success-rate/rate' },
    };
  return {
    definitionRef,
    status: 'unavailable',
    value: null,
    reason: 'Native success-rate was not available',
    source: null,
  };
}
/** Preserve the SDK's partial-credit mean and denominator, including failed tasks. */
export async function meanReward(
  artifacts: ArtifactStore,
  summary: JsonObject | null,
  sourceRef: string | null,
): Promise<JsonObject> {
  const definitionRef = await definition(
    artifacts,
    'meanReward',
    'score',
    'scalar',
    'harbor-score.meanReward',
    'native selected/denominator rules; no independent reweighting',
  );
  const reward = summary?.meanReward;
  if (typeof reward === 'number' && Number.isFinite(reward) && sourceRef)
    return {
      definitionRef,
      status: 'available',
      value: { kind: 'scalar', value: reward },
      source: {
        artifactRef: sourceRef,
        pointer: '/metrics/harbor-score/meanReward',
      },
    };
  return {
    definitionRef,
    status: 'unavailable',
    value: null,
    reason: 'Native harbor-score meanReward was not available',
    source: null,
  };
}
