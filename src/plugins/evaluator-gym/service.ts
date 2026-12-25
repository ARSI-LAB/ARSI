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
  GymInput,
  GymOutput,
  Operation,
  RuntimeContext,
} from '../../contracts/index.js';
import { createGym as createGymEvaluate } from './evaluate/service.js';
import { createGymPromotion } from './promotion/service.js';
import type { GymPluginConfig } from './schema.js';
import { gymDoctor } from './evaluate/doctor.js';
import { gymPromotionDoctor } from './promotion/doctor.js';

export async function createGymOperation(
  config: GymPluginConfig,
  context: RuntimeContext,
): Promise<Operation<GymInput, GymOutput>> {
  if (config.mode === 'evaluate') {
    context.event?.on('rsi/doctor', (request) =>
      gymDoctor({ ...request, binding: { ...request.binding, config } }),
    );
    const { mode: _mode, ...evaluateConfig } = config;
    const operation = await createGymEvaluate(evaluateConfig, context);
    return {
      async execute(input, executionContext): Promise<GymOutput> {
        if (input.action !== 'evaluate') {
          throw new Error(
            `gym binding is evaluate-only; rejected action ${input.action}`,
          );
        }
        const output = await operation.execute(input, executionContext);
        return { action: 'evaluate', measurementRef: output.measurementRef };
      },
      async dispose(): Promise<void> {
        await operation.dispose();
      },
    };
  }

  context.event?.on('rsi/doctor', (request) =>
    gymPromotionDoctor({ ...request, binding: { ...request.binding, config } }),
  );
  const { mode: _mode, ...promotionConfig } = config;
  const operation = await createGymPromotion(promotionConfig, context);
  return {
    async execute(input, executionContext): Promise<GymOutput> {
      if (input.action !== 'promote') {
        throw new Error(
          `gym binding is promote-only; rejected action ${input.action}`,
        );
      }
      const output = await operation.execute(input, executionContext);
      return { action: 'promote', ...output };
    },
    async dispose(): Promise<void> {
      await operation.dispose();
    },
  };
}
