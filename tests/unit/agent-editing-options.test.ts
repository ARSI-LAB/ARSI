import test from 'node:test';
import assert from 'node:assert/strict';
import type { RuntimeContext } from '../../src/contracts/index.js';
import { validate } from '../../src/shared/schema.js';
import { configSchema } from '../../src/plugins/proposer-agent/schema.js';
import { projectTraces } from '../../src/plugins/shared/agent-editing/trace-search/execution-index.js';
import { proposalContext } from '../../src/plugins/shared/agent-editing/manifest/context.js';
import { validateDelivery } from '../../src/plugins/shared/agent-editing/manifest/delivery.js';
import { aggregateRuns } from '../../src/plugins/shared/agent-editing/trace-search/training.js';

test('standard Proposer features are opt-in and declare their dependencies', () => {
  const check = (editing: object, evidenceView = 'execution') =>
    validate(
      configSchema,
      { prompt: './prompt.md', editing, evidenceView },
      'editing',
    );
  check({ traceSearch: true });
  check({ manifest: true });
  check({ manifest: true, rollback: true });
  check({ manifest: true }, 'training-summary');
  for (const options of [
    { rollback: true },
    { manifest: false, rollback: true },
    { history: true },
    { requireEvidence: true },
    { traceSearch: 'yes' },
    { ahe: true },
  ]) {
    assert.throws(() => check(options), /editing/);
  }
  assert.throws(
    () => check({ traceSearch: true }, 'training-summary'),
    /editing/,
  );
});

const baseInput = {
  parent: 'child',
  goal: 'Improve transfer',
  evidenceRefs: [],
};
function file(path: string, text: string) {
  return { path, base64: Buffer.from(text).toString('base64'), mode: 0o644 };
}
function fixture() {
  const artifacts = new Map<string, unknown>([
    [
      'tree',
      { kind: 'file-tree', files: [file('workflow.yml', 'workflow: {}')] },
    ],
    ['diff', { parentCandidateRef: 'base', candidateRef: 'child' }],
  ]);
  const reads: string[] = [];
  const context = {
    signal: new AbortController().signal,
    experimentId: 'test',
    async readCandidate(ref: string) {
      reads.push(ref);
      return {
        ref,
        experimentId: 'test',
        artifactRef: 'tree',
        parentRef: ref === 'child' ? 'base' : null,
      };
    },
    async readMeasurement(ref: string) {
      reads.push(ref);
      return {
        experimentId: 'test',
        ref,
        candidateRef: ref === 'm0' ? 'base' : 'child',
        itemsRef: 'items',
      };
    },
    async readEvidence([ref]: string[]) {
      return {
        measurements: [{ measurementRef: ref, entries: [] }],
        files: {},
      };
    },
    async applicationMetadata() {
      return {
        target: {
          schemaVersion: 'rsi.target/v1',
          id: 'native',
          entries: [
            {
              kind: 'file',
              path: 'workflow.yml',
              component: 'workflow',
              description: 'Workflow',
              changes: ['modify'],
            },
          ],
        },
      };
    },
    async application(input: { action: string }) {
      assert.equal(input.action, 'validate');
    },
    artifacts: {
      async readJson(ref: string) {
        reads.push(ref);
        return artifacts.get(ref);
      },
      async putJson(value: unknown) {
        artifacts.set('created', value);
        return 'created';
      },
    },
  } as unknown as RuntimeContext;
  return { artifacts, context, reads };
}
test('trace search alone does not require history or publish grading data for execution', async () => {
  const { context } = fixture();
  const project = await projectTraces(
    context,
    { parent: baseInput.parent, evidenceRefs: ['m1'] },
    { scores: false, taskIds: ['train'] },
  );
  assert.equal(
    JSON.parse(project.files['context/execution/index.jsonl']!).taskId,
    'train',
  );
  assert.ok(project.files['tools/trace.mjs']);
  assert.equal(project.files['tools/changes.mjs'], undefined);
  assert.equal(project.files['context/training.json'], undefined);
  assert.equal(project.files['delivery/change-manifest.json'], undefined);
});
test('trace search with scores omits targeting statistics without a manifest', async () => {
  const { context, artifacts } = fixture();
  artifacts.set('items', { items: [] });
  const project = await projectTraces(
    context,
    { parent: baseInput.parent, evidenceRefs: ['m1'] },
    { scores: true, taskIds: ['train'] },
  );
  const task = JSON.parse(project.files['context/training.json']!).tasks[0];
  assert.equal(task.status, 'unknown');
  assert.equal(task.score, null);
  assert.ok(!('targetedRounds' in task));
  assert.ok(!('scoreHistory' in task));
});
test('a standalone manifest accepts native workflow edits and checks the Target without traces or history', async () => {
  const { context, artifacts } = fixture();
  const proposal = await proposalContext(context, baseInput, {}, false);
  assert.equal(proposal.files['tools/changes.mjs'], undefined);
  assert.equal(proposal.files['tools/trace.mjs'], undefined);
  const submit = (componentLayer: string) => {
    const changes = [
      {
        changeId: 'graph',
        files: ['workflow.yml'],
        description: 'Add a review step',
        componentLayer,
        action: 'modify',
        rationale: 'The output needs a second pass',
        whyThisComponent: 'A workflow edge controls execution order',
        expectedBehavior: 'Run a review step',
        expectedOutcome: 'Identify incomplete output',
      },
    ];
    artifacts.set('submission', {
      kind: 'file-tree',
      files: [
        file('candidate/workflow.yml', 'workflow: {review: true}'),
        file('change-manifest.json', JSON.stringify({ changes })),
      ],
    });
    return validateDelivery(context, 'submission', proposal);
  };
  await assert.rejects(() => submit('hook'), /component layer/);
  const delivery = await submit('workflow');
  assert.equal(delivery?.manifest.changes[0]?.changeId, 'graph');
});

