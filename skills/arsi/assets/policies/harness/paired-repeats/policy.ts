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
type Pair = { control: Point; trial: Point; lift: number };
type Progress = {
  pilot: Point[];
  screens: Point[];
  next: number;
  development: Pair[];
  confirmation: Pair[];
};

export default definePolicy({
  id: 'policy.harness-paired-repeats',
  require: {
    proposer: 'contract.proposer',
    evaluator: 'contract.agentbench',
    selector: 'contract.selector-metrics',
  },
  config: { tasks: '', heldOut: '', goal: '', minLift: 0.1 },
  async run(ctx, state?: Progress) {
    const parse = (ids: string) => ids.split(',').map((id) => id.trim());
    const tasks = parse(ctx.config.tasks);
    const heldOut = parse(ctx.config.heldOut);
    const ids = [...tasks, ...heldOut];
    if (ids.some((id) => !id) || new Set(ids).size !== ids.length)
      throw new Error('Provide unique, disjoint tasks and heldOut IDs');
    if (!ctx.config.goal.trim() || !(ctx.config.minLift > 0))
      throw new Error('Provide a goal and a positive fractional minLift');

    const baseline = ctx.application.initialCandidate;
    const measure = async (
      candidateRef: string,
      taskIds: string[],
    ): Promise<Point> => {
      const { measurementRef } = await ctx.invoke('evaluator', {
        candidateRef,
        taskIds,
      });
      const result = await ctx.invoke('selector', {
        incumbentMeasurementRef: measurementRef,
        candidateMeasurementRef: measurementRef,
      });
      const score = result.candidateValue;
      if (!result.candidateFeasible || score === null)
        throw new Error(result.reason);
      if (score < 0 || (candidateRef === baseline && score === 0))
        throw new Error(
          'Relative lift requires nonnegative scores and a positive baseline',
        );
      return { candidateRef, measurementRef, score };
    };
    if (!state) {
      const pilot: Point[] = [];
      for (let i = 0; i < 3; i++) pilot.push(await measure(baseline, tasks));
      return ctx.checkpoint('measured-base', {
        pilot,
        screens: [],
        next: 0,
        development: [],
        confirmation: [],
      });
    }

    const directions = [
      'Improve input inspection.',
      'Improve tool choice.',
      'Improve recovery from tool errors.',
      'Verify the saved deliverable.',
    ];
    if (state.next < directions.length) {
      const edit = await ctx.invoke('proposer', {
        parent: baseline,
        goal: ctx.config.goal + ' ' + directions[state.next],
        evidenceRefs: state.pilot.map((p) => p.measurementRef),
      });
      if (edit.status === 'created') {
        const ref = edit.candidateRef;
        if (
          ref !== baseline &&
          !state.screens.some((p) => p.candidateRef === ref)
        )
          state.screens.push(await measure(ref, tasks));
      } else if (edit.status !== 'no-change') {
        throw new Error('Expected a single proposal');
      }
      state.next++;
      return ctx.checkpoint('screened', state);
    }

    const { pilot, screens, development, confirmation } = state;
    const mean = pilot.reduce((sum, p) => sum + p.score, 0) / pilot.length;
    const finalist = screens.slice().sort((a, b) => b.score - a.score)[0];
    // The top-level reference identifies a real run. All repeats remain available.
    const finish = (decision: string, selected: Point) => ({
      decision,
      candidateRef: selected.candidateRef,
      measurementRef: selected.measurementRef,
      pilot,
      screens,
      development,
      confirmation,
    });
    if (!finalist || finalist.score <= mean)
      return finish('no-promising-edit', pilot[0]);

    // Use fresh measurements on both sides. Alternate AB and BA within each split.
    const pair = async (taskIds: string[], index: number): Promise<Pair> => {
      const reverse = index % 2 === 1;
      const first = await measure(
        reverse ? finalist.candidateRef : baseline,
        taskIds,
      );
      const second = await measure(
        reverse ? baseline : finalist.candidateRef,
        taskIds,
      );
      const control = reverse ? second : first;
      const trial = reverse ? first : second;
      return {
        control,
        trial,
        lift: (trial.score - control.score) / control.score,
      };
    };
    if (development.length < 2) {
      development.push(await pair(tasks, development.length));
      return ctx.checkpoint('development-pair', state);
    }
    if (development.some((p) => p.lift <= 0))
      return finish('development-not-repeated', development[0].control);

    // No new proposals or early success after opening the held-out split.
    if (confirmation.length < 4) {
      confirmation.push(await pair(heldOut, confirmation.length));
      return ctx.checkpoint('confirmation-pair', state);
    }
    // Allow rounding at the threshold, e.g. 0.60 to 0.66.
    const passed = confirmation.every(
      (p) => p.lift + Number.EPSILON >= ctx.config.minLift,
    );
    return passed
      ? finish('confirmed', confirmation[0].trial)
      : finish('target-not-confirmed', confirmation[0].control);
  },
});
