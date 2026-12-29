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
  id: 'policy.harness-successive-halving',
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

    if (tasks.length < 4)
      throw new Error(
        'Use at least four development tasks in representative prefix order',
      );
    const baseline = await ctx.once('baseline', () =>
      measure(ctx.application.initialCandidate),
    );
    let survivors: string[] = [];
    for (const direction of [
      'Improve planning.',
      'Improve tool selection.',
      'Improve error recovery.',
      'Improve verification.',
    ]) {
      const ref = await ctx.once(direction, () => propose(baseline, direction));
      if (ref && ref !== baseline.candidateRef && !survivors.includes(ref))
        survivors.push(ref);
    }
    for (const size of [
      Math.ceil(tasks.length / 4),
      Math.ceil(tasks.length / 2),
    ]) {
      if (survivors.length <= 1) break;
      const points: Point[] = [];
      for (const ref of survivors)
        points.push(
          await ctx.once(size + '/' + ref, () =>
            measure(ref, tasks.slice(0, size)),
          ),
        );
      survivors = points
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.ceil(points.length / 2))
        .map((point) => point.candidateRef);
    }
    // Only full development scores can replace the baseline.
    const finalist = survivors.length ? await measure(survivors[0]) : baseline;
    const best = finalist.score > baseline.score ? finalist : baseline;
    return { baseline, ...best };
  },
});
