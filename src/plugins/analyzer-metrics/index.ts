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
import { configSchema } from './schema.js';
import { createMetricAnalyzer } from './service.js';
export const metricAnalyzerDefinition: OperationDefinition<
  MetricAnalyzerInput,
  MetricAnalyzerOutput
> = {
  id: 'analyzer.metric',
  description:
    'Profile repeated measurements and paired item changes without selecting a candidate.',
  contract: metricAnalyzerContract,
  configSchema,
  create: createMetricAnalyzer,
};
