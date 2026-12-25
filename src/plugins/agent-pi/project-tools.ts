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

import {
  createBashToolDefinition,
  createLocalBashOperations,
  createReadToolDefinition,
  createEditToolDefinition,
  createWriteToolDefinition,
  defineTool,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';

/** Native SDK tools retain normal host access; task instructions are not a sandbox. */
export function projectTools(directory: string): ToolDefinition[] {
  return [
    defineTool(createReadToolDefinition(directory)),
    defineTool(
      createBashToolDefinition(directory, {
        operations: createLocalBashOperations(),
        exposeSessionEnvironment: false,
      }),
    ),
    defineTool(createEditToolDefinition(directory)),
    defineTool(createWriteToolDefinition(directory)),
  ];
}
