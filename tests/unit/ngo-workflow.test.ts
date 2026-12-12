import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chooseNgoNextStage,
  validateNgoWorkflow,
} from '../../src/contracts/ngo-workflow.js';

const workflow = {
  schema_version: 'ngo.workflow/v1',
  entry: 'graph',
  stages: [
    {
      id: 'graph',
      kind: 'stageGraph',
      max_visits: 1,
      transitions: [{ to: 'op' }],
    },
    {
      id: 'op',
      kind: 'stageOp',
      max_visits: 2,
      transitions: [{ to: 'compose' }],
    },
    {
      id: 'compose',
      kind: 'stageCompose',
      max_visits: 2,
      transitions: [
        { to: 'op', when: { metric: 'latency_ratio', op: 'gt', value: 1 } },
        { to: 'end' },
      ],
    },
  ],
};

test('accepts bounded conditional jumps', () => {
  assert.doesNotThrow(() => validateNgoWorkflow(workflow));
});

test('accepts graph and compose policy and agent bindings', () => {
  assert.doesNotThrow(() =>
    validateNgoWorkflow({
      ...workflow,
      stages: [
        { ...workflow.stages[0], policy: 'graph-fast', agent: 'graph-model' },
        workflow.stages[1],
        {
          ...workflow.stages[2],
          policy: 'compose-careful',
          agent: 'compose-model',
        },
      ],
    }),
  );
});

test('rejects unknown targets and unbounded nodes', () => {
  assert.throws(() => validateNgoWorkflow({ ...workflow, entry: 'missing' }));
  assert.throws(() =>
    validateNgoWorkflow({
      ...workflow,
      stages: [
        { ...workflow.stages[0], max_visits: 0 },
        ...workflow.stages.slice(1),
      ],
    }),
  );
});

test('rejects stage IDs that escape an isolated visit directory', () => {
  assert.throws(() =>
    validateNgoWorkflow({
      ...workflow,
      entry: '../outside',
      stages: [
        { ...workflow.stages[0], id: '../outside' },
        ...workflow.stages.slice(1),
      ],
    }),
  );
});

test('rejects whitespace-only stage bindings', () => {
  assert.throws(() =>
    validateNgoWorkflow({
      ...workflow,
      stages: [
        workflow.stages[0],
        { ...workflow.stages[1], policy: '  ', agent: '\t' },
        workflow.stages[2],
      ],
    }),
  );
});

test('selects conditional retry and enforces its visit bound', () => {
  assert.equal(
    chooseNgoNextStage(
      workflow,
      'compose',
      { latency_ratio: 1.2 },
      { graph: 1, op: 1, compose: 1 },
    ),
    'op',
  );
  assert.equal(
    chooseNgoNextStage(
      workflow,
      'compose',
      { latency_ratio: 0.8 },
      { graph: 1, op: 2, compose: 2 },
    ),
    'end',
  );
  assert.throws(
    () =>
      chooseNgoNextStage(
        workflow,
        'compose',
        { latency_ratio: 1.2 },
        { graph: 1, op: 2, compose: 1 },
      ),
    /max_visits/,
  );
});

test('rejects malformed decision state', () => {
  assert.throws(
    () => chooseNgoNextStage(workflow, 'compose', {}, { compose: 0 }),
    /visit counts/,
  );
  assert.throws(
    () => chooseNgoNextStage(workflow, 'missing', {}, { compose: 1 }),
    /unknown current stage/,
  );
});

test('compares Unicode gates by code point like NGO', () => {
  const graph = {
    schema_version: 'ngo.workflow/v1',
    entry: 'check',
    stages: [
      {
        id: 'check',
        kind: 'stageGraph',
        max_visits: 2,
        transitions: [
          { to: 'check', when: { metric: 'label', op: 'gt', value: '\uE000' } },
          { to: 'end' },
        ],
      },
    ],
  };
  assert.equal(
    chooseNgoNextStage(graph, 'check', { label: '😀' }, { check: 1 }),
    'check',
  );
});

test('rejects gate numbers outside the cross-process safe range', () => {
  const compose = workflow.stages[2];
  assert.throws(
    () =>
      validateNgoWorkflow({
        ...workflow,
        stages: [
          workflow.stages[0],
          workflow.stages[1],
          {
            ...compose,
            transitions: [
              { to: 'op', when: { metric: 'score', op: 'gt', value: 2 ** 53 } },
              { to: 'end' },
            ],
          },
        ],
      }),
    /safe range/,
  );
});
