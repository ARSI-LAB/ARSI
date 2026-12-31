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
  reruns: Point[];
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
  state: { progress: null as Progress | null },
  async run(ctx) {
    const parse = (ids: string) => ids.split(',').map((id) => id.trim());
    const tasks = parse(ctx.config.tasks);
    const heldOut = ctx.config.heldOut.trim() ? parse(ctx.config.heldOut) : [];
    const ids = [...tasks, ...heldOut];
    if (ids.some((id) => !id) || new Set(ids).size !== ids.length)
      throw new Error('Provide unique, disjoint tasks and heldOut IDs');
    if (!ctx.config.goal.trim() || !(ctx.config.minLift > 0))
      throw new Error('Provide a goal and a positive fractional minLift');

    const baseline = ctx.application.initialCandidate;
    const measure = async (
      candidateRef: string,
      taskIds: string[],
      anchor?: Point,
    ): Promise<Point> => {
      const { measurementRef } = await ctx.invoke('evaluator', {
        candidateRef,
        taskIds,
      });
      const result = await ctx.invoke('selector', {
        incumbentMeasurementRef: anchor?.measurementRef ?? measurementRef,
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
    if (!ctx.state.progress) {
      const pilot: Point[] = [];
      for (let i = 0; i < 3; i++)
        pilot.push(await measure(baseline, tasks, pilot[0]));
      ctx.state.progress = {
        pilot,
        screens: [],
        next: 0,
        reruns: [],
        development: [],
        confirmation: [],
      };
      await ctx.checkpoint('measured-base');
    }
    const state = ctx.state.progress;

    const directions = [
      'Improve input inspection.',
      'Improve tool choice.',
      'Improve recovery from tool errors.',
      'Verify the saved deliverable.',
    ];
    while (state.next < directions.length) {
      await ctx.session.run('screened', async () => {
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
            state.screens.push(await measure(ref, tasks, state.pilot[0]));
        } else if (edit.status !== 'no-change') {
          throw new Error('Expected a single proposal');
        }
        state.next++;
      });
    }

    const { pilot, screens, development, confirmation } = state;
    const profile = await ctx.invoke('selector', {
      incumbentMeasurementRefs: pilot.map((p) => p.measurementRef),
    });
    const mean = profile.incumbentValue;
    const ranked = screens.slice().sort((a, b) => b.score - a.score);
    const leaders = ranked.slice(0, 2);
    if (
      !state.reruns.length &&
      leaders.length === 2 &&
      leaders[0].score > mean &&
      leaders[0].score - leaders[1].score <= profile.statistics!.incumbent.range
    ) {
      for (const p of leaders)
        state.reruns.push(await measure(p.candidateRef, tasks, pilot[0]));
      await ctx.checkpoint('repeat-leaders');
    }
    const finalists = state.reruns.length
      ? state.reruns.map((p, i) => ({
          candidateRef: p.candidateRef,
          score: (p.score + leaders[i].score) / 2,
        }))
      : ranked;
    const finalist = finalists.sort((a, b) => b.score - a.score)[0];
    // The top-level reference identifies a real run. All repeats remain available.
    const finish = (decision: string, selected: Point) => ({
      decision,
      candidateRef: selected.candidateRef,
      measurementRef: selected.measurementRef,
      pilot,
      reruns: state.reruns,
      pilotStatistics: profile.statistics!,
      screens,
      development,
      confirmation,
    });
    if (!finalist || finalist.score <= mean)
      return finish('no-promising-edit', pilot[0]);

    // Use fresh measurements on both sides. Alternate AB and BA within each split.
    const pair = async (
      taskIds: string[],
      index: number,
      anchor?: Point,
    ): Promise<Pair> => {
      const reverse = index % 2 === 1;
      const first = await measure(
        reverse ? finalist.candidateRef : baseline,
        taskIds,
        anchor,
      );
      const second = await measure(
        reverse ? baseline : finalist.candidateRef,
        taskIds,
        first,
      );
      const control = reverse ? second : first;
      const trial = reverse ? first : second;
      return {
        control,
        trial,
        lift: (trial.score - control.score) / control.score,
      };
    };
    while (development.length < 2) {
      await ctx.session.run('development-pair', async () => {
        development.push(await pair(tasks, development.length, pilot[0]));
      });
    }
    const compare = async (pairs: Pair[]) =>
      ctx.invoke('selector', {
        incumbentMeasurementRefs: pairs.map((p) => p.control.measurementRef),
        candidateMeasurementRefs: pairs.map((p) => p.trial.measurementRef),
      });
    const dev = await compare(development);
    if (!dev.accepted || development.some((p) => p.lift <= 0))
      return {
        ...finish('development-not-repeated', development[0].control),
        dev,
      };

    if (!heldOut.length)
      return { ...finish('development-only', development[0].trial), dev };
    // No new proposals or early success after opening the held-out split.
    while (confirmation.length < 4) {
      await ctx.session.run('confirmation-pair', async () => {
        confirmation.push(
          await pair(heldOut, confirmation.length, confirmation[0]?.control),
        );
      });
    }
    // Allow rounding at the threshold, e.g. 0.60 to 0.66.
    const held = await compare(confirmation);
    const passed =
      held.accepted &&
      confirmation.every((p) => p.lift + Number.EPSILON >= ctx.config.minLift);
    return {
      ...(passed
        ? finish('confirmed', confirmation[0].trial)
        : finish('target-not-confirmed', confirmation[0].control)),
      dev,
      held,
    };
  },
});
