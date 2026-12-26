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
  AgentTool,
  JsonObject,
  MemoryStage,
} from '../../contracts/index.js';

const text = { type: 'string', minLength: 1 };
const number = {
  type: 'integer',
  minimum: 1,
  maximum: Number.MAX_SAFE_INTEGER,
};
const list = { type: 'array', items: text, uniqueItems: true };
function field(schema: JsonObject, description: string): JsonObject {
  return { ...schema, description };
}
function tool(
  name: string,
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
const search = tool(
  'memory_search',
  'Find topics and findings. A title or alias match is only a lead.',
  {
    query: {
      type: 'string',
      maxLength: 512,
      description: 'All space-separated terms must match. Omit to browse.',
    },
    page: field(number, 'Pages start at 1, with up to five topics.'),
  },
);
const materialPath = tool(
  'material_path',
  'Get a sanitized file for native inspection this round. Cite only the ref.',
  { ref: field(text, 'Visible material reference.') },
  ['ref'],
);

function writeTool(organizer: boolean): AgentTool {
  const change = {
    type: 'object',
    additionalProperties: false,
    required: ['op'],
    properties: {
      op: {
        type: 'string',
        enum: [
          'update_topic',
          'add_observation',
          'update_observation',
          'remove_observation',
          ...(organizer ? ['move_observation', 'merge_experience'] : []),
          'upsert_relation',
          'remove_relation',
        ],
      },
      set: {
        type: 'object',
        description:
          'Changed topic or finding fields. Null clears conditions or advice.',
        additionalProperties: false,
        properties: {
          topic: text,
          keywords: list,
          finding: text,
          conditions: { type: ['object', 'null'] },
          advice: { type: ['string', 'null'] },
        },
      },
      observation: {
        type: 'object',
        description: 'New finding for add_observation.',
        additionalProperties: false,
        required: ['finding'],
        properties: {
          finding: field(text, 'Observed result and any decisive comparison.'),
          conditions: field({ type: 'object' }, 'Scope and limits.'),
          advice: field(text, 'Next step supported by evidence.'),
          evidence: field(
            list,
            'Supporting refs, ideally both sides of a comparison.',
          ),
        },
      },
      observationId: field(text, 'Existing finding ID.'),
      addEvidence: field(list, 'Additional refs for update_observation.'),
      removeEvidence: field(list, 'Refs to detach.'),
      ...(organizer
        ? {
            fromId: field(
              text,
              'Read the source topic first. Moves require observationId. Merges require an existing target.',
            ),
          }
        : {}),
      to: field(text, 'Target topic ID. Read both endpoints.'),
      reason: field(text, 'Link rationale for upsert_relation only.'),
    },
  };
  return tool(
    'memory_write',
    'Read before editing by id. Create with topic and a finding. Reread to verify.' +
      (organizer
        ? ' Reuse only saved evidence.'
        : ' Exclude readOnly items from evidence.'),
    {
      id: field(text, 'Existing topic ID.'),
      topic: field(text, 'Title with distinguishing search terms.'),
      keywords: field(list, 'Useful aliases.'),
      conflictRef: field(
        text,
        organizer
          ? 'Read the conflict and affected topics first.'
          : 'After rereading, retry once by id or confirm with resolution.',
      ),
      resolution: {
        type: 'string',
        enum: organizer ? ['local', 'remote'] : ['local'],
        description: organizer
          ? 'Confirm without edits. Only shared conflicts allow remote.'
          : 'Keep the current version without edits.',
      },
      changes: { type: 'array', minItems: 1, items: change },
    },
  );
}
const remove = tool(
  'memory_remove',
  'Remove a previously read topic and its links. Evidence and call history remain.',
  { id: text, conflictRef: field(text, 'Pending local removal conflict.') },
  ['id'],
);

export type MemoryRole = MemoryStage['role'] | 'recommender' | 'consumer';
export function memoryTools(role: MemoryRole): AgentTool[] {
  const dreaming = role !== 'consumer' && role !== 'recommender';
  const organizer = role === 'organizer';
  const tools = [
    search,
    tool(
      'memory_read',
      'Read findings and links by topic id or ids. updatedAt records edits.',
      {
        id: text,
        ids: { ...list, minItems: 1, maxItems: 5 },
        ...(dreaming
          ? {
              origin: field(text, 'Experiment ID.'),
              callId: field(text, 'Pair with origin to list materials.'),
            }
          : {}),
        ...(organizer
          ? {
              conflictRef: field(text, 'Read one pending conflict.'),
            }
          : {}),
      },
    ),
    materialPath,
  ];
  if (organizer || role === 'analyzer') tools.push(writeTool(organizer));
  if (organizer) tools.push(remove);
  return structuredClone(tools);
}
