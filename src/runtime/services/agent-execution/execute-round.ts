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

import { inspectCandidate, applyDraftEdits } from './edit-snapshot.js';
import { addAbortListener } from 'node:events';
import type {
  AgentInput,
  AgentToolCall,
  JsonObject,
  JsonValue,
  Operation,
  RuntimeContext,
} from '../../../contracts/index.js';
import { activeTools } from './runtime-tools.js';
import { ToolFiles } from './tool-files.js';
import { agentToolProject } from '../../../shared/agent-delivery.js';
import { object } from '../../../shared/json.js';

/** Only accept tools submitted by this execution, in submission order. */
export async function executeAgentRound(
  operation: Pick<Operation, 'execute'>,
  request: AgentInput,
  context: RuntimeContext,
  tools: ReadonlyMap<string, (input: unknown) => void>,
  accepted: AgentToolCall[],
  terminal?: {
    name: string;
    confirm(calls: AgentToolCall[]): Promise<void>;
  },
): Promise<JsonObject> {
  const { signal, agentDelivery } = context;
  let accepting = true;
  let confirmed = false;
  let confirmationError: unknown;
  let pending = Promise.resolve();
  const internal = activeTools(context);
  const files = new ToolFiles(context);
  function callAgentTool(
    this: RuntimeContext | void,
    name: string,
    input: JsonObject,
  ): Promise<JsonValue> {
    if (!accepting) return Promise.reject(new Error('Agent round has settled'));
    const cwd = this?.agentProject ?? request.cwd;
    const previous = pending;
    const delivery = (async () => {
      const raw = structuredClone(input);
      await previous;
      signal.throwIfAborted();
      if (confirmationError) throw confirmationError;
      const validate = tools.get(name);
      const unknownTool = (): never => {
        throw new Error(`Unknown Agent tool ${name}`);
      };
      if (internal?.handles(name)) {
        // The final tool has already frozen the scoped read and write receipts.
        if (confirmed)
          throw new Error(
            'The final result was accepted. Finish without further work.',
          );
        return internal.execute(
          name,
          raw,
          validate ?? unknownTool,
          signal,
          (key, text) => files.publish(cwd, key, text),
        );
      }
      if (!validate) return unknownTool();
      const data = object(raw, 'Agent tool input');
      validate(data);
      const query = agentDelivery?.query;
      if (query?.tool.name === name) {
        const result = await query.execute(data, signal);
        signal.throwIfAborted();
        return result;
      }
      const development = agentDelivery?.development;
      if (development?.tools.some((t) => t.name === name)) {
        if (request.capture?.length !== 1 || request.capture[0] !== 'candidate')
          throw new Error('Plugin development requires a single candidate');
        const tree = await inspectCandidate(request.cwd);
        const { result, edits } = await development.run(
          name,
          data,
          tree,
          signal,
        );
        signal.throwIfAborted();
        if (edits?.length)
          await applyDraftEdits(request.cwd, tree, edits, signal);
        return result;
      }
      if (agentDelivery?.inspectFiles) {
        if (request.capture?.length !== 1 || request.capture[0] !== 'candidate')
          throw new Error('Draft inspection requires the candidate workspace');
        const tree = await inspectCandidate(request.cwd);
        signal.throwIfAborted();
        const result = await agentDelivery.inspectFiles(name, tree, signal);
        signal.throwIfAborted();
        return result;
      }
      const validation = agentDelivery?.validateTool?.(
        name,
        structuredClone(data),
        structuredClone(accepted),
        signal,
      );
      let subscription: Disposable | undefined;
      try {
        const outcome = await Promise.race([
          validation,
          new Promise<never>((_, reject) => {
            subscription = addAbortListener(signal, () =>
              reject(signal.reason),
            );
          }),
        ]);
        signal.throwIfAborted();
        if (outcome !== 'already-accepted') {
          const call = { name, input: data };
          // Other declared business tools still enter the ordered journal,
          // including requests queued concurrently with the final result.
          if (terminal && (confirmed || name === terminal.name)) {
            try {
              await terminal.confirm([...accepted, call]);
              confirmed = true;
            } catch (error) {
              confirmationError = error;
              throw error;
            }
          }
          accepted.push(call);
        }
        return { accepted: true };
      } finally {
        subscription?.[Symbol.dispose]();
      }
    })();
    pending = delivery.then(
      () => undefined,
      () => undefined,
    );
    return delivery;
  }
  let succeeded = false;
  try {
    // Keep the admitted task and its recovery digest intact. A resumed session
    // already has the instructions, while a fresh fallback needs its own copy.
    const input = structuredClone(request);
    if (!input.sessionId) {
      const guidance = internal?.initialGuidance?.(
        (name) => tools.has(name) && internal.handles(name),
      );
      if (guidance) input.message = guidance + '\n\n' + input.message;
    }
    const reply = object(
      await operation.execute(
        input,
        context.extend({
          callAgentTool,
          [agentToolProject]: internal?.project,
        }),
      ),
      'Agent reply',
    );
    succeeded = true;
    return reply;
  } finally {
    accepting = false;
    await pending;
    try {
      await files[Symbol.asyncDispose]();
    } catch (error) {
      // Never checkpoint temporary files or mask an unconfirmed process outcome.
      if (succeeded) throw error;
      files.warnCleanup(error);
    }
    if (confirmationError) throw confirmationError;
  }
}
