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
  OperationDefinition,
  OperatorSummarizerInput,
  OperatorSummarizerOutput,
} from '../../contracts/index.js';
import { operatorSummarizerContract } from '../../contracts/plugin-types/summarizer-operator.js';
import { configSchema, type OperatorSummarizerConfig } from './schema.js';
import { createOperatorSummarizer } from './service.js';
export { createOperatorSummarizer };
export const operatorSummarizerDefinition: OperationDefinition<
  OperatorSummarizerInput,
  OperatorSummarizerOutput,
  OperatorSummarizerConfig
> = {
  id: 'summarizer.operator',
  description:
    'Summarize kernel attempts and evidence for subsequent operator search rounds using an Agent.',
  contract: operatorSummarizerContract,
  configSchema,
  create: createOperatorSummarizer,
};
