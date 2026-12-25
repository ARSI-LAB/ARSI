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

import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';
import type { AgentObservation } from '../../contracts/index.js';
import { object } from '../../shared/json.js';

export function piObservations(
  record: (event: AgentObservation) => void,
  runId: string,
): {
  observe: (value: AgentSessionEvent) => void;
  finishMessage: (text: string) => void;
} {
  let serial = 0;
  let lastMessage:
    | Extract<AgentObservation['event'], { type: 'message.completed' }>
    | undefined;
  const emit = (event: AgentObservation['event']): void =>
    record({ runId, event });
  const observe = (value: AgentSessionEvent): void => {
    const event = object(JSON.parse(JSON.stringify(value)));
    if (event.type === 'message_end') {
      const message = object(event.message);
      const content = Array.isArray(message.content)
        ? message.content.map((block) => object(block))
        : [];
      const isToolTurn = message.stopReason === 'toolUse';
      lastMessage = {
        type: 'message.completed',
        messageId: `message-${serial++}`,
        role: String(message.role),
        text: content
          .filter((block) => block.type === 'text')
          .map((block) => String(block.text))
          .join(''),
        thinking: content
          .filter((block) => block.type === 'thinking')
          .map((block) => String(block.thinking))
          .join(''),
        ...(isToolTurn ? { phase: 'commentary' } : {}),
      };
      emit(lastMessage);
      if (message.usage !== undefined)
        emit({
          type: 'usage.reported',
          usageId: `message-${serial}`,
          scope: 'message',
          mode: 'incremental',
          values: object(message.usage),
        });
    } else if (
      event.type === 'tool_execution_start' &&
      typeof event.toolCallId === 'string'
    )
      emit({
        type: 'tool.started',
        toolCallId: event.toolCallId,
        name: String(event.toolName),
        input: event.args ?? null,
      });
    else if (
      event.type === 'tool_execution_end' &&
      typeof event.toolCallId === 'string'
    )
      emit({
        type: 'tool.completed',
        toolCallId: event.toolCallId,
        name: String(event.toolName),
        output: event.result ?? null,
        status: event.isError ? 'failed' : 'succeeded',
      });
  };
  return {
    observe,
    finishMessage(text) {
      if (!text.trim()) return;
      emit({
        type: 'message.completed',
        messageId:
          lastMessage?.text === text
            ? lastMessage.messageId
            : `message-${serial++}`,
        role: 'assistant',
        text,
        ...(lastMessage?.text === text && lastMessage.thinking
          ? { thinking: lastMessage.thinking }
          : {}),
        phase: 'final_answer',
      });
    },
  };
}
