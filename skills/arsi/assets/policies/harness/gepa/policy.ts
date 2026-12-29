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

type Progress = {
  baseline: Point;
  best: Point;
  round: number;
  champions: Point[];
  recent: Point[];
};

export default definePolicy({
  id: 'policy.harness-gepa',
  require: {
    proposer: 'contract.proposer',
    evaluator: 'contract.agentbench',
    selector: 'contract.selector-metrics',
  },
  config: { tasks: '', goal: '', rounds: 3 },
  state: { progress: null as Progress | null },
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
    if (!Number.isSafeInteger(ctx.config.rounds) || ctx.config.rounds < 1)
      throw new Error('Expected positive integer rounds');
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
    if (!ctx.state.progress) {
      const baseline = await measure(ctx.application.initialCandidate);
      ctx.state.progress = {
        baseline,
        best: baseline,
        round: 0,
        champions: [],
        recent: [],
      };
      await ctx.checkpoint('measured-base');
    }
    const state = ctx.state.progress;
    while (state.round < ctx.config.rounds) {
      const stop = await ctx.session.run('search', async () => {
        // GEPA-inspired task champions. Each specialist keeps its own single-task evidence.
        if (!state.champions.length) {
          for (const task of tasks)
            state.champions.push(
              await measure(state.baseline.candidateRef, [task]),
            );
        }
        const index = state.round % tasks.length;
        const parent = state.champions[index];
        const ref = await propose(
          parent,
          'Reflect on the task traces. Preserve the selected specialist’s strength on ' +
            tasks[index] +
            ' and generalize a prompt change to address its weaknesses elsewhere.',
          [state.best, ...state.champions, ...state.recent],
        );
        if (ref) {
          const trial = await measure(ref);
          if (trial.score > state.best.score) state.best = trial;
          state.recent = [trial];
          for (const [i, task] of tasks.entries()) {
            const point = await measure(ref, [task]);
            if (point.score > state.champions[i].score)
              state.champions[i] = point;
          }
        }
        state.round++;
        return false;
      });
      if (stop) break;
    }
    return { baseline: state.baseline, ...state.best };
  },
});
