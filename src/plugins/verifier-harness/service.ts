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
  OperationRejectedError,
  type OperationDefinition,
  type VerifierInput,
  type VerifierOutput,
  type TrainingAnalysis,
  type RuntimeContext,
} from '../../contracts/index.js';
import { analyze, parallel } from './agent.js';
import { maxTrainingAnalysisBytes } from '../../contracts/plugin-types/proposer.js';
import { collect, compare, checkSteps, statistics } from './comparison.js';
import {
  checkRatings,
  loadRubric,
  rubricPrompt,
  summarizeBehavior,
} from './rubric.js';
import {
  diagnosisSchema,
  partitionSchema,
  type Diagnosis,
  type Partition,
  type VerifierConfig,
} from './schema.js';

type Data = Awaited<ReturnType<typeof collect>>;
type Deltas = Awaited<ReturnType<typeof compare>>;
type Behavior = ReturnType<typeof summarizeBehavior>;

function fitFinding(value: string, bytes: number): string {
  const size = (s: string) => Buffer.byteLength(JSON.stringify(s));
  if (size(value) <= bytes) return value;
  let text = '';
  for (const char of value) {
    if (size(text + char + '…') > bytes) break;
    text += char;
  }
  return text ? text + '…' : '';
}

function dimensions(diagnosis: Diagnosis, index: number): string[] {
  return Object.entries(diagnosis.ratings ?? {})
    .filter(([, r]) => r.issue === index + 1)
    .map(([id]) => id);
}

async function aggregate(
  ctx: RuntimeContext,
  config: VerifierConfig,
  data: Data,
  diagnoses: Diagnosis[],
) {
  const issues = diagnoses.flatMap((d, run) =>
    d.issues.map((issue, index) => ({ run, index, issue })),
  );
  if (!issues.length) return [];
  const { clusters } =
    issues.length === 1
      ? {
          clusters: [
            {
              problem: issues[0].issue.problem,
              direction: issues[0].issue.direction,
              members: [0],
            },
          ],
        }
      : await analyze<Partition>(
          ctx,
          config.agentRef,
          'clusters',
          'Group equivalent observed harness failures by actionable mechanism across tasks. Keep distinct failures separate. Use every zero-based issue index exactly once. Suggest a concrete, testable skill, tool, workflow or instruction change per group. Do not estimate frequencies.',
          {
            issues: issues.map(({ issue, run, index: local }, index) => ({
              index,
              ...(diagnoses[run].ratings
                ? { dimensions: dimensions(diagnoses[run], local) }
                : {}),
              problem: issue.problem,
              observation: issue.observation,
              direction: issue.direction,
            })),
          },
          partitionSchema,
          (value) => {
            const indices = value.clusters.flatMap((c) => c.members);
            if (
              indices.length !== issues.length ||
              new Set(indices).size !== issues.length ||
              indices.some((i) => i >= issues.length)
            )
              throw new OperationRejectedError(
                'Each supplied issue must occur exactly once',
              );
          },
        );
  const regressed = new Set(
    data.pairs.filter((p) => p.regressed).map((p) => p.after),
  );
  const normalized = data.subjects.every(
    (r) => r.facts.score === null || (r.facts.score >= 0 && r.facts.score <= 1),
  );
  const ranking = config.aggregation.ranking;
  return clusters
    .map((c) => {
      const runs = [...new Set(c.members.map((i) => issues[i].run))];
      const affected = runs.map((i) => data.subjects[i]);
      const tasks = [...new Set(affected.map((r) => r.facts.taskId))];
      const losses = affected.flatMap((r) =>
        r.facts.score === null ? [] : [1 - r.facts.score],
      );
      const impact =
        normalized && losses.length === affected.length
          ? losses.reduce((x, y) => x + y, 0) / data.subjects.length
          : null;
      const regressions = affected.filter((r) => regressed.has(r)).length;
      return {
        problem: c.problem,
        direction: c.direction,
        dimensions: [
          ...new Set(
            c.members.flatMap((i) =>
              dimensions(diagnoses[issues[i].run], issues[i].index),
            ),
          ),
        ],
        members: c.members.map((i) => ({
          rollout: issues[i].run,
          issue: issues[i].index,
        })),
        runs,
        tasks,
        affectedTasks: tasks.length,
        frequency: runs.length / data.subjects.length,
        impact,
        regressions,
        recurring: tasks.filter(
          (t) => affected.filter((r) => r.facts.taskId === t).length > 1,
        ),
      };
    })
    .sort(
      (a, b) =>
        (ranking === 'impact'
          ? (b.impact ?? -1) - (a.impact ?? -1)
          : ranking === 'regression'
            ? b.regressions - a.regressions
            : 0) ||
        b.frequency - a.frequency ||
        b.affectedTasks - a.affectedTasks,
    );
}

