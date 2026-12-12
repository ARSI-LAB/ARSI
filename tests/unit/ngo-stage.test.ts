import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validateNgoStageRequest,
  validateNgoStageRequestForWorkflow,
  validateNgoStageResult,
  validateNgoStageState,
} from '../../src/contracts/ngo-stage.js';

const request = {
  schema_version: 'ngo.stage-request/v1',
  run_id: 'workflow-1',
  stage_id: 'op',
  kind: 'stageOp',
  visit: 2,
  inputs: { graph: '/work/graph/visit_1/composed.py' },
  feedback: {
    stage_id: 'compose',
    result: { status: 'failed', latency_ratio: 1.2 },
  },
  state: null,
  config: {
    budget_s: 120,
    max_latency_ratio: 1,
    policy: 'policy.operator-search',
    agent: 'agent.pi',
  },
};

test('accepts versioned file-only stage request and result', () => {
  assert.doesNotThrow(() => validateNgoStageRequest(request));
  assert.doesNotThrow(() =>
    validateNgoStageResult({
      schema_version: 'ngo.stage-result/v1',
      run_id: 'workflow-1',
      stage_id: 'op',
      kind: 'stageOp',
      visit: 2,
      result: { status: 'failed', failure: 'latency_gate', duration_s: 1.5 },
    }),
  );
});

test('rejects a mismatched version or missing stage status', () => {
  assert.throws(() =>
    validateNgoStageRequest({ ...request, schema_version: 'obsolete' }),
  );
  assert.throws(() =>
    validateNgoStageResult({
      schema_version: 'ngo.stage-result/v1',
      run_id: 'workflow-1',
      stage_id: 'op',
      kind: 'stageOp',
      visit: 2,
      result: {},
    }),
  );
});

test('rejects invalid budget, threshold and binding values', () => {
  for (const config of [
    { ...request.config, budget_s: 86401 },
    { ...request.config, max_latency_ratio: 11 },
    { ...request.config, policy: '' },
    { ...request.config, agent: '' },
    { ...request.config, policy: '  ' },
    { ...request.config, agent: '\t' },
  ]) {
    assert.throws(() => validateNgoStageRequest({ ...request, config }));
  }
});

test('rejects feedback with nested live objects', () => {
  assert.throws(() =>
    validateNgoStageRequest({
      ...request,
      feedback: { stage_id: 'compose', result: { model: { name: 'live' } } },
    }),
  );
});

test('validates stage-specific file states', () => {
  const state = {
    schema_version: 'ngo.stage-state/v1',
    run_id: 'workflow-1',
    stage_id: 'graph',
    kind: 'stageGraph',
    visit: 1,
    data: {
      subgraph_spec: '/work/graph/visit_1/subgraph.py',
      composed_source: '/work/graph/visit_1/composed.py',
      ir_sha256: 'a'.repeat(64),
      fusion_decision: 'initial',
    },
  };
  assert.doesNotThrow(() => validateNgoStageState(state));
  assert.doesNotThrow(() => validateNgoStageRequest({ ...request, state }));
  assert.throws(() =>
    validateNgoStageState({ ...state, data: { ...state.data, model: {} } }),
  );
  assert.throws(() =>
    validateNgoStageRequest({
      ...request,
      state: { ...state, run_id: 'other' },
    }),
  );
});

test('stage request must match its workflow visit and binding', () => {
  const workflow = {
    schema_version: 'ngo.workflow/v1',
    entry: 'op',
    stages: [
      {
        id: 'op',
        kind: 'stageOp',
        max_visits: 2,
        budget_s: 120,
        max_latency_ratio: 1,
        policy: 'policy.operator-search',
        agent: 'agent.pi',
        transitions: [{ to: 'end' }],
      },
    ],
  };
  assert.doesNotThrow(() =>
    validateNgoStageRequestForWorkflow(request, workflow),
  );
  assert.throws(() =>
    validateNgoStageRequestForWorkflow({ ...request, visit: 3 }, workflow),
  );
  assert.throws(() =>
    validateNgoStageRequestForWorkflow(
      {
        ...request,
        config: { ...request.config, policy: 'other' },
      },
      workflow,
    ),
  );
  assert.throws(() =>
    validateNgoStageRequestForWorkflow(
      { ...request, stage_id: 'other' },
      workflow,
    ),
  );
  const graphState = {
    schema_version: 'ngo.stage-state/v1',
    run_id: 'workflow-1',
    stage_id: 'missing',
    kind: 'stageGraph',
    visit: 1,
    data: {
      subgraph_spec: '/work/subgraph.py',
      composed_source: '/work/composed.py',
      ir_sha256: 'a'.repeat(64),
      fusion_decision: 'initial',
    },
  };
  assert.throws(() =>
    validateNgoStageRequestForWorkflow(
      { ...request, state: graphState },
      workflow,
    ),
  );
});
