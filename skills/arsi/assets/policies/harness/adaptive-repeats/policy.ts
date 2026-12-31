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

type Screen = { candidateRef: string; measurementRef: string; score: number };
type Race = { candidateRef: string; controls: string[]; trials: string[] };
type State = {
  pilot: string[];
  screens: Screen[];
  round: number;
  races: Race[];
  next: number;
};

// Development only. For maximized objectives, margin is in raw metric units.
export default definePolicy({
  id: 'policy.harness-adaptive-repeats',
  require: {
    proposer: 'contract.proposer',
    evaluator: 'contract.agentbench',
    selector: 'contract.selector-metrics',
  },
  config: { tasks: '', goal: '', rounds: 4, maxPairs: 3, margin: 0 },
  state: { pilot: [], screens: [], round: 0, races: [], next: 0 } as State,
  async run(ctx) {
    const s = ctx.state;
    const { goal, rounds, maxPairs, margin } = ctx.config;
    const tasks = ctx.config.tasks.split(',').map((t) => t.trim());
    if (
      !goal.trim() ||
      tasks.some((t) => !t) ||
      new Set(tasks).size !== tasks.length ||
      ![rounds, maxPairs].every((n) => Number.isSafeInteger(n) && n > 0) ||
      margin < 0
    )
      throw new Error(
        'Expected unique development tasks, goal, positive counts and nonnegative margin',
      );
    const base = ctx.application.initialCandidate;
    const measure = async (candidateRef: string) =>
      (await ctx.invoke('evaluator', { candidateRef, taskIds: tasks }))
        .measurementRef;
    if (!s.pilot.length) {
      s.pilot.push(await measure(base), await measure(base));
      await ctx.checkpoint('pilot');
    }
    while (s.round < rounds) {
      await ctx.session.run('screen', async () => {
        const edit = await ctx.invoke('proposer', {
          parent: base,
          goal:
            goal +
            ' Test a distinct hypothesis. Avoid repeating earlier screens.',
          evidenceRefs: s.pilot,
          observations: { screens: s.screens },
        });
        if (edit.status === 'batch')
          throw new Error('Expected a single proposal');
        if (
          edit.status === 'created' &&
          edit.candidateRef !== base &&
          !s.screens.some((t) => t.candidateRef === edit.candidateRef)
        ) {
          const measurementRef = await measure(edit.candidateRef);
          const check = await ctx.invoke('selector', {
            incumbentMeasurementRef: s.pilot[0],
            candidateMeasurementRef: measurementRef,
          });
          if (check.candidateFeasible && check.candidateValue !== null)
            s.screens.push({
              candidateRef: edit.candidateRef,
              measurementRef,
              score: check.candidateValue,
            });
        }
        s.round++;
      });
    }
    const pilot = (
      await ctx.invoke('selector', { incumbentMeasurementRefs: s.pilot })
    ).statistics!.incumbent;
    const band = Math.max(pilot.range, margin);
    if (!s.races.length) {
      const ranked = s.screens.slice().sort((a, b) => b.score - a.score);
      for (const t of ranked.slice(0, 2)) {
        if (t.score + band < pilot.mean || ranked[0].score - t.score > band)
          break;
        s.races.push({
          candidateRef: t.candidateRef,
          controls: [],
          trials: [],
        });
      }
    }
    const compare = async (r: Race) =>
      ctx.invoke('selector', {
        incumbentMeasurementRefs: r.controls,
        candidateMeasurementRefs: r.trials,
      });
    while (s.next < s.races.length) {
      await ctx.session.run('fresh-pair', async () => {
        const r = s.races[s.next];
        const reverse = r.controls.length % 2 === 1;
        const first = await measure(reverse ? r.candidateRef : base);
        const second = await measure(reverse ? base : r.candidateRef);
        r.controls.push(reverse ? second : first);
        r.trials.push(reverse ? first : second);
        if (!reverse && r.controls.length === 1)
          await ctx.invoke('selector', {
            incumbentMeasurementRefs: [s.pilot[0], r.controls[0]],
          });
        const result = await compare(r);
        const paired = result.statistics!.paired;
        // Spend another pair on a close decision or conflicting signs, up to the fixed cap.
        const close =
          paired !== null &&
          (Math.abs(paired.meanDifference) <= band ||
            paired.wins * paired.losses > 0);
        if (
          !result.candidateFeasible ||
          !close ||
          r.controls.length >= maxPairs
        )
          s.next++;
      });
    }
    const comparisons = [];
    for (const race of s.races) comparisons.push(await compare(race));
    const best = comparisons
      .filter(
        (c) =>
          c.accepted &&
          c.statistics!.paired!.wins > c.statistics!.paired!.losses,
      )
      .sort(
        (a, b) =>
          b.statistics!.paired!.meanDifference -
          a.statistics!.paired!.meanDifference,
      )[0];
    return {
      candidateRef: best?.selectedCandidateRef ?? base,
      measurementRef: best?.measurementRef ?? s.pilot[0],
      decision: 'development-only',
      pilot,
      screens: s.screens,
      races: s.races,
      comparisons,
    };
  },
});
