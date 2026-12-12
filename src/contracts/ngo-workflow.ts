import type { JsonSchema } from './json.js';
import { validate } from '../shared/schema.js';

/** Bounded stage graph; NGO owns model-bound stage execution. */
export const ngoWorkflowSchema: JsonSchema = {
  type: 'object',
  properties: {
    schema_version: { const: 'ngo.workflow/v1' },
    entry: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' },
    stages: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' },
          kind: { enum: ['stageGraph', 'stageOp', 'stageCompose'] },
          max_visits: { type: 'integer', minimum: 1, maximum: 10 },
          budget_s: { type: 'number', exclusiveMinimum: 0, maximum: 86400 },
          max_latency_ratio: {
            type: 'number',
            exclusiveMinimum: 0,
            maximum: 10,
          },
          policy: { type: 'string', minLength: 1 },
          agent: { type: 'string', minLength: 1 },
          transitions: {
            type: 'array',
            minItems: 1,
            maxItems: 10,
            items: {
              type: 'object',
              properties: {
                to: {
                  type: 'string',
                  pattern: '^(end|[A-Za-z][A-Za-z0-9_-]{0,63})$',
                },
                when: {
                  type: 'object',
                  properties: {
                    metric: {
                      type: 'string',
                      minLength: 1,
                      pattern: '^[^.]+$',
                    },
                    op: { enum: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] },
                    value: { type: ['string', 'number', 'boolean'] },
                  },
                  required: ['metric', 'op', 'value'],
                  additionalProperties: false,
                },
              },
              required: ['to'],
              additionalProperties: false,
            },
          },
        },
        required: ['id', 'kind', 'max_visits', 'transitions'],
        additionalProperties: false,
      },
    },
  },
  required: ['schema_version', 'entry', 'stages'],
  additionalProperties: false,
};

export function validateNgoWorkflow(value: unknown): void {
  validate(ngoWorkflowSchema, value, 'NGO workflow');
  const graph = value as {
    entry: string;
    stages: {
      id: string;
      kind: string;
      policy?: string;
      agent?: string;
      transitions: { to: string; when?: { value: unknown } }[];
    }[];
  };
  const ids = new Set(graph.stages.map((stage) => stage.id));
  if (ids.size !== graph.stages.length || !ids.has(graph.entry))
    throw new Error('NGO workflow has duplicate stages or unknown entry');
  for (const stage of graph.stages) {
    if (stage.id === 'end')
      throw new Error('NGO workflow stage id end is reserved');
    if (
      (stage.policy !== undefined && !stage.policy.trim()) ||
      (stage.agent !== undefined && !stage.agent.trim())
    )
      throw new Error('NGO workflow policy and agent must be non-empty names');
    if (stage.transitions.at(-1)?.when !== undefined)
      throw new Error('NGO workflow last transition must be unconditional');
    for (const edge of stage.transitions) {
      const value = edge.when?.value;
      if (
        typeof value === 'number' &&
        (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
      )
        throw new Error('NGO workflow gate number exceeds safe range');
    }
    if (
      stage.transitions.some((edge) => edge.to !== 'end' && !ids.has(edge.to))
    )
      throw new Error('NGO workflow has unknown transition target');
  }
}

/** Select the next stage from a completed NGO stage result. */
export function chooseNgoNextStage(
  workflow: unknown,
  stageId: string,
  result: Record<string, unknown>,
  visits: Record<string, number>,
): string {
  validateNgoWorkflow(workflow);
  const graph = workflow as {
    stages: {
      id: string;
      max_visits: number;
      transitions: {
        to: string;
        when?: { metric: string; op: string; value: string | number | boolean };
      }[];
    }[];
  };
  const stage = graph.stages.find((item) => item.id === stageId);
  if (!stage) throw new Error('NGO stage decision has unknown current stage');
  if (!result || typeof result !== 'object' || Array.isArray(result))
    throw new Error('NGO stage decision requires an object result');
  const ids = new Set(graph.stages.map((item) => item.id));
  if (
    !visits ||
    typeof visits !== 'object' ||
    Array.isArray(visits) ||
    Object.keys(visits).some(
      (id) => !ids.has(id) || !Number.isInteger(visits[id]) || visits[id] < 0,
    ) ||
    !Number.isInteger(visits[stageId]) ||
    visits[stageId] < 1
  )
    throw new Error('NGO stage decision has invalid visit counts');
  const edge = stage.transitions.find(
    (item) => item.when === undefined || matchesNgoGate(result, item.when),
  );
  if (!edge) throw new Error('NGO workflow has no matching transition');
  const target = edge.to;
  if (target !== 'end') {
    const next = graph.stages.find((item) => item.id === target);
    if (!next || (visits[target] ?? 0) >= next.max_visits)
      throw new Error(`NGO workflow stage ${target} exceeded max_visits`);
  }
  return target;
}

function matchesNgoGate(
  result: Record<string, unknown>,
  gate: { metric: string; op: string; value: string | number | boolean },
): boolean {
  const actual = result[gate.metric];
  if (
    actual === null ||
    !['string', 'number', 'boolean'].includes(typeof actual) ||
    (typeof actual !== typeof gate.value &&
      !(typeof actual === 'number' && typeof gate.value === 'number')) ||
    (typeof actual === 'number' && !Number.isFinite(actual))
  )
    return false;
  if (typeof actual === 'string' && typeof gate.value === 'string') {
    const left = Array.from(actual, (char) => char.codePointAt(0)!);
    const right = Array.from(gate.value, (char) => char.codePointAt(0)!);
    let order = 0;
    for (let index = 0; index < Math.min(left.length, right.length); index++) {
      if (left[index] !== right[index]) {
        order = left[index] < right[index] ? -1 : 1;
        break;
      }
    }
    if (order === 0) order = Math.sign(left.length - right.length);
    switch (gate.op) {
      case 'eq':
        return order === 0;
      case 'ne':
        return order !== 0;
      case 'lt':
        return order < 0;
      case 'lte':
        return order <= 0;
      case 'gt':
        return order > 0;
      case 'gte':
        return order >= 0;
    }
  }
  switch (gate.op) {
    case 'eq':
      return actual === gate.value;
    case 'ne':
      return actual !== gate.value;
    case 'lt':
      return (actual as number | string) < (gate.value as number | string);
    case 'lte':
      return (actual as number | string) <= (gate.value as number | string);
    case 'gt':
      return (actual as number | string) > (gate.value as number | string);
    case 'gte':
      return (actual as number | string) >= (gate.value as number | string);
    default:
      return false;
  }
}
