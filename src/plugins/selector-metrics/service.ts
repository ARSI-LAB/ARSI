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
import { createMetricSelection } from '../shared/metric-selection/index.js';
import type { MetricSelectorConfig } from './schema.js';
import { configurationDoctorRules } from '../shared/doctor/checks.js';

export const createMetricSelector: OperationDefinition<
  MetricSelectorInput,
  MetricSelectorOutput,
  MetricSelectorConfig
>['create'] = async (config, services) => {
  services.event?.on('rsi/doctor', configurationDoctorRules);
  return createMetricSelection(config, services, (comparison) => {
    const {
      eligible,
      feasible,
      improved,
      incumbentValue,
      candidateValue,
      minRelativeImprovement,
    } = comparison;
    const accepted = feasible && improved;
    const reason = !eligible
      ? 'Candidate does not satisfy metric prerequisites'
      : !feasible
        ? 'Candidate does not satisfy metric constraints'
        : accepted
          ? 'Candidate metric strictly improves'
          : candidateValue === incumbentValue
            ? 'Metrics are equal; retain the incumbent'
            : minRelativeImprovement > 0
              ? 'Candidate does not exceed the relative improvement threshold; retain the incumbent'
              : 'Candidate does not strictly improve; retain the incumbent';
    return { accepted, reason };
  });
};
