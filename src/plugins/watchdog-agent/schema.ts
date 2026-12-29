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

import type { JsonObject } from '../../contracts/index.js';
import { object, string, strings } from '../../shared/json.js';

export function parseDecision(reply: string): JsonObject {
  const decision = object(
    JSON.parse(normalizeDecision(decisionPayload(reply))),
    'Watchdog decision',
  );
  if (
    decision.decision !== 'continue' &&
    decision.decision !== 'retry' &&
    decision.decision !== 'request-repair' &&
    decision.decision !== 'blocked'
  )
    throw new Error('Invalid Watchdog decision');
  const evidence = strings(decision.evidence, 'evidence');
  if (
    (decision.decision === 'retry' || decision.decision === 'request-repair') &&
    !evidence.length
  )
    throw new Error('Watchdog retry requires replay evidence');
  const report: JsonObject = {
    decision: decision.decision,
    ...(decision.decision === 'request-repair'
      ? { callId: string(decision.callId, 'failed plugin callId') }
      : {}),
    reason: string(decision.reason),
    actions: strings(decision.actions, 'actions'),
    evidence,
  };
  return report;
}

/** Some Agent backends wrap their final JSON in Markdown after a progress note. */
function decisionPayload(reply: string): string {
  const text = reply.trim();
  if (!text.endsWith('```')) return text;
  const lines = text.split(/\r?\n/);
  if (lines.pop()?.trim() !== '```') return text;
  const opening = lines.findIndex((line) => /^\s*```(?:json)?\s*$/i.test(line));
  // A preceding structured value or another block makes the decision ambiguous.
  if (opening < 0 || /[{}[\]]|```/.test(lines.slice(0, opening).join('\n')))
    return text;
  return lines.slice(opening + 1).join('\n');
}

// A decision is a flat record of strings and string arrays. Never ask an Agent
// to reconstruct recovery data. Only discard a final comma after a complete value.
function normalizeDecision(text: string): string {
  const keys = new Set<string>();
  let start = 0,
    output = '',
    last = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (/[ \r\n\t]/.test(ch)) continue;
    if (ch === '"') {
      const begin = i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
        i++;
      }
      if (i >= text.length)
        throw new SyntaxError('Unterminated Watchdog string');
      let next = i + 1;
      while (next < text.length && /[ \t\r\n]/.test(text[next]!)) next++;
      if (text[next] === ':') {
        const key = string(JSON.parse(text.slice(begin, i + 1)));
        if (keys.has(key)) throw new SyntaxError('Duplicate Watchdog field');
        keys.add(key);
      }
    } else if (ch === ',' && (last === '"' || last === ']')) {
      let next = i + 1;
      while (next < text.length && /[ \t\r\n]/.test(text[next]!)) next++;
      if (text[next] === '}' || text[next] === ']') {
        output += text.slice(start, i);
        start = i + 1;
      }
    }
    last = ch;
  }
  return output + text.slice(start);
}
