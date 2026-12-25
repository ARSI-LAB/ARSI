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
  MetricSelectorInput,
  MetricSelectorOutput,
  OperationDefinition,
} from '../../contracts/index.js';
import {
  createMetricSelection,
  type MetricCheck,
} from '../shared/metric-selection/index.js';
import type { MetricSelectorConfig } from './schema.js';
import { configurationDoctorRules } from '../shared/doctor/checks.js';

function violation(check: MetricCheck, value: number): number {
  return Math.max(
    0,
    check.min === null ? 0 : check.min - value,
    check.max === null
      ? 0
      : check.exclusiveMax && value === check.max
        ? Number.EPSILON * Math.max(1, Math.abs(check.max))
        : value - check.max,
  );
}

export const createInferenceSelector: OperationDefinition<
  MetricSelectorInput,
  MetricSelectorOutput,
  MetricSelectorConfig
>['create'] = async (config, services) => {
  services.event?.on('rsi/doctor', configurationDoctorRules);
  return createMetricSelection(
    config,
    services,
    (comparison) => {
      if (!comparison.eligible)
        return {
          accepted: false,
          reason: 'Candidate does not satisfy metric prerequisites',
        };
      const violations = comparison.constraints.map((check) => ({
        before: violation(check, check.incumbentValue),
        after: violation(check, check.candidateValue),
      }));
      const incumbentFeasible = violations.every(({ before }) => before === 0);
      if (comparison.feasible && !incumbentFeasible)
        return {
          accepted: true,
          reason:
            'Candidate satisfies all metric constraints; incumbent does not',
        };
      if (!comparison.feasible) {
        if (incumbentFeasible)
          return {
            accepted: false,
            reason:
              'Retain the feasible incumbent over an infeasible candidate',
          };
        // Compare each constraint in its own units; never trade one violation for another.
        if (violations.some(({ before, after }) => after > before))
          return {
            accepted: false,
            reason: 'Candidate worsens a metric constraint violation',
          };
        if (violations.some(({ before, after }) => after < before))
          return {
            accepted: true,
            reason:
              'Candidate reduces constraint violations without worsening any',
          };
      }
      return {
        accepted: comparison.improved,
        reason: comparison.improved
          ? 'Candidate metric improves beyond the configured threshold with unchanged feasibility'
          : 'Candidate does not improve the objective beyond the configured threshold; retain the incumbent',
      };
    },
    true,
  );
};
