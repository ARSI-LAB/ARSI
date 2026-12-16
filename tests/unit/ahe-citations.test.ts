import assert from 'node:assert/strict';
import test from 'node:test';
import { trainingTraces } from '../../src/plugins/shared/agent-editing/trace-search/evidence.js';
import { verifyCitation } from '../../src/plugins/shared/agent-editing/trace-search/execution-index.js';
import type { RuntimeContext } from '../../src/contracts/index.js';
test('execution projection preserves complete sanitized lines, attachments and audit events', async () => {
  const files = {
    a: [
      JSON.stringify({ event: 'loaded', componentId: 'one' }),
      JSON.stringify({ event: 'triggered', componentId: 'one' }),
      JSON.stringify({ event: 'error_fallback_allow', componentId: 'one' }),
      ...['allow', 'modify', 'completed'].map((event) =>
        JSON.stringify({ event, componentId: 'one' }),
      ),
      'broken',
      JSON.stringify({
        event: 'deny',
        componentId: 'one',
        callId: 'edit-slide',
      }),
      JSON.stringify({ event: 'audit_truncated' }),
    ].join('\n'),
    b: [
      JSON.stringify({
        type: 'tool_result',
        seq: 20,
        data: {
          callId: 'read-workbook',
          result: 'Workbook preview',
          truncated: true,
          originalBytes: 9904,
          storedBytes: 9904,
          resultRef: 'agent/tool-outputs/workbook-archive.txt',
        },
      }),
      JSON.stringify({ type: 'thinking', text: 'private thought' }),
      JSON.stringify({
        type: 'text',
        text:
          'start ' +
          'x'.repeat(2250) +
          ' cropped middle ' +
          'y'.repeat(2250) +
          ' end',
        thinking: 'private thought',
      }),
      JSON.stringify({
        type: 'tool_call',
        seq: 84,
        data: { callId: 'edit-slide', input: 'M-407 and DEC-044' },
      }),
      JSON.stringify({ type: 'text', text: 'later output '.repeat(400) }),
    ].join('\n'),
    c: 'M-407 and DEC-044\nBusiness fee 0.715%',
    d: 'Update the specified slide object in place.',
  };
  const entries = [
    {
      itemId: 'task/1',
      attemptId: 'i',
      kind: 'trajectory',
      files: [
        { path: 'a', source: { path: 'runtime-events.jsonl' } },
        {
          path: 'b',
          source: {
            path: 'trajectory.jsonl',
            artifactRef: 'trace',
            pointer: '/files/0',
          },
        },
        { path: 'c', source: { path: 'tool-outputs/workbook-archive.txt' } },
      ],
    },
    {
      itemId: 'task/1',
      attemptId: 'i',
      kind: 'trajectory',
      files: [{ path: 'd', source: { pointer: '' } }],
    },
    {
      itemId: 'task/1',
      attemptId: 'i',
      kind: 'delivery',
      files: [
        {
          inspection: 'uninspected',
          source: { path: 'updated.pptx' },
          sizeBytes: 4048,
        },
      ],
    },
  ];
  const ctx = {
    signal: new AbortController().signal,
    async readEvidence(refs: string[], opts: unknown) {
      assert.deepEqual(refs, ['train']);
      assert.deepEqual(opts, { format: 'files', view: 'execution' });
      return {
        measurements: [
          {
            measurementRef: 'train',
            entries,
            items: [
              { id: 'task/1', evaluation: { checks: ['private grade'] } },
            ],
          },
        ],
        files,
      };
    },
  } as unknown as RuntimeContext;
  const traces = await trainingTraces(ctx, ['train'], ['task/1', 'task/2']);
  const cite = (path: string, line: number, quote: string) =>
    verifyCitation(
      { traces, round: 0, refs: ['train'] },
      {
        taskId: 'task/1',
        attemptId: 'i',
        rollout: 1,
        path,
        startLine: line,
        endLine: line,
        quote,
      },
    );
  const a = traces[0]!;
  assert.equal(a.audit.components[0]!.triggered, 1);
  assert.equal(a.audit.components[0]!.loaded, 1);
  assert.equal(a.audit.components[0]!.error_fallback, 1);
  for (const event of ['allow', 'deny', 'modify', 'completed'] as const)
    assert.equal(a.audit.components[0]![event], 1);
  assert.equal(a.audit.malformed, 1);
  assert.equal(a.audit.truncated, true);
  const audit = a.files['runtime-events.jsonl']!;
  assert.ok(audit.sourceTruncated);
  assert.equal(cite('runtime-events.jsonl', 8, '"deny"').callId, 'edit-slide');
  const timeline = a.files['trajectory.jsonl']!;
  assert.equal(timeline.sourceTruncated, false);
  assert.doesNotMatch(
    JSON.stringify(a),
    /private thought|private grade|\[truncated\]/,
  );
  const preview = JSON.parse(timeline.text!.split('\n')[0]!).data;
  assert.equal(preview.truncated, true);
  assert.equal(preview.originalBytes, 9904);
  const archived = cite('trajectory.jsonl', 1, 'Workbook preview');
  assert.equal(archived.seq, 20);
  assert.equal(archived.sourcePointer, '/files/0');
  const attachment = cite(
    'tool-outputs/workbook-archive.txt',
    1,
    'M-407 and DEC-044',
  );
  assert.equal(attachment.callId, archived.callId);
  assert.equal(attachment.seq, 20);
  assert.equal(a.files[attachment.path]!.text, files.c);
  assert.equal(a.files['instruction.md']!.text, files.d);
  assert.equal(a.files['delivery/updated.pptx']!.inspection, 'uninspected');
  assert.equal(cite('trajectory.jsonl', 4, 'M-407 and DEC-044').seq, 84);
  assert.doesNotThrow(() => cite('trajectory.jsonl', 3, 'cropped middle'));
  assert.throws(() => cite('trajectory.jsonl', 1, 'M-407'), /Quote must match/);
  assert.equal(traces[1]!.audit.available, false);
});
