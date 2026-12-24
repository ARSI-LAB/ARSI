import type { JsonObject } from './json.js';
/** Trusted evaluator configuration is resolved by the host, never from a Policy invocation. */
export type EvaluationProtocol = {
  evaluator: { plugin: string; config: JsonObject };
  dataset: { id: string; version: string };
  splits: { train: string[]; validation: string[]; test: string[] };
  scoring: { rule: 'mean'; metric: string; range: [number, number] };
  acceptance: {
    rule: 'strict-improvement';
    direction: 'minimize' | 'maximize';
    ties: 'keep';
  };
  coverage: { repeats: number; missing: 'block' };
  feedback: 'incumbentRef'[];
};
const name = { type: 'string', minLength: 1 };
const names = { type: 'array', items: name, uniqueItems: true };
function fields(properties: JsonObject): JsonObject {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required: Object.keys(properties),
  };
}
export const evaluationProtocolSchema = fields({
  evaluator: fields({ plugin: name, config: { type: 'object' } }),
  dataset: fields({ id: name, version: name }),
  splits: fields({
    train: names,
    validation: { ...names, minItems: 1 },
    test: names,
  }),
  scoring: fields({
    rule: { const: 'mean' },
    metric: name,
    range: {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: { type: 'number' },
    },
  }),
  acceptance: fields({
    rule: { const: 'strict-improvement' },
    direction: { enum: ['minimize', 'maximize'] },
    ties: { const: 'keep' },
  }),
  coverage: fields({
    repeats: { type: 'integer', minimum: 1, maximum: 2147483647 },
    missing: { const: 'block' },
  }),
  feedback: { ...names, items: { const: 'incumbentRef' } },
});
