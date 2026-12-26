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
  AgentDeliveryOptions,
  AgentInput,
  JsonObject,
  RuntimeContext,
} from '../contracts/index.js';
import { agentSupplementLimit, terminalAgentTool } from './agent-delivery.js';
import { canonical } from './json.js';

export interface AgentResultSpec<T> {
  description: string;
  inputSchema: JsonObject;
  /** Pure, strict parsing of both live submissions and confirmed receipts. */
  parse(input: JsonObject): T;
  /** Check live state without publishing effects. Never run on confirmed replay. */
  validateResult?(result: T, signal: AbortSignal): void | Promise<void>;
  maxSupplements?: number;
}

const name = 'submit_result';

/** Opt in for one invocation. The caller owns the message and all business effects. */
export async function invokeAgentWithResult<T>(
  context: RuntimeContext,
  agentRef: string,
  request: AgentInput,
  spec: AgentResultSpec<T>,
): Promise<T> {
  if (request.tools?.some((tool) => tool.name === name))
    throw new Error(`Duplicate Agent tool ${name}`);
  const options: AgentDeliveryOptions & { [terminalAgentTool]: string } = {
    [terminalAgentTool]: name,
    maxSupplements: agentSupplementLimit(spec.maxSupplements),
    async validateTool(tool, input, accepted, signal) {
      if (tool !== name) return;
      const previous = accepted.find((call) => call.name === name);
      if (previous) {
        if (canonical(previous.input) === canonical(input))
          return 'already-accepted';
        throw new Error(
          'A different result was already accepted. Finish without replacing it.',
        );
      }
      const result = spec.parse(input);
      await spec.validateResult?.(result, signal);
    },
    missingDelivery(accepted) {
      if (!accepted.some((call) => call.name === name))
        return 'Check which work was already completed before continuing. Do not repeat confirmed changes. Submit your completed result using submit_result.';
    },
  };
  const output = await context.invokeAgent(
    agentRef,
    {
      ...request,
      tools: [
        ...(request.tools ?? []),
        { name, description: spec.description, inputSchema: spec.inputSchema },
      ],
    },
    options,
  );
  const confirmed = output.toolCalls?.find((call) => call.name === name);
  if (!confirmed) throw new Error('Missing confirmed submit_result delivery.');
  return spec.parse(confirmed.input);
}
