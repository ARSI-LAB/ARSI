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

import { metricDecisionSchema } from '../metric-decision/index.js';
import type {
  RuntimeContext,
  MetricSelectorInput,
  MetricSelectorOutput,
  Operation,
} from '../../../contracts/index.js';
import { validateMeasurement } from '../../../contracts/models/measurement.js';
import { json, object, string } from '../../../shared/json.js';
import { parseConfig, validate } from '../../../shared/schema.js';
import {
  configSchema,
  type MetricSelectorConfig,
  type ResolvedMetricSelectorConfig,
} from './schema.js';
import { metricSelectorContract } from '../../../contracts/plugin-types/index.js';
import {
  assertComparable,
  scope,
  comparableValues,
  metricChecks,
  type MetricCheck,
} from './measurements.js';
import { selectRepeated } from './repeated.js';
export type { MetricCheck } from './measurements.js';

export interface MetricComparison {
  eligible: boolean;
  feasible: boolean;
  improved: boolean;
  incumbentValue: number;
  candidateValue: number | null;
  constraints: readonly MetricCheck[];
  minRelativeImprovement: number;
}
export interface MetricAcceptance {
  accepted: boolean;
  reason: string;
}

/** Both selectors share measurement validation and the persisted decision protocol. */
export async function createMetricSelection(
  rawConfig: MetricSelectorConfig,
  services: RuntimeContext,
  decide: (comparison: MetricComparison) => MetricAcceptance,
  rejectFailedCandidates = false,
): Promise<Operation<MetricSelectorInput, MetricSelectorOutput>> {
  const config = parseConfig<ResolvedMetricSelectorConfig>(
    configSchema,
    rawConfig,
    'metric selector config',
  );
  const prerequisites = config.constraints.filter(
    (constraint) => constraint.prerequisite,
  );
  const ordinaryConstraints = config.constraints.filter(
    (constraint) => !constraint.prerequisite,
  );
  for (const c of config.constraints) {
    if (c.exclusiveMax && c.max === undefined)
      throw new Error(`Constraint ${c.metric} exclusiveMax requires max`);
    if (c.min !== undefined && c.max !== undefined && c.min > c.max)
      throw new Error(`Constraint ${c.metric} min exceeds max`);
  }
  return {
    async execute(input, context: RuntimeContext) {
      validate(
        metricSelectorContract.input_schema,
        input,
        'metric selector input',
      );
      json(input);
      if ('incumbentMeasurementRefs' in input)
        return selectRepeated(input, context, config, decide);
      const refs = [
        string(input.incumbentMeasurementRef),
        string(input.candidateMeasurementRef),
      ];
      const [before, after] = await Promise.all(
        refs.map((ref) => context.readMeasurement(ref)),
      );
      validateMeasurement(before);
      validateMeasurement(after);
      if (
        before.ref !== refs[0] ||
        after.ref !== refs[1] ||
        before.experimentId !== context.experimentId ||
        after.experimentId !== context.experimentId
      )
        throw new Error(
          'Measurement identity or experiment ownership mismatch',
        );
      if (
        rejectFailedCandidates &&
        after.status === 'failed' &&
        after.finishedAt !== null &&
        refs[0] !== refs[1]
      ) {
        assertComparable(before, before, 'Incumbent measurements');
        const incumbent = await scope(services, before, config.itemId);
        const value = await comparableValues(
          services,
          incumbent,
          incumbent,
          config.metric,
          config.statistic,
        );
        const reason =
          'Candidate evaluation failed; retain the measured incumbent';
        const decision = {
          kind: 'metric-decision',
          measurementRefs: refs,
          itemId: config.itemId ?? null,
          metric: config.metric,
          statistic: config.statistic ?? null,
          direction: config.direction,
          definitionRef: value.definitionRef,
          incumbentValue: value.before,
          candidateValue: null,
          minRelativeImprovement: config.minRelativeImprovement,
          constraints: [],
          accepted: false,
          tieBreak: config.tieBreak,
          reason,
        };
        validate(metricDecisionSchema, decision, 'Metric decision');
        const decisionRef = await services.artifacts.putJson(decision);
        return {
          accepted: false,
          candidateFeasible: false,
          selectedCandidateRef: string(before.candidateRef),
          measurementRef: refs[0]!,
          decisionRef,
          reason,
          metric: config.metric,
          incumbentValue: value.before,
          selectedValue: value.before,
          candidateValue: null,
        };
      }
      const hasPrerequisites = prerequisites.length > 0;
      if (hasPrerequisites) {
        assertComparable(before, before, 'Incumbent measurements');
        if (
          before.finishedAt === null ||
          after.finishedAt === null ||
          after.status !== 'succeeded'
        )
          throw new Error(
            'Metric prerequisites require completed, succeeded assessments',
          );
      } else {
        assertComparable(before, after, 'Measurements');
      }
      const itemId = config.itemId;
      const [a, b] = await Promise.all([
        scope(services, before, itemId),
        scope(services, after, itemId),
      ]);
      if (itemId !== undefined) {
        if (hasPrerequisites) {
          assertComparable(a, a, 'Incumbent measurement points');
          if (b.status !== 'succeeded')
            throw new Error(
              'Metric prerequisites require a succeeded point assessment',
            );
        } else {
          assertComparable(a, b, 'Measurement points');
        }
        if (object(a.subject).kind !== object(b.subject).kind)
          throw new Error('Measurement point subject kinds differ');
      }
      const metric = config.metric,
        statistic = config.statistic;
      const prerequisiteChecks = await metricChecks(
        services,
        a,
        b,
        prerequisites,
      );
      if (
        prerequisiteChecks.some(
          (check) =>
            (check.min !== null && check.incumbentValue < check.min) ||
            (check.max !== null &&
              (check.exclusiveMax
                ? check.incumbentValue >= check.max
                : check.incumbentValue > check.max)),
        )
      )
        throw new Error('Incumbent does not satisfy metric prerequisites');
      const eligible = prerequisiteChecks.every((check) => check.passed);
      let objective: {
        before: number;
        after: number | null;
        definitionRef: string;
      };
      if (eligible) {
        if (hasPrerequisites) {
          assertComparable(before, after, 'Measurements');
          if (itemId !== undefined)
            assertComparable(a, b, 'Measurement points');
        }
        objective = await comparableValues(services, a, b, metric, statistic);
      } else {
        const incumbent = await comparableValues(
          services,
          a,
          a,
          metric,
          statistic,
        );
        objective = { ...incumbent, after: null };
      }
      if (config.minRelativeImprovement > 0 && objective.before <= 0)
        throw new Error(
          'Relative improvement requires a positive incumbent value',
        );
      const ordinaryChecks = eligible
        ? await metricChecks(services, a, b, ordinaryConstraints)
        : [];
      const feasible =
        eligible && ordinaryChecks.every((check) => check.passed);
      const requiredImprovement =
        objective.before * config.minRelativeImprovement;
      // Compare the cutoff directly to avoid subtraction noise at equal thresholds.
      const improved =
        objective.after !== null &&
        (config.direction === 'minimize'
          ? objective.after < objective.before - requiredImprovement
          : objective.after > objective.before + requiredImprovement);
      const selection = decide({
        eligible,
        feasible,
        improved,
        incumbentValue: objective.before,
        candidateValue: objective.after,
        constraints: [...prerequisiteChecks, ...ordinaryChecks],
        minRelativeImprovement: config.minRelativeImprovement,
      });
      const preferTie =
        !selection.accepted &&
        feasible &&
        config.tieBreak === 'prefer-candidate' &&
        config.minRelativeImprovement === 0 &&
        objective.after === objective.before;
      const accepted = selection.accepted || preferTie;
      const reason = preferTie
        ? 'Equal metrics satisfy the delivery threshold'
        : selection.reason;
      const selected = accepted ? after : before;
      const decision = {
        kind: 'metric-decision',
        measurementRefs: refs,
        itemId: itemId ?? null,
        metric,
        statistic: statistic ?? null,
        direction: config.direction,
        tieBreak: config.tieBreak,
        minRelativeImprovement: config.minRelativeImprovement,
        definitionRef: objective.definitionRef,
        incumbentValue: objective.before,
        candidateValue: objective.after,
        constraints: [...prerequisiteChecks, ...ordinaryChecks],
        accepted,
        reason,
      };
      validate(metricDecisionSchema, decision, 'Metric decision');
      const decisionRef = await services.artifacts.putJson(decision);
      return {
        accepted,
        candidateFeasible: feasible,
        selectedCandidateRef: string(selected.candidateRef),
        measurementRef: accepted ? refs[1]! : refs[0]!,
        decisionRef,
        reason,
        metric,
        incumbentValue: objective.before,
        candidateValue: objective.after,
        selectedValue:
          accepted && objective.after !== null
            ? objective.after
            : objective.before,
      };
    },
    async dispose() {},
  };
}
