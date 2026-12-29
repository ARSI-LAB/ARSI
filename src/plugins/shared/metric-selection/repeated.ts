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

import type {
  RuntimeContext,
  MetricSelectorOutput,
} from '../../../contracts/index.js';
import {
  metricSelectorContract,
  type RepeatedInput,
} from '../../../contracts/plugin-types/selector-metrics.js';
import { json } from '../../../shared/json.js';
import { validate } from '../../../shared/schema.js';
import type { MetricComparison, MetricAcceptance } from './index.js';
import { metricChecks } from './measurements.js';
import type { ResolvedMetricSelectorConfig } from './schema.js';
import { loadGroups, analyzeGroups } from './analysis.js';

/** Compare complete groups in supplied pair order. A lone incumbent group is descriptive only. */
export async function selectRepeated(
  input: RepeatedInput,
  ctx: RuntimeContext,
  config: ResolvedMetricSelectorConfig,
  decide: (comparison: MetricComparison) => MetricAcceptance,
): Promise<MetricSelectorOutput> {
  const base = input.incumbentMeasurementRefs,
    trial = input.candidateMeasurementRefs ?? [];

  if (input.itemMetric && config.itemId)
    throw new Error('itemMetric requires a run-level objective');
  const group = await loadGroups(ctx, base, trial, config.itemId);
  const { runs, points, split } = group;
  const anchor = points[0]!;
  const checks = async (prerequisite: boolean) => {
    const rules = config.constraints.filter(
      (c) => Boolean(c.prerequisite) === prerequisite,
    );
    // Validate every definition against the same anchor, then align constraint violations by pair.
    return Promise.all(points.map((p) => metricChecks(ctx, anchor, p, rules)));
  };
  const prerequisites = await checks(true);
  if (prerequisites.slice(0, split).some((row) => row.some((c) => !c.passed)))
    throw new Error('Incumbent does not satisfy metric prerequisites');
  const eligible = prerequisites.every((row) => row.every((c) => c.passed));
  const ordinary = eligible ? await checks(false) : [];
  const constraints = ordinary.slice(split, 2 * split).flatMap((row, i) =>
    row.map((c, j) => ({
      ...c,
      incumbentValue: ordinary[i]![j]!.candidateValue,
    })),
  );
  const feasible =
    eligible &&
    trial.length > 0 &&
    ordinary.slice(split).every((row) => row.every((c) => c.passed));
  const sign = config.direction === 'maximize' ? 1 : -1;

  const {
    statistics: stats,
    items,
    definitionRef,
  } = await analyzeGroups(
    ctx,
    eligible
      ? group
      : { runs: runs.slice(0, split), points: points.slice(0, split), split },
    config.metric,
    sign,
    config.statistic,
    eligible ? input.itemMetric : undefined,
  );
  const incumbentValue = stats.incumbent.mean,
    candidateValue = stats.candidate?.mean ?? null;
  const minRelativeImprovement = config.minRelativeImprovement;
  const balanced = split === trial.length;
  if (balanced && minRelativeImprovement > 0 && incumbentValue <= 0)
    throw new Error('Relative improvement requires a positive incumbent value');
  const improved =
    candidateValue !== null &&
    sign * candidateValue >
      sign * incumbentValue + incumbentValue * minRelativeImprovement;
  const choice = !trial.length
    ? { accepted: false, reason: 'Incumbent statistics only' }
    : !balanced
      ? {
          accepted: false,
          reason: 'Unpaired measurements, retain the incumbent',
        }
      : decide({
          eligible,
          feasible,
          improved,
          incumbentValue,
          candidateValue,
          constraints,
          minRelativeImprovement,
        });
  const tie =
    balanced &&
    feasible &&
    config.tieBreak === 'prefer-candidate' &&
    minRelativeImprovement === 0 &&
    candidateValue === incumbentValue &&
    !choice.accepted;
  const accepted = choice.accepted || tie;
  const selectedMeasurementRefs = accepted ? trial : base;
  const result = {
    accepted,
    candidateFeasible: feasible,
    selectedCandidateRef: runs[accepted ? split : 0]!.candidateRef,
    measurementRef: selectedMeasurementRefs[0]!,
    selectedMeasurementRefs,
    metric: config.metric,
    incumbentValue,
    candidateValue,
    selectedValue: accepted ? candidateValue! : incumbentValue,
    reason: tie ? 'Equal means satisfy the delivery threshold' : choice.reason,
    statistics: stats,
    ...(input.itemMetric && eligible ? { items } : {}),
  };
  const decision = {
    kind: 'repeated-metric-decision',
    input,
    config,
    definitionRef,
    prerequisites,
    ordinary,
    result,
  };
  json(decision);
  const output = {
    ...result,
    decisionRef: await ctx.artifacts.putJson(decision),
  };
  validate(metricSelectorContract.output_schema, output, 'Repeated selection');
  return output;
}
