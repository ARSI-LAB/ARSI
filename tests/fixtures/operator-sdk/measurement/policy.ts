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

import { definePolicy, type JsonObject } from 'arsi/policy';

export default definePolicy({
  id: 'test.operator-measurement',
  require: {
    evaluator: 'contract.operatorbench',
    selector: 'contract.selector-metrics',
  },
  configSchema: { type: 'object' },
  async run(ctx): Promise<JsonObject> {
    const candidateRef = ctx.application.initialCandidate;
    const { caseIds, diagnostic } = ctx.config;
    const invoke = (name: string, binding: string, input: JsonObject) =>
      ctx.step(name, () => ctx.invoke(binding, input));
    const evaluate = (name: string) =>
      invoke(name, 'evaluator', { action: 'evaluate', candidateRef, caseIds });
    const { measurementRef: baseline } = await evaluate('evaluate_baseline');
    await invoke('check_baseline', 'selector', {
      incumbentMeasurementRef: baseline,
      candidateMeasurementRef: baseline,
    });
    const result = {
      bestCandidateRef: candidateRef,
      bestMeasurementRef: baseline,
      attempts: [],
    };
    if (diagnostic) {
      const profile = await invoke('profile_baseline', 'evaluator', {
        action: 'profile',
        candidateRef,
        caseIds,
        assessmentMeasurementRef: baseline,
      });
      return {
        ...result,
        finalMeasurementRef: null,
        finalDecisionRef: null,
        finalValidity: 'not-run',
        diagnosticMeasurementRef: profile.measurementRef,
        collectionStatus: profile.collectionStatus,
        stopReason: 'diagnostic-only',
      };
    }
    const final = await evaluate('evaluate_final');
    const decision = await invoke('check_final', 'selector', {
      incumbentMeasurementRef: baseline,
      candidateMeasurementRef: final.measurementRef,
    });
    return {
      ...result,
      finalMeasurementRef: final.measurementRef,
      finalDecisionRef: decision.decisionRef,
      finalValidity: decision.candidateFeasible ? 'valid' : 'invalid',
      stopReason: 'baseline-only',
    };
  },
});
