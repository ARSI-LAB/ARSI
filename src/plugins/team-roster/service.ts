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
  JsonObject,
  Operation,
  TeamOutput,
} from '../../contracts/index.js';
import { digest } from '../../shared/json.js';
import type { TeamConfig } from './schema.js';

export async function createTeam(
  config: TeamConfig,
): Promise<Operation<JsonObject, TeamOutput>> {
  const revision = digest(config.members);
  return {
    async execute() {
      return { revision, members: structuredClone(config.members) };
    },
    async dispose() {},
  };
}
