import type { JsonSchema } from './json.js';
import { validate } from '../shared/schema.js';
import { validateNgoWorkflow } from './ngo-workflow.js';

const stageKind = { enum: ['stageGraph', 'stageOp', 'stageCompose'] };
const stageId = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' };
const filePath = { type: 'string', pattern: '^(?:/|[A-Za-z]:[\\\\/])' };
const paths = { type: 'array', items: filePath };

function stageState(kind: string, data: JsonSchema): JsonSchema {
  return {
    type: 'object',
    properties: {
      schema_version: { const: 'ngo.stage-state/v1' },
      run_id: { type: 'string', minLength: 1 },
      stage_id: stageId,
      kind: { const: kind },
      visit: { type: 'integer', minimum: 1 },
      data,
    },
    required: ['schema_version', 'run_id', 'stage_id', 'kind', 'visit', 'data'],
    additionalProperties: false,
  };
}

export const ngoStageStateSchema: JsonSchema = {
  oneOf: [
    stageState('stageGraph', {
      type: 'object',
      properties: {
        subgraph_spec: filePath,
        composed_source: filePath,
        ir_sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
        fusion_decision: { enum: ['initial', 'regenerated'] },
      },
      required: [
        'subgraph_spec',
        'composed_source',
        'ir_sha256',
        'fusion_decision',
      ],
      additionalProperties: false,
    }),
    stageState('stageOp', {
      type: 'object',
      properties: {
        kit_dir: filePath,
        tensor_specs: paths,
        candidate_paths: paths,
        measurement_paths: paths,
        operator_summary: filePath,
      },
      required: [
        'kit_dir',
        'tensor_specs',
        'candidate_paths',
        'measurement_paths',
        'operator_summary',
      ],
      additionalProperties: false,
    }),
    stageState('stageCompose', {
      type: 'object',
      properties: {
        backfill_plan: filePath,
        coverage: { type: 'number', minimum: 0, maximum: 1 },
        whole_net_gate_input: filePath,
        whole_net_passed: { type: 'boolean' },
        composed_source: filePath,
        latency_ratio: { type: ['number', 'null'], minimum: 0 },
      },
      required: [
        'backfill_plan',
        'coverage',
        'whole_net_gate_input',
        'whole_net_passed',
        'composed_source',
        'latency_ratio',
      ],
      additionalProperties: false,
    }),
  ],
};

/** NGO-owned model stages exchange file references, never live model objects. */
export const ngoStageRequestSchema: JsonSchema = {
  type: 'object',
  properties: {
    schema_version: { const: 'ngo.stage-request/v1' },
    run_id: { type: 'string', minLength: 1 },
    stage_id: stageId,
    kind: stageKind,
    visit: { type: 'integer', minimum: 1 },
    inputs: {
      type: 'object',
      additionalProperties: { type: 'string', minLength: 1 },
    },
    feedback: {
      type: ['object', 'null'],
      properties: {
        stage_id: stageId,
        result: {
          type: 'object',
          additionalProperties: { type: ['string', 'number', 'boolean'] },
        },
      },
      required: ['stage_id', 'result'],
      additionalProperties: false,
    },
    state: { anyOf: [ngoStageStateSchema, { type: 'null' }] },
    config: {
      type: 'object',
      properties: {
        budget_s: {
          type: ['number', 'null'],
          exclusiveMinimum: 0,
          maximum: 86400,
        },
        max_latency_ratio: {
          type: ['number', 'null'],
          exclusiveMinimum: 0,
          maximum: 10,
        },
        policy: { type: ['string', 'null'], minLength: 1 },
        agent: { type: ['string', 'null'], minLength: 1 },
      },
      required: ['budget_s', 'max_latency_ratio', 'policy', 'agent'],
      additionalProperties: false,
    },
  },
  required: [
    'schema_version',
    'run_id',
    'stage_id',
    'kind',
    'visit',
    'inputs',
    'feedback',
    'state',
    'config',
  ],
  additionalProperties: false,
};

export const ngoStageResultSchema: JsonSchema = {
  type: 'object',
  properties: {
    schema_version: { const: 'ngo.stage-result/v1' },
    run_id: { type: 'string', minLength: 1 },
    stage_id: stageId,
    kind: stageKind,
    visit: { type: 'integer', minimum: 1 },
    result: {
      type: 'object',
      properties: {
        status: { enum: ['ok', 'failed'] },
        failure: { type: 'string' },
        duration_s: { type: 'number', minimum: 0 },
        artifacts: {
          type: 'object',
          additionalProperties: { type: 'string', minLength: 1 },
        },
        state: ngoStageStateSchema,
      },
      required: ['status'],
      additionalProperties: true,
    },
  },
  required: ['schema_version', 'run_id', 'stage_id', 'kind', 'visit', 'result'],
  additionalProperties: false,
};

export function validateNgoStageRequest(value: unknown): void {
  validate(ngoStageRequestSchema, value, 'NGO stage request');
  const request = value as {
    run_id: string;
    state: { run_id: string } | null;
    config: { policy: string | null; agent: string | null };
  };
  if (
    (request.config.policy !== null && !request.config.policy.trim()) ||
    (request.config.agent !== null && !request.config.agent.trim())
  )
    throw new Error(
      'NGO stage request policy and agent must be non-empty names',
    );
  if (request.state && request.state.run_id !== request.run_id)
    throw new Error('NGO stage request state belongs to another workflow run');
}

export function validateNgoStageState(value: unknown): void {
  validate(ngoStageStateSchema, value, 'NGO stage state');
}

export function validateNgoStageRequestForWorkflow(
  value: unknown,
  workflow: unknown,
): void {
  validateNgoStageRequest(value);
  validateNgoWorkflow(workflow);
  const request = value as {
    stage_id: string;
    kind: string;
    visit: number;
    config: Record<string, unknown>;
    state: { stage_id: string; kind: string; visit: number } | null;
  };
  const stages = (workflow as { stages: Record<string, unknown>[] }).stages;
  const stage = stages.find((item) => item.id === request.stage_id);
  if (
    !stage ||
    stage.kind !== request.kind ||
    request.visit > (stage.max_visits as number)
  )
    throw new Error('NGO stage request does not match the workflow stage');
  if (request.state) {
    const origin = stages.find((item) => item.id === request.state?.stage_id);
    if (
      !origin ||
      origin.kind !== request.state.kind ||
      request.state.visit > (origin.max_visits as number)
    )
      throw new Error('NGO stage request state does not match the workflow');
  }
  for (const field of ['budget_s', 'max_latency_ratio', 'policy', 'agent']) {
    if (request.config[field] !== (stage[field] ?? null))
      throw new Error(`NGO stage request ${field} differs from the workflow`);
  }
}

export function validateNgoStageResult(value: unknown): void {
  validate(ngoStageResultSchema, value, 'NGO stage result');
  const receipt = value as {
    run_id: string;
    stage_id: string;
    kind: string;
    visit: number;
    result: {
      state?: { run_id: string; stage_id: string; kind: string; visit: number };
    };
  };
  const state = receipt.result.state;
  if (
    state &&
    (state.run_id !== receipt.run_id ||
      state.stage_id !== receipt.stage_id ||
      state.kind !== receipt.kind ||
      state.visit !== receipt.visit)
  )
    throw new Error('NGO stage result state does not match its receipt');
}
