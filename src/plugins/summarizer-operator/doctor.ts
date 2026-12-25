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

import type { DoctorContext, DoctorRule } from '../../contracts/index.js';
import type { OperatorSummarizerConfig } from './schema.js';
import { readSummaryPrompt } from './service.js';

export function operatorSummarizerDoctorRules(
  context: DoctorContext<OperatorSummarizerConfig>,
): DoctorRule[] {
  async function isPromptReady(signal: AbortSignal): Promise<boolean> {
    await readSummaryPrompt(context.binding.config.promptFile, signal);
    return true;
  }

  return [
    {
      id: 'prompt-content',
      check: isPromptReady,
      reason:
        'Restore a readable, nonempty operator summary prompt or correct promptFile.',
    },
  ];
}
