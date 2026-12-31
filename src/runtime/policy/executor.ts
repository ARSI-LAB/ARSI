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

import type { StrategyHost } from './strategy-runner.js';
import type { PolicySessions } from './session.js';
import type {
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
export interface BusinessDispatch {
  run<T>(operation: () => Promise<T>): Promise<T>;
  wait(): Promise<void>;
}

export interface PolicyOptions {
  strategy?: StrategyHost;
  sessions?: PolicySessions;
  input?: JsonObject;
  config?: JsonObject;
  application: JsonObject;
  context: RuntimeContext;
  invoke(
    binding: string,
    input: JsonValue,
    stablePath: string,
    parallel: boolean,
  ): Promise<JsonValue>;
  checkpoint(snapshot: JsonObject): Promise<void>;
  restore?: JsonObject;
  /** A base path shares that call's input sources, without depending on its output. */
  traceSources?(
    path: string,
    sources: string[],
    base?: string,
    branches?: string[],
  ): void;
  dispatch?: BusinessDispatch;
  events?: {
    info: {
      experimentId: string;
      policyScopeId: string;
      checkpointRef: string;
    };
    diagnose(eventName: string, error: unknown): void;
  };
}
export type PolicyExecutionOptions =
  | PolicyOptions
  | (Omit<PolicyOptions, 'checkpoint'> & {
      strategy: StrategyHost;
      checkpoint?: never;
    });
