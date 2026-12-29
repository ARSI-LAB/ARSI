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

import type { AgentTool, JsonObject } from '../../contracts/index.js';

const text = { type: 'string', minLength: 1, maxLength: 512 };
const paging = { page: { type: 'integer', minimum: 1, maximum: 1000000 } };
const filter = {
  sessionId: text,
  keyword: text,
  binding: text,
  status: text,
  outcome: { enum: ['accepted', 'rejected'] },
  ...paging,
};
const detail = {
  id: text,
  view: { enum: ['detail', 'diff', 'materials'] },
  material: text,
  offset: { type: 'integer', minimum: 0 },
};
function tool(
  name: keyof typeof readHints | 'write_session_note',
  description: string,
  properties: JsonObject,
  required: string[] = [],
): AgentTool {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties,
      required,
    },
  };
}

const readHints = {
  session_index: 'lists visible sessions in this experiment.',
  session_query:
    'searches Session Memory for earlier attempts, measurements, decisions, and related materials.',
  global_index: 'lists shared topics and categories across experiments.',
  global_query:
    'searches Global Memory by keyword or condition for past successes and failures. It can show linked evidence and candidate source snapshots when available.',
};

export function memoryGuidance(
  available: (name: string) => boolean,
): string | undefined {
  const hints = Object.entries(readHints)
    .filter(([name]) => available(name))
    .map(([name, hint]) => `- \`${name}\` ${hint}`);
  if (!hints.length) return;
  return [
    'Memory tools are available. You decide whether, when, and how to use them.',
    ...hints,
    'Consider Memory when exploring an unfamiliar problem, comparing approaches, forming hypotheses, or avoiding known pitfalls.',
    'Treat past findings as hypotheses. Check the evidence and verify that they apply to the current task and environment before relying on them.',
  ].join('\n');
}

export function memoryTools(writable: boolean): AgentTool[] {
  return [
    tool(
      'session_index',
      'Open the current or named Session directory. Set list to see visible Sessions.',
      { sessionId: text, list: { type: 'boolean' }, ...paging },
    ),
    tool(
      'session_query',
      'Search this experiment, or supply sessionId and id for a receipt. Use view diff for code, materials for available files, then material for one file.',
      {
        ...filter,
        ...detail,
        source: text,
        file: { type: 'boolean' },
      },
    ),
    tool(
      'global_index',
      'Browse categories and topics in the pinned library.',
      { category: text, keyword: text, ...paging },
    ),
    tool(
      'global_query',
      'Find observations by topic or conditions. Treat findings as hypotheses and check cited evidence before reuse. Use topicId with candidateId (e.g. C13) for linked evidence and a file list. Add path for source, or use topicId with evidenceId for a receipt. Follow nextOffset or request file for a temporary copy. Use source history for authorized raw experiments.',
      {
        ...filter,
        ...detail,
        topicId: text,
        topic: text,
        category: text,
        model: text,
        framework: text,
        hardware: text,
        dtype: text,
        shape: text,
        environment: text,
        findingId: text,
        evidenceId: text,
        candidateId: {
          type: 'string',
          pattern: '^C[1-9][0-9]*$',
          maxLength: 64,
        },
        path: text,
        file: { type: 'boolean' },
        source: { enum: ['history', 'topics'] },
        experimentId: text,
      },
    ),
    ...(writable
      ? [
          tool(
            'write_session_note',
            'Optionally record a new hypothesis. References are IDs from the current Session.',
            {
              text: { type: 'string', minLength: 1, maxLength: 4096 },
              refs: {
                type: 'array',
                items: text,
                maxItems: 32,
                uniqueItems: true,
              },
            },
            ['text'],
          ),
        ]
      : []),
  ];
}
