import assert from 'node:assert/strict';
import test from 'node:test';
import {
  changeManifestSchema,
  type EditChange,
  type EditCitation,
} from '../../src/contracts/index.js';
import { validate } from '../../src/shared/schema.js';
import { validateDelivery } from '../../src/plugins/shared/agent-editing/manifest/delivery.js';
import {
  verifyCitation,
  type ExecutionSet,
  executionFiles,
} from '../../src/plugins/shared/agent-editing/trace-search/execution-index.js';
const edit: EditChange = {
  changeId: 'verify',
  action: 'modify',
  description: 'Read back a file',
  whyThisComponent: 'Cross-tool instruction',
  rationale: 'Write was not verified',
  expectedBehavior: 'Open output file',
  expectedOutcome: 'Correct missing totals',
  componentLayer: 'prompt',
  componentIds: [],
  files: ['prompt.md'],

  targetTasks: ['train'],
  riskTasks: [],
  patternIds: ['p'],
};
test('manifests require targets, justification and both predictions', () => {
  const check = (changes: unknown[]) =>
    validate(
      changeManifestSchema,
      { changes, patterns: [], responses: [] },
      'manifest',
    );
  assert.throws(() => check([]), /manifest/);
  assert.throws(
    () =>
      validate(
        changeManifestSchema,
        {
          changes: [edit],
          patterns: [],
          responses: [],
          stopReason: 'stop',
        },
        'manifest',
      ),
    /manifest/,
  );
  for (const change of [
    edit,
    { ...edit, action: 'add' },
    { ...edit, action: 'revert', revertsChangeId: 'old' },
  ]) {
    check([change]);
    for (const field of [
      'rationale',
      'expectedBehavior',
      'expectedOutcome',
      'whyThisComponent',
    ]) {
      assert.throws(() => check([{ ...change, [field]: '  ' }]), /manifest/);
      assert.throws(
        () =>
          check([
            Object.fromEntries(
              Object.entries(change).filter(([k]) => k !== field),
            ),
          ]),
        /manifest/,
      );
    }
  }
  assert.throws(() =>
    validate(
      changeManifestSchema,
      { changes: [], patterns: [], responses: [], diagnosisRequest: {} },
      'manifest',
    ),
  );
  const { componentIds, riskTasks, ...compact } = edit;
  check([compact]);
  assert.throws(() => check([{ ...edit, location: 'end' }]), /manifest/);
  const { targetTasks, ...withoutTargets } = edit;
  assert.throws(
    () => check([{ ...withoutTargets, expectedFixes: targetTasks }]),
    /manifest/,
  );
});
const cite: EditCitation = {
  taskId: 'train',
  attemptId: 'try1',
  rollout: 1,
  path: 'trajectory.jsonl',
  startLine: 2,
  endLine: 2,
  quote: 'opened file',
  callId: 'c1',
};
const set: ExecutionSet = {
  round: 0,
  refs: ['m'],
  traces: [
    {
      taskId: 'train',
      attemptId: 'try1',
      measurementRef: 'm',
      audit: {
        available: false,
        truncated: false,
        malformed: 0,
        components: [],
      },
      files: {
        'trajectory.jsonl': {
          sourceArtifactRef: 'src',
          sourcePointer: null,
          sourceIntegrity: 'complete',
          sourceTruncated: false,
          redacted: false,
          inspection: 'text',
          toolResult: null,
          text:
            '\n' +
            JSON.stringify({
              type: 'tool_result',
              data: {
                callId: 'c1',
                text: 'x'.repeat(2550) + ' opened file',
              },
            }),
        },
      },
    },
  ],
};
test('direct trace files preserve source lines and invocation identity', () => {
  const files = executionFiles(set);
  const row = JSON.parse(files['context/execution/index.jsonl']!);
  assert.deepEqual(row, {
    taskId: 'train',
    round: 0,
    rollout: 1,
    attemptId: 'try1',
    dir: 'context/execution/t0001/H0/r0001/a0001',
  });
  assert.equal(files[row.dir + '/events.jsonl'], undefined);
  const long = files[row.dir + '/trajectory.jsonl']!;
  assert.equal(long, set.traces[0]!.files['trajectory.jsonl']!.text);
  assert.equal(long.split('\n').length, 2);
  assert.throws(
    () => verifyCitation({ ...set, round: 1 }, { ...cite, round: 0 }),
    /round/,
  );
  assert.equal(verifyCitation(set, cite).sourceArtifactRef, 'src');
  const unlinked = structuredClone(set);
  const path = 'tool-outputs/unlinked.txt';
  unlinked.traces[0]!.files[path] =
    unlinked.traces[0]!.files['trajectory.jsonl']!;
  assert.throws(
    () => verifyCitation(unlinked, { ...cite, path }),
    /unavailable/,
  );
  for (const invalid of [
    { taskId: 'val' },
    { attemptId: 'other' },
    { rollout: 2 },
    { callId: 'fake' },
    { startLine: 1 },
    { endLine: 3 },
    { quote: 'fabricated' },
  ])
    assert.throws(() => verifyCitation(set, { ...cite, ...invalid }));
});
test('a third attempt on the same layer is allowed with verified current evidence', async () => {
  type Delivery = Parameters<typeof validateDelivery>;
  const prior = [1, 2].map((round) => {
    const changeId = 'previous-' + round;
    return {
      round,
      parentCandidateRef: 'H' + (round - 1),
      candidateRef: 'H' + round,
      diffRef: 'diff',
      patchSetRef: 'patches',
      manifest: {
        changes: [{ ...edit, changeId }],
        patterns: [],
        responses: [],
      },
    };
  });
  const manifest = {
    changes: [{ ...edit, targetTasks: ['t0001'] }],
    patterns: [
      {
        patternId: 'p',
        trigger: 'Write output',
        observedFailure: 'Missing totals',
        citations: [{ ...cite, round: 2 }],
        counterEvidence: [],
      },
    ],
    responses: [],
  };
  const file = (path: string, value: string) => ({
    path,
    mode: 420,
    base64: Buffer.from(value).toString('base64'),
  });
  const ctx = {
    artifacts: {
      readJson: async () => ({
        kind: 'file-tree',
        files: [
          file('change-manifest.json', JSON.stringify(manifest)),
          file('candidate/prompt.md', 'Read files.\nVerify outputs.\n'),
        ],
      }),
      putJson: async () => 'next',
    },
    signal: new AbortController().signal,
    application: async () => ({}),
  } as unknown as Delivery[0];
  const proposal = {
    target: {
      entries: [{ path: 'prompt.md', kind: 'file', component: 'prompt' }],
    },
    past: prior,
    input: { trainTaskIds: ['train', 'other'] },
    parent: { artifactRef: 'before' },
    active: new Map(),
    priorPatterns: new Map(),
    base: new Map([['prompt.md', file('prompt.md', 'Read files.\n')]]),
    traces: { set: { ...set, round: 2 }, earlier: new Map() },
  } as unknown as Delivery[2];
  const submit = () => validateDelivery(ctx, 'candidate', proposal);
  const support = manifest.patterns[0]!.citations;
  support[0]!.taskId = 't0001';
  const result = await submit();
  assert.ok(result);
  assert.equal(result.manifest.patterns[0]!.citations[0]!.taskId, 'train');
  support.push({ ...cite, round: 2 });
  await assert.rejects(submit(), /unique|duplicate/i);
  support.pop();
  support[0]!.attemptId = 'wrong';
  await assert.rejects(submit(), /patterns\[0\]\.citations\[0\].*attemptId/);
  support[0]!.attemptId = cite.attemptId;
  assert.deepEqual(result.manifest.changes[0]!.targetTasks, ['train']);
  manifest.patterns[0]!.citations[0]!.quote = 'invented quote';
  await assert.rejects(submit(), /quote|citation/i);
});
