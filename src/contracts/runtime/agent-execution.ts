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

import type { JsonValue } from '../json.js';

export interface AgentProcessSpec {
  executable: string;
  args: string[];
  input: string;
  interactive?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Sensitive values to mask when exposing native stderr as a failure diagnostic. */
  diagnosticValues?: readonly string[];
}
export type AgentLineHandler = (
  line: string,
  send: (message: JsonValue) => void,
) => void | boolean | Promise<void | boolean>;
export type AgentProcessLauncher = (
  spec: AgentProcessSpec,
  onLine: AgentLineHandler,
) => Promise<void>;
