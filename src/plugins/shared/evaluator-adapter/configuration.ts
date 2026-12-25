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

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  parseUserConfig as parseSdkConfig,
  type UserConfig as SdkEvaluatorConfig,
  type ServiceInput,
} from 'arsi-evaluator';
import type { JsonObject, JsonValue } from '../../../contracts/index.js';

export type { SdkEvaluatorConfig };

export function evaluatorNetworkConfigPath(): string {
  const path = process.env.EVALUATOR_NETWORK_CONFIG;
  return path
    ? resolve(path)
    : join(homedir(), '.arsi-evaluator', 'network.yaml');
}

/** SDK options in a JSON Recipe. A plugin may supply service fields at execution. */
export type EvaluatorConfig = {
  [K in keyof Omit<SdkEvaluatorConfig, 'services'>]: SdkEvaluatorConfig[K] &
    JsonValue;
} & { services?: Record<string, Partial<ServiceInput> & JsonObject> };
export const configSchema: JsonObject = { type: 'object' };

export function parseEvaluatorConfig(value: unknown): SdkEvaluatorConfig {
  const config = parseSdkConfig(value);
  // RSI persists the input before SDK execution; reject literal secrets before writing.
  for (const service of Object.values(config.services ?? {})) {
    if (
      service.api_key !== undefined &&
      !/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(service.api_key)
    )
      throw new Error('services api_key must be an environment reference');
  }
  return config;
}
