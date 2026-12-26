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

import type { ArtifactStore } from '../../../contracts/index.js';
import { metricDefinitionSchema } from '../../../contracts/models/measurement.js';
import { validate } from '../../../shared/schema.js';
export async function definition(
  artifacts: ArtifactStore,
  id: string,
  unit: string,
  valueKind: 'scalar' | 'distribution',
  mapping: string,
  aggregation: string,
): Promise<string> {
  const value = {
    id,
    description: `Native ${mapping}`,
    unit,
    valueKind,
    version: 1,
    aggregation,
    mapping,
  };
  validate(metricDefinitionSchema, value, 'metric definition');
  return artifacts.putJson(value);
}