function summarize(
  ctx: RuntimeContext,
  data: Data,
  clusters: Awaited<ReturnType<typeof aggregate>>,
  deltas: Deltas,
  diagnoses: Diagnosis[],
  behavior: Behavior,
): TrainingAnalysis {
  const summary: TrainingAnalysis = {
    sourceCallId: ctx.callId,
    evidenceRefs: data.refs,
  };
  function append(
    field: Exclude<keyof TrainingAnalysis, 'sourceCallId' | 'evidenceRefs'>,
    text: string,
  ): void {
    const list = [...(summary[field] ?? []), text];
    if (
      Buffer.byteLength(JSON.stringify({ ...summary, [field]: list })) <=
      maxTrainingAnalysisBytes
    )
      summary[field] = list;
  }
  const scores = statistics(data.subjects.map((r) => r.facts.score));
  append(
    'previousAttempts',
    data.taskIds.length +
      ' tasks, ' +
      data.subjects.length +
      ' rollouts, ' +
      scores.n +
      ' scored, mean ' +
      (scores.mean?.toFixed(4) ?? 'unknown') +
      '. ' +
      (data.taskIds.length === data.subjects.length
        ? 'Single run per task. Stability unknown.'
        : 'Repeated runs. Check task-level variation.'),
  );
  if (!summary.previousAttempts)
    throw new Error('Too many verifier references for trainingAnalysis');
  if (behavior.length) {
    append(
      'previousAttempts',
      'Behavior by dimension (fail/partial/assessed, unknown, selected pair regressions/improvements): ' +
        behavior
          .map(
            (b) =>
              b.dimension +
              ' ' +
              [b.counts.fail, b.counts.partial, b.assessed].join('/') +
              ', ' +
              b.counts.unknown +
              ', ' +
              b.regressions +
              '/' +
              b.improvements,
          )
          .join(' | '),
    );
  }
  for (const role of data.changes.keys()) {
    const pairs = deltas.filter((d) => d.role === role);
    const byRun = new Map<string, number[]>();
    for (const p of pairs)
      if (p.delta !== null) {
        const key = p.after.measurementRef;
        const values = byRun.get(key) ?? [];
        values.push(p.delta);
        byRun.set(key, values);
      }
    const means = [...byRun.values()]
      .filter((v) => v.length === data.taskIds.length)
      .map((v) => statistics(v).mean);
    const s = statistics(means);
    append(
      'previousAttempts',
      role +
        ' → subject, ' +
        s.n +
        ' fully scored run pairs, ' +
        pairs.filter((d) => d.regressed).length +
        ' task regressions. ' +
        (s.n ? 'Mean score change ' + s.mean?.toFixed(4) + '. ' : '') +
        (s.repeated
          ? 'Range ' +
            s.min?.toFixed(4) +
            ' to ' +
            s.max?.toFixed(4) +
            ', ' +
            means.filter((v) => v !== null && v > 0).length +
            ' positive runs.'
          : 'Insufficient repeats.'),
    );
  }
  const changes = deltas
    .filter((d) => d.regressed || d.improved)
    .sort((a, b) => Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0));
  function change(d: Deltas[number]) {
    return (
      d.role +
      ' → subject, ' +
      d.after.taskId +
      ' ' +
      d.before.score +
      ' → ' +
      d.after.score +
      ', passed ' +
      d.before.passed +
      ' → ' +
      d.after.passed +
      (d.analysis
        ? ' | ' +
          d.analysis.observation +
          ' | ' +
          d.analysis.action +
          ' ' +
          d.analysis.direction
        : ' | cause unverified')
    );
  }
  const worst = changes.find((d) => d.regressed);
  if (worst) append('severeRegressions', change(worst));
  const gain = changes.find((d) => d.improved && !d.regressed);
  if (gain) append('previousAttempts', change(gain));
  // Reserve room for every leading action before including longer examples.
  const available =
    maxTrainingAnalysisBytes - Buffer.byteLength(JSON.stringify(summary));
  const share = Math.floor((available - 64) / Math.max(1, clusters.length)) - 6;
  const actionLimit = Math.floor(share * 0.48);
  for (const [i, c] of clusters.entries()) {
    const label =
      '#' +
      (i + 1) +
      ' ' +
      (c.dimensions.length
        ? '[' + c.dimensions.slice(0, 2).join(',') + '] '
        : '');
    const action = fitFinding(label + c.direction, actionLimit);
    if (action) append('recommendedDirections', action);
  }
  for (const [i, c] of clusters.entries()) {
    const sample = c.members[0];
    const issue = diagnoses[sample.rollout].issues[sample.issue];
    const task = data.subjects[sample.rollout].facts;
    const checks = issue.checkIds.map((id) =>
      id.replace(/^.*?::test_atomic_check\[(.*)\]$/, '$1'),
    );
    const finding = fitFinding(
      '#' +
        (i + 1) +
        ' ' +
        c.runs.length +
        '/' +
        data.subjects.length +
        ' rollouts, ' +
        c.affectedTasks +
        '/' +
        data.taskIds.length +
        ' tasks, ' +
        c.regressions +
        ' regressed. Example ' +
        task.taskId +
        ' (score ' +
        (task.score ?? 'unknown') +
        ')' +
        (issue.steps.length ? ' steps ' + issue.steps.join(',') : '') +
        (checks.length ? ' checks ' + checks.slice(0, 2).join(',') : '') +
        ' | ' +
        c.problem +
        ' | ' +
        issue.observation +
        ' | Hypothesis (' +
        issue.confidence +
        ') ' +
        issue.hypothesis,
      share - actionLimit,
    );
    if (finding) append('failureClusters', finding);
  }
  for (const c of clusters) {
    if (c.recurring.length)
      append(
        'recurringFailures',
        c.problem + ' repeated on ' + c.recurring.slice(0, 4).join(', '),
      );
  }
  for (const d of changes)
    if (d !== worst && d !== gain)
      append(d.regressed ? 'severeRegressions' : 'previousAttempts', change(d));
  for (const advice of new Set(diagnoses.flatMap((d) => d.preserve)))
    append('recommendedDirections', 'Preserve ' + advice);
  return summary;
}

