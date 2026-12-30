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
  metricAnalyzerContract,
  type MetricAnalyzerInput,
  type MetricAnalyzerOutput,
  type OperationDefinition,
} from '../../contracts/index.js';
import { validate } from '../../shared/schema.js';
import { configurationDoctorRules } from '../shared/doctor/checks.js';
import {
  loadGroups,
  analyzeGroups,
} from '../shared/metric-selection/analysis.js';
import { configSchema } from './schema.js';
export const createMetricAnalyzer: OperationDefinition<
  MetricAnalyzerInput,
  MetricAnalyzerOutput
>['create'] = async (config, services) => {
  validate(configSchema, config, 'metric analyzer config');
  services.event?.on('rsi/doctor', configurationDoctorRules);
  return {
    async execute(input, ctx) {
      validate(
        metricAnalyzerContract.input_schema,
        input,
        'metric analyzer input',
      );
      const group = await loadGroups(
        ctx,
        input.measurementRefs,
        input.candidateMeasurementRefs ?? [],
      );
      const { statistics, items } = await analyzeGroups(
        ctx,
        group,
        input.metric,
        input.direction === 'minimize' ? -1 : 1,
        input.statistic,
        input.itemMetric,
      );
      return { statistics, items };
    },
    async dispose() {},
  };
};
