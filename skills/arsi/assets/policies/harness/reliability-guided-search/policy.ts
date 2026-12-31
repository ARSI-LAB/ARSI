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

type State = {
  pilot: string[];
  candidate: string;
  controls: string[];
  trials: string[];
};

// Development only. Use the same maximizing direction and units for item and aggregate scores.
export default definePolicy({
  id: 'policy.harness-reliability-guided-search',
  require: {
    proposer: 'contract.proposer',
    evaluator: 'contract.agentbench',
    selector: 'contract.selector-metrics',
    verifier: 'contract.verifier',
  },
  config: { tasks: '', goal: '', itemMetric: 'score', minRange: 0.1 },
  state: { pilot: [], candidate: '', controls: [], trials: [] } as State,
  async run(ctx) {
    const s = ctx.state;
    const { goal, itemMetric, minRange } = ctx.config;
    const tasks = ctx.config.tasks.split(',').map((t) => t.trim());
    if (
      !goal.trim() ||
      !itemMetric.trim() ||
      minRange <= 0 ||
      tasks.some((t) => !t) ||
      new Set(tasks).size !== tasks.length
    )
      throw new Error(
        'Expected a goal, unique development tasks, item metric and positive range threshold',
      );
    const base = ctx.application.initialCandidate;
    const measure = async (candidateRef: string) =>
      (await ctx.invoke('evaluator', { candidateRef, taskIds: tasks }))
        .measurementRef;
    if (!s.pilot.length) {
      for (let i = 0; i < 3; i++) s.pilot.push(await measure(base));
      await ctx.checkpoint('pilot');
    }
    const pilot = await ctx.invoke('selector', {
      incumbentMeasurementRefs: s.pilot,
      itemMetric,
    });
    const potential = (r: { max: number; mean: number }) => r.max - r.mean;
    const focus = pilot.items
      ?.filter((r) => r.incumbent.range >= minRange)
      .sort((a, b) => potential(b.incumbent) - potential(a.incumbent))[0];
    if (!s.candidate) {
      const plan = focus
        ? goal +
          ' Compare success and failure on ' +
          focus.itemId +
          '. Identify the earliest evidence-backed divergence. Check environment and alternative explanations. Repair a transferable behavior without task-specific rules.'
        : goal;
      const analysis = focus
        ? (
            await ctx.invoke('verifier', {
              goal: plan,
              subject: {
                candidateRef: base,
                measurementRefs: [focus.incumbent.worstMeasurementRef],
              },
              comparisons: {
                previous: {
                  candidateRef: base,
                  measurementRefs: [focus.incumbent.bestMeasurementRef],
                },
              },
            })
          ).trainingAnalysis
        : undefined;
      const edit = await ctx.invoke('proposer', {
        parent: base,
        goal: plan,
        evidenceRefs: analysis?.evidenceRefs ?? s.pilot,
        ...(analysis ? { observations: { trainingAnalysis: analysis } } : {}),
      });
      if (edit.status === 'batch') throw new Error('Expected a single edit');
      if (edit.status === 'no-change' || edit.candidateRef === base)
        return {
          candidateRef: base,
          measurementRef: s.pilot[0],
          decision: 'no-change',
          pilot,
        };
      s.candidate = edit.candidateRef;
      await ctx.checkpoint('proposed');
    }
    while (s.controls.length < (focus ? 2 : 1)) {
      await ctx.session.run('pair', async () => {
        const reverse = s.controls.length > 0;
        const first = await measure(reverse ? s.candidate : base);
        const second = await measure(reverse ? base : s.candidate);
        s.controls.push(reverse ? second : first);
        s.trials.push(reverse ? first : second);
      });
    }
    await ctx.invoke('selector', {
      incumbentMeasurementRefs: [s.pilot[0], s.controls[0]],
      itemMetric,
    });
    const result = await ctx.invoke('selector', {
      incumbentMeasurementRefs: s.controls,
      candidateMeasurementRefs: s.trials,
      itemMetric,
    });
    const task = result.items?.find((r) => r.itemId === focus?.itemId);
    const improved =
      result.accepted &&
      result.statistics!.paired!.losses === 0 &&
      (!focus || (task?.paired?.meanDifference ?? 0) > 0);
    return {
      candidateRef: improved ? s.candidate : base,
      measurementRef: improved ? s.trials[0] : s.controls[0],
      decision: 'development-only',
      focus: focus?.itemId ?? null,
      pilot,
      result,
    };
  },
});
