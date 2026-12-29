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

import { definePolicy } from 'arsi/policy';

type Point = { candidateRef: string; measurementRef: string; score: number };

export default definePolicy({
  id: 'policy.harness-harness-composition',
  require: {
    proposer: 'contract.proposer',
    evaluator: 'contract.agentbench',
    selector: 'contract.selector-metrics',
  },
  config: { tasks: '', goal: '' },
  async run(ctx) {
    const tasks = ctx.config.tasks.split(',').map((id) => id.trim());
    if (
      !ctx.config.goal.trim() ||
      tasks.some((id) => !id) ||
      new Set(tasks).size !== tasks.length
    )
      throw new Error(
        'Provide a goal and unique comma-separated development task IDs',
      );

    // Rank a single maximized metric. Fail closed on missing or infeasible scores.
    const measure = async (
      candidateRef: string,
      taskIds = tasks,
    ): Promise<Point> => {
      const { measurementRef } = await ctx.invoke('evaluator', {
        candidateRef,
        taskIds,
      });
      const result = await ctx.invoke('selector', {
        incumbentMeasurementRef: measurementRef,
        candidateMeasurementRef: measurementRef,
      });
      if (!result.candidateFeasible || result.candidateValue === null)
        throw new Error(result.reason);
      return { candidateRef, measurementRef, score: result.candidateValue };
    };
    const propose = async (
      parent: Point,
      direction: string,
      evidence: Point[] = [],
    ) => {
      const edit = await ctx.invoke('proposer', {
        parent: parent.candidateRef,
        goal: ctx.config.goal + ' ' + direction,
        evidenceRefs: [
          ...new Set(
            [parent, ...evidence].map((point) => point.measurementRef),
          ),
        ],
      });
      if (edit.status === 'no-change') return null;
      if (edit.status !== 'created')
        throw new Error('Expected a single proposal');
      return edit.candidateRef;
    };

    const baseline = await ctx.once('baseline', () =>
      measure(ctx.application.initialCandidate),
    );
    let best = baseline;
    const gains: { direction: string; point: Point }[] = [];
    for (const direction of [
      'Change only planning and decomposition.',
      'Change only tool choice and recovery.',
      'Change only final verification and repair.',
    ]) {
      const ref = await ctx.once(direction, () => propose(baseline, direction));
      if (!ref) continue;
      const point = await ctx.once('measure/' + direction, () => measure(ref));
      if (point.score > baseline.score) gains.push({ direction, point });
      if (point.score > best.score) best = point;
    }
    // Treat the combined change as a new hypothesis. Effects need not be additive.
    if (gains.length >= 2) {
      const ref = await propose(
        best,
        'Integrate the compatible improvements from these independent trials: ' +
          JSON.stringify(gains),
        gains.map((gain) => gain.point),
      );
      if (ref) {
        const combined = await measure(ref);
        if (combined.score > best.score) best = combined;
      }
    }
    return { baseline, ...best };
  },
});
