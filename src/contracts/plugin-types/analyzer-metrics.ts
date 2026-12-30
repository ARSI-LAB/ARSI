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

import { defineContract } from '../contract.js';
import { recordSchema } from '../models/measurement.js';
import {
  analysisFields,
  refs,
  type ItemStatistics,
  type RepeatedStatistics,
} from '../models/metric-statistics.js';

/** Analyze complete runs from one experiment, optionally pairing two groups in input order. */
export type MetricAnalyzerInput = {
  measurementRefs: string[];
  candidateMeasurementRefs?: string[];
  metric: string;
  itemMetric?: string;
  direction?: 'maximize' | 'minimize';
  statistic?: 'mean' | 'p50' | 'p95' | 'p99';
};
export type MetricAnalyzerOutput = {
  statistics: RepeatedStatistics;
  /** Empty when no scalar item metric was requested. */
  items: ItemStatistics[];
};
const name = { type: 'string', minLength: 1 };
export const metricAnalyzerContract = defineContract({
  id: 'contract.analyzer-metrics',
  input_schema: recordSchema(
    {
      measurementRefs: refs,
      candidateMeasurementRefs: refs,
      metric: name,
      itemMetric: name,
      direction: { enum: ['maximize', 'minimize'] },
      statistic: { enum: ['mean', 'p50', 'p95', 'p99'] },
    },
    ['measurementRefs', 'metric'],
  ),
  output_schema: recordSchema(analysisFields),
});
