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

import type { PolicyContext } from 'arsi/policy';

export const candidateInputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { candidateRef: { type: 'string', minLength: 1 } },
};

export function initialCandidate(ctx: PolicyContext): string {
  const ref = ctx.input.candidateRef ?? ctx.application.initialCandidate;
  if (typeof ref !== 'string' || !ref)
    throw new Error('Expected an initial candidate reference');
  return ref;
}
