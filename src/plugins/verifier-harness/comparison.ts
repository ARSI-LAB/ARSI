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

import {
  parseFileTree,
  type RuntimeContext,
  type VerifierInput,
  type JsonObject,
} from '../../contracts/index.js';
import { OperationRejectedError } from '../../contracts/runtime/errors.js';
import { analyze, parallel } from './agent.js';
import { readRun, type Rollout } from './evidence.js';
import { checkRatings, rubricPrompt, transitions } from './rubric.js';
import {
  differenceSchema,
  type Difference,
  type Diagnosis,
  type Rubric,
  type VerifierConfig,
} from './schema.js';

export function checkSteps(steps: number[], run: Rollout): void {
  if (steps.some((n) => !run.steps.includes(n)))
    throw new OperationRejectedError('Cite only displayed steps');
}

export function statistics(values: (number | null)[]): {
  n: number;
  missing: number;
  mean: number | null;
  min: number | null;
  max: number | null;
  repeated: boolean;
} {
  const scores = values.filter((v) => v !== null);
  const n = scores.length;
  return {
    n,
    missing: values.length - n,
    mean: n ? scores.reduce((a, b) => a + b, 0) / n : null,
    min: n ? Math.min(...scores) : null,
    max: n ? Math.max(...scores) : null,
    repeated: n >= 2,
  };
}

type Pair = {
  role: string;
  before: Rollout;
  after: Rollout;
  delta: number | null;
  regressed: boolean;
  improved: boolean;
  toolCallDelta: number | null;
  analysis: Difference | null;
};
type Collection = {
  subjects: Rollout[];
  refs: string[];
  taskIds: string[];
  pairs: Pair[];
  comparisonsByTask: JsonObject[];
  changes: Map<string, string[]>;
  coverage: JsonObject[];
};
type Compared = Omit<Pair, 'before' | 'after'> & {
  behavior?: ReturnType<typeof transitions>;
  sharedWith?: string;
  before: Rollout['facts'];
  after: Rollout['facts'];
};

async function changedFiles(ctx: RuntimeContext, ref: string) {
  const candidate = await ctx.readCandidate(ref);
  const tree = parseFileTree(
    await ctx.artifacts.readJson(candidate.artifactRef),
  );
  return new Map(tree.files.map((f) => [f.path, f.mode + ':' + f.base64]));
}

export async function collect(
  ctx: RuntimeContext,
  input: VerifierInput,
  config: VerifierConfig,
): Promise<Collection> {
  const { subject, comparisons = {} } = input;
  const roles = ['parent', 'baseline', 'leader', 'previous'] as const;
  if (
    comparisons.parent &&
    (await ctx.readCandidate(subject.candidateRef)).parentRef !==
      comparisons.parent.candidateRef
  )
    throw new Error('Verifier parent must match the candidate lineage');
  const groups = roles.flatMap((role) =>
    comparisons[role] ? [{ role, ...comparisons[role] }] : [],
  );
  const refs = [
    ...new Set([
      ...subject.measurementRefs,
      ...groups.flatMap((g) => g.measurementRefs),
    ]),
  ];
  const runs = new Map<string, Awaited<ReturnType<typeof readRun>>>();
  for (const ref of refs) {
    ctx.signal.throwIfAborted();
    runs.set(ref, await readRun(ctx, ref, config.rollout));
  }
  const first = runs.get(subject.measurementRefs[0])!;
  const taskIds = [...first.tasks.keys()];
  for (const run of runs.values()) {
    if (
      runs.size > 1 &&
      (!first.key ||
        run.key !== first.key ||
        run.tasks.size !== taskIds.length ||
        taskIds.some(
          (id) =>
            !run.tasks.has(id) ||
            first.tasks.get(id)!.evidence.taskPrompt !==
              run.tasks.get(id)!.evidence.taskPrompt ||
            first.tasks.get(id)!.facts.definitionRef !==
              run.tasks.get(id)!.facts.definitionRef,
        ))
    )
      throw new Error(
        'Verifier comparisons require matching conditions, tasks and score definitions',
      );
  }
  const subjects = subject.measurementRefs.flatMap((ref) => [
    ...runs.get(ref)!.tasks.values(),
  ]);
  const pairs: Pair[] = [];
  const comparisonsByTask: JsonObject[] = [];
  const changes = new Map<string, string[]>();
  const current = groups.length
    ? await changedFiles(ctx, subject.candidateRef)
    : new Map<string, string>();
  for (const group of groups) {
    if (
      group.measurementRefs.some((ref) => subject.measurementRefs.includes(ref))
    )
      throw new Error('Cannot compare a run with itself');
    const previous = await changedFiles(ctx, group.candidateRef);
    changes.set(
      group.role,
      [...new Set([...previous.keys(), ...current.keys()])]
        .filter((k) => previous.get(k) !== current.get(k))
        .sort(),
    );
    for (const taskId of taskIds) {
      const aligned: Pair[] = [];
      for (
        let i = 0;
        i <
        Math.min(subject.measurementRefs.length, group.measurementRefs.length);
        i++
      ) {
        const before = runs.get(group.measurementRefs[i])!.tasks.get(taskId)!;
        const after = runs.get(subject.measurementRefs[i])!.tasks.get(taskId)!;
        const a = before.facts,
          b = after.facts;
        const delta =
          a.score === null || b.score === null ? null : b.score - a.score;
        const regressed =
          (a.passed === true && b.passed === false) ||
          (delta !== null && delta < 0);
        const improved =
          (a.passed === false && b.passed === true) ||
          (delta !== null && delta > 0);
        const pair = {
          role: group.role,
          before,
          after,
          delta,
          regressed,
          improved,
          toolCallDelta:
            a.toolCalls === null || b.toolCalls === null
              ? null
              : b.toolCalls - a.toolCalls,
          analysis: null,
        };
        pairs.push(pair);
        aligned.push(pair);
      }
      comparisonsByTask.push({
        role: group.role,
        taskId,
        delta: statistics(aligned.map((p) => p.delta)),
        positivePairs: aligned.filter((p) => p.delta !== null && p.delta > 0)
          .length,
        regressions: aligned.filter((p) => p.regressed).length,
        unpaired: Math.abs(
          subject.measurementRefs.length - group.measurementRefs.length,
        ),
      });
    }
  }
  return {
    subjects,
    refs,
    taskIds,
    pairs,
    comparisonsByTask,
    changes,
    coverage: [...runs].map(([measurementRef, r]) => ({
      measurementRef,
      coverage: r.coverage ?? null,
    })),
  };
}