export const createVerifier: OperationDefinition<
  VerifierInput,
  VerifierOutput,
  VerifierConfig
>['create'] = async (config) => {
  const rubric = await loadRubric(config.rubric);
  const schema = diagnosisSchema(rubric);
  return {
    async execute(input, ctx) {
      const data = await collect(ctx, input, config);
      const diagnoses = await parallel(
        data.subjects,
        config.rollout.concurrency,
        ctx,
        async (r, scope) => {
          const diagnosis = await analyze<Diagnosis>(
            scope,
            config.agentRef,
            'rollout',
            'Evaluate completion against taskPrompt, the selected rollout and its supplied scoring feedback together. Respect native scores and checks. Identify failed requirements and partial credit, likely causes, and successful behavior to preserve. Cite displayed step numbers and short check IDs like C1, never labels. Report missing evidence and uncertainty. Do not infer absent actions from truncation. Suggest testable harness changes to skills, tools, workflow or instructions. Distinguish infrastructure symptoms. Return no issues for a clean success.' +
              rubricPrompt(rubric),
            {
              goal: input.goal,
              ...r.evidence,
              ...(config.rubric.enabled ? { rubric } : {}),
            },
            schema,
            (d) => {
              for (const issue of d.issues) {
                checkSteps(issue.steps, r);
                if (
                  issue.checkIds.some(
                    (id) =>
                      !/^C[1-9]\d*$/.test(id) ||
                      Number(id.slice(1)) > r.checks.length,
                  )
                )
                  throw new OperationRejectedError(
                    'Use only displayed C-number scoring IDs',
                  );
              }
              checkRatings(d.ratings, r.steps, d.issues);
            },
            r.query,
          );
          return {
            ...diagnosis,
            issues: diagnosis.issues.map((issue) => ({
              ...issue,
              checkIds: issue.checkIds.map(
                (id) => r.checks[Number(id.slice(1)) - 1],
              ),
            })),
          };
        },
      );
      const differences = await compare(
        ctx,
        input,
        config,
        data,
        rubric,
        diagnoses,
      );
      const behavior = summarizeBehavior(
        rubric,
        diagnoses,
        differences.filter((d) => !d.sharedWith),
      );
      const clusters = await aggregate(ctx, config, data, diagnoses);
      const top = clusters.slice(0, config.aggregation.topK);
      const trainingAnalysis = summarize(
        ctx,
        data,
        top,
        differences,
        diagnoses,
        behavior,
      );
      ctx.signal.throwIfAborted();
      const reportRef = await ctx.artifacts.putJson({
        schemaVersion: 'rsi.harness-verification/v1',
        input,
        agentRef: config.agentRef,
        aggregation: config.aggregation,
        coverage: data.coverage,
        ...(config.rubric.enabled ? { rubric, behavior } : {}),
        rollouts: data.subjects.map((r, i) => ({
          ...r.facts,
          displayedSteps: r.steps,
          traceCoverage: r.traceCoverage,
          grading: r.grading,
          diagnosis: diagnoses[i],
        })),
        scores: statistics(data.subjects.map((r) => r.facts.score)),
        stability: data.taskIds.map((taskId) => ({
          taskId,
          ...statistics(
            data.subjects
              .filter((r) => r.facts.taskId === taskId)
              .map((r) => r.facts.score),
          ),
        })),
        changedPaths: Object.fromEntries(data.changes),
        comparisons: data.comparisonsByTask,
        differences,
        clusters,
        top,
        trainingAnalysis,
      });
      return { reportRef, trainingAnalysis };
    },
    async dispose() {},
  };
};
