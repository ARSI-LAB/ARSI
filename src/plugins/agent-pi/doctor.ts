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
import { isHttpUrl } from '../shared/doctor/checks.js';
import { probeModelAccess, type ModelAccessResult } from './model-access.js';
import { resolveModelConfig } from './session.js';
import type { AgentPiConfig } from './schema.js';

export function checkPiAgent(
  context: DoctorContext<AgentPiConfig>,
): DoctorRule[] {
  context.signal.throwIfAborted();
  let model: ReturnType<typeof resolveModelConfig>;
  let access: ModelAccessResult | undefined;
  function isModelConfigurationValid(signal: AbortSignal): boolean {
    signal.throwIfAborted();
    model = resolveModelConfig(context.binding.config);
    return isHttpUrl(model.base_url);
  }
  async function isModelAccessible(
    signal: AbortSignal,
  ): Promise<boolean | 'unchecked'> {
    access = await probeModelAccess(
      {
        side: 'Proposal',
        model: model.model,
        baseUrl: model.base_url,
        apiKey: model.api_key,
      },
      signal,
    );
    return access.status === 'unchecked'
      ? 'unchecked'
      : access.status === 'passed';
  }
  return [
    {
      id: 'model-config',
      check: isModelConfigurationValid,
      reason:
        'Correct model, base_url or api_key and their environment variables; base_url must resolve to a credential-free HTTP(S) endpoint.',
    },
    {
      id: 'model-access',
      check: isModelAccessible,
      get reason() {
        return (
          access?.reason ??
          'Check the configured model service and access credentials.'
        );
      },
      get details() {
        return access
          ? { ...access.details, observation: access.reason }
          : undefined;
      },
    },
  ];
}
