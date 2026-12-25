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

import type { AgentInput, RuntimeContext } from '../../../contracts/index.js';
import { agentToolProject } from '../../../shared/agent-delivery.js';

/** A native workspace override would detach the Agent from the supplied files. */
export function checkProjectOverride(
  backend: string,
  request: AgentInput,
  context: RuntimeContext,
): void {
  if (request.capture)
    throw new Error(
      `${backend} workspace editing requires a fresh local session in the supplied directory`,
    );
  if (agentToolProject in context && context[agentToolProject])
    throw new Error(
      `${backend} project-relative tool files require a fresh local session in the supplied directory. Remove session and workspace overrides from config.options.`,
    );
}

/** Keep a native conversation when Runtime may need another delivery round. */
export function shouldRetainAgentSession(
  request: AgentInput,
  context: RuntimeContext,
): boolean {
  return Boolean(
    request.sessionId ||
      (context.agentDelivery?.maxSupplements !== 0 &&
        (context.agentDelivery?.missingDelivery ||
          (request.capture?.length && context.agentDelivery?.validateFile))),
  );
}
