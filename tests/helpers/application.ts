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
  ApplicationInput,
  ApplicationOutput,
  Operation,
  RuntimeContext,
} from '../../src/contracts/index.js';

export async function initializeEmptyApplication(
  _input: Extract<ApplicationInput, { action: 'initialize' }>,
  context: RuntimeContext,
): Promise<Extract<ApplicationOutput, { action: 'initialize' }>> {
  const artifact = await context.artifacts.putJson({
    kind: 'file-tree',
    files: [],
  });
  return {
    action: 'initialize',
    target: {},
    capabilities: [],
    initialCandidateRef: await context.recordCandidate(artifact, null),
  };
}

export async function createEmptyApplication(): Promise<
  Operation<ApplicationInput, ApplicationOutput>
> {
  return {
    async execute(input, context) {
      if (input.action !== 'initialize')
        throw Error('Unexpected Application action');
      return initializeEmptyApplication(input, context);
    },
    async dispose() {},
  };
}