export async function compare(
  ctx: RuntimeContext,
  input: VerifierInput,
  config: VerifierConfig,
  data: Collection,
  rubric: Rubric,
  diagnoses: Diagnosis[],
): Promise<Compared[]> {
  const { pairs, changes } = data;
  const afterRatings = new Map(
    data.subjects.map((r, i) => [r, diagnoses[i].ratings]),
  );
  const schema = differenceSchema(rubric);
  const settings = config.differential;
  const key = (p: Pair) =>
    JSON.stringify([
      p.before.facts.measurementRef,
      p.after.facts.measurementRef,
      p.after.facts.taskId,
    ]);
  const distinct = new Map<string, Pair>();
  for (const p of pairs) if (!distinct.has(key(p))) distinct.set(key(p), p);
  const priority = (p: Pair) =>
    Number(p.regressed) * 4 +
    Number(p.role === 'parent') * 2 +
    Number(p.improved);
  const selected = [...distinct.values()]
    .filter(
      (p) =>
        settings.enabled &&
        (settings.analysisMode === 'all' ||
          p.before.facts.passed !== p.after.facts.passed ||
          (p.delta !== null &&
            Math.abs(p.delta) >= settings.scoreDeltaThreshold)),
    )
    .sort(
      (a, b) =>
        priority(b) - priority(a) ||
        Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0),
    )
    .slice(0, settings.maxPairs);
  await parallel(
    selected,
    config.rollout.concurrency,
    ctx,
    async (p, scope) => {
      const { taskPrompt, ...before } = p.before.evidence;
      const { taskPrompt: _samePrompt, ...after } = p.after.evidence;
      const fixed = afterRatings.get(p.after);
      p.analysis = await analyze<Difference>(
        scope,
        config.agentRef,
        'difference',
        'Compare the same task before and after. Identify the earliest relevant behavior divergence, activation of changed skills, tools or workflow, altered checks and completion. Cite displayed step numbers on each side. Explain possible alternative causes including noise. Treat file changes as context, never proof. Recommend a targeted fix or repeat. Use uncertain when the hypothesis cannot be tested. Check aliases are local to each side. Compare labels, not aliases.' +
          rubricPrompt(rubric, true),
        {
          goal: input.goal,
          hypothesis: input.hypothesis ?? null,
          role: p.role,
          changedPaths: changes.get(p.role)!.slice(0, 60),
          taskPrompt,
          before,
          after,
          ...(fixed
            ? {
                rubric,
                afterGrades: Object.fromEntries(
                  Object.entries(fixed).map(([k, v]) => [k, v.grade]),
                ),
              }
            : {}),
          scoreDelta: p.delta,
        },
        schema,
        (v) => {
          checkSteps(v.beforeSteps, p.before);
          checkSteps(v.afterSteps, p.after);
          checkRatings(v.ratings, p.before.steps);
        },
      );
    },
  );
  return pairs.map((p) => {
    const source = distinct.get(key(p))!;
    const fixed = afterRatings.get(p.after);
    const ratings = source.analysis?.ratings;
    return {
      role: p.role,
      before: p.before.facts,
      after: p.after.facts,
      delta: p.delta,
      toolCallDelta: p.toolCallDelta,
      regressed: p.regressed,
      improved: p.improved,
      analysis: source.analysis,
      ...(source !== p ? { sharedWith: source.role } : {}),
      ...(ratings && fixed ? { behavior: transitions(ratings, fixed) } : {}),
    };
  });
}