test('manifest history reads each candidate and measurement once and rejects mismatched artifacts', async () => {
  const { context, artifacts, reads } = fixture();
  const record = {
    experimentId: 'test',
    parentCandidateRef: 'base',
    candidateRef: 'child',
    diffRef: 'diff',
    patchSetRef: 'patches',
    parentMeasurementRefs: ['m0'],
    previousManifestRef: null,
  };
  artifacts.set('items', { items: [] });
  const change = {
    changeId: 'review',
    action: 'modify',
    files: ['workflow.yml'],
    componentLayer: 'workflow',
    description: 'Add review',
    rationale: 'Missing feedback',
    whyThisComponent: 'Review the workflow output',
    expectedBehavior: 'Run review',
    expectedOutcome: 'Find missing fields',
    targetTasks: ['train'],
    patternIds: [],
    componentIds: [],
    riskTasks: [],
  };
  const manifest = {
    ...record,
    round: 1,
    changes: [change],
    patterns: [],
    responses: [],
  };
  artifacts.set('manifest', manifest);
  artifacts.set('patches', {
    undo: [],
    edits: [
      {
        changeId: change.changeId,
        path: change.files[0],
        beforeStart: 0,
        afterStart: 0,
        before: ['old'],
        after: ['new'],
        beforeMode: 420,
        afterMode: 420,
      },
    ],
  });
  const input = {
    ...baseInput,
    evidenceRefs: ['m1'],
    observations: {
      previousManifestRef: 'manifest',
      round: 2,
      trainTaskIds: ['train'],
    },
  };
  const load = () =>
    proposalContext(
      context,
      input,
      { rollback: true, traceSearch: true },
      true,
    );
  const { files, dirs } = await load();
  for (const ref of [
    'child',
    'base',
    'diff',
    'manifest',
    'patches',
    'm0',
    'm1',
  ])
    assert.equal(reads.filter((value) => value === ref).length, 1, ref);
  assert.equal(dirs['context/history/H0/candidate'], 'tree');
  assert.equal(dirs['context/history/H1/candidate'], 'tree');
  assert.equal(
    JSON.parse(files['context/training.json']!).tasks[0].targetedRounds,
    1,
  );
  assert.deepEqual(
    JSON.parse(files['context/history/H1/manifest.json']!).changes,
    [change],
  );
  for (const [mismatch, error] of [
    [{ round: 3 }, /manifest round/],
    [{ candidateRef: 'other' }, /lineage/],
    [{ parentCandidateRef: 'other' }, /lineage/],
    [{ experimentId: 'other' }, /lineage/],
    [{ previousManifestRef: 'manifest' }, /Cyclic manifest history/],
    [{ parentMeasurementRefs: ['m1'] }, /another candidate/],
    [{ patchSetRef: null }, /Missing rollback patches/],
  ] as const) {
    artifacts.set('manifest', { ...manifest, ...mismatch });
    await assert.rejects(load, error);
  }
  artifacts.set('manifest', manifest);
  artifacts.set('diff', { parentCandidateRef: 'other', candidateRef: 'child' });
  await assert.rejects(load, /diff/);
});

test('comparable continuous scores survive a missing whole-task verdict', () => {
  const rows = aggregateRuns(
    [0, 0.8].map((score, i) => ({
      ref: String(i),
      tasks: [
        {
          taskId: 'one',
          passed: null,
          comparisonKey: null,
          grade: {
            score,
            scoreKey: 'same',
            failedCheckIds: null,
            checksComplete: false,
          },
        },
      ],
    })),
    ['one'],
  );
  assert.equal(rows[0]?.meanScore, 0.4);
  assert.equal(rows[0]?.key, null);
  assert.equal(rows[0]?.valid, 0);
});
