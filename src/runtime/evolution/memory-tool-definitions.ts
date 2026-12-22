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
  'Search findings and topics using space-separated terms. Omit query to browse. Pages contain at most five topics. Only a finding match is an observed result.',
  { query: { type: 'string', maxLength: 512 }, page: number },
);
const read = tool(
  'material_read',
  'Read visible evidence by ref from an injected finding, a read topic or your material list. Line numbers start at one.',
  { ref: text, offset: number, limit: number },
  ['ref'],
);
const grep = tool(
  'material_grep',
  'Search the same visible material by regular expression and return matching lines with their line numbers.',
  { ref: text, pattern: text },
  ['ref', 'pattern'],
);
const write = tool(
  'memory_write',
  'Read before editing. Set id to edit or supply topic and optional keywords to create. Use changes for partial updates. Never supply new IDs or updatedAt. On conflict reread, then use conflictRef with the remaining changes or confirm resolution local. Organizer may choose remote for shared conflicts.',
  {
    id: text,
    topic: text,
    keywords: list,
    conflictRef: text,
    resolution: { enum: ['local', 'remote'] },
    changes: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['op'],
        properties: {
          op: {
            enum: [
              'update_topic',
              'add_observation',
              'update_observation',
              'remove_observation',
              'move_observation',
              'merge_experience',
              'upsert_relation',
              'remove_relation',
            ],
          },
          set: {
            type: 'object',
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
            additionalProperties: false,
            required: ['finding'],
            properties: {
              finding: text,
              conditions: { type: 'object' },
              advice: text,
              evidence: list,
            },
          },
          observationId: text,
          addEvidence: list,
          removeEvidence: list,
          fromId: text,
          to: text,
          reason: text,
        },
      },
    },
  },
);
const remove = tool(
  'memory_remove',
  'Remove a previously read topic and its incoming and outgoing links. Keep the original evidence and call history.',
  { id: text, conflictRef: text },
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
      'Read a topic by id, or up to five different ids in order. Returns observations with stable IDs, material names, outgoing and incoming links.' +
        (dreaming ? ' For current material use origin and callId.' : '') +
        (organizer ? ' Read a conflict by conflictRef.' : ''),
      {
        id: text,
        ids: { ...list, minItems: 1, maxItems: 5 },
        ...(dreaming ? { origin: text, callId: text } : {}),
        ...(organizer ? { conflictRef: text } : {}),
      },
    ),
    read,
    grep,
  ];
  if (organizer || role === 'analyzer') tools.push(write);
  if (organizer) tools.push(remove);
  return structuredClone(tools);
}
