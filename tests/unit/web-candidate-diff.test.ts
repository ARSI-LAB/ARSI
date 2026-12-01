import test from 'node:test';
import assert from 'node:assert/strict';
import {
  changedLines,
  diffLinesForChange,
  loadCandidateDiff,
} from '../../web/features/experiments/candidate-diff.js';

test('text diff preserves additions, deletions, replacement context and line numbers', () => {
  const lines = changedLines('header\nold\ntail', 'header\nnew\ntail');
  assert.deepEqual(
    lines.map((line) => [line.kind, line.text, line.before, line.after]),
    [
      ['context', 'header', 1, 1],
      ['removed', 'old', 2, null],
      ['added', 'new', null, 2],
      ['context', 'tail', 3, 3],
    ],
  );
  assert.deepEqual(
    changedLines(null, 'added').map((line) => line.kind),
    ['added'],
  );
  assert.deepEqual(
    changedLines('removed', null).map((line) => line.kind),
    ['removed'],
  );
  assert.deepEqual(changedLines('same', 'same'), []);
});
test('a later newline edit preserves unchanged lines after a replacement', () => {
  const lines = changedLines('before\nold\nkeep\n}', 'before\nnew\nkeep\n}\n');
  assert.deepEqual(
    lines.map(({ kind, text }) => [kind, text]),
    [
      ['context', 'before'],
      ['removed', 'old'],
      ['added', 'new'],
      ['context', 'keep'],
      ['context', '}'],
    ],
  );
});
test('line endings do not add a phantom row, but a real blank line is visible', () => {
  assert.deepEqual(changedLines('end', 'end\r\n'), []);
  assert.deepEqual(
    changedLines('end\n', 'end\n\n').filter((line) => line.kind === 'added'),
    [{ kind: 'added', text: '', before: null, after: 2 }],
  );
});

test('comparison notices do not suppress visible diff lines', () => {
  const lines = diffLinesForChange({
    path: 'tuning.json',
    kind: 'modified',
    before: '{\n  "max_num_seqs": 16\n}\n',
    after:
      '{\n  "max_num_seqs": 16,\n  "workloadOverrides": {\n    "concurrency": 5\n  }\n}\n',
    reason: 'Some values are redacted. JSON object keys are sorted.',
  });
  assert.equal(
    lines.some(
      (line) => line.kind === 'added' && line.text.includes('"concurrency": 5'),
    ),
    true,
  );
});

test('tuning JSON ignores key order while showing safe changes beside redactions', async (t) => {
  const files: Record<string, Record<string, string>> = {
    'json-parent': {
      'tuning.json':
        '{"tokenizer_mode":"[REDACTED]","max_num_seqs":16,"data_parallel_size":1}',
    },
    'json-current': {
      'tuning.json':
        '{\r\n  "data_parallel_size": 1,\r\n  "tokenizer_mode": "[REDACTED]",\r\n  "max_num_seqs": 16,\r\n  "speculative_config": {"num_speculative_tokens": 1, "method": "qwen3_5_mtp"}\r\n}\r\n',
    },
  };
  const digests: Record<string, string> = {
    'json-parent': 'parent-raw-digest',
    'json-current': 'current-raw-digest',
  };
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(String(input), 'http://localhost');
    const ref = decodeURIComponent(url.pathname.split('/').at(-1)!);
    const path = url.searchParams.get('path');
    const entries = Object.entries(files[ref]!).map(([name, text]) => ({
      path: name,
      bytes: text.length,
      digest: digests[ref],
    }));
    return new Response(
      JSON.stringify({
        ref,
        kind: 'file-tree',
        files: { items: entries, total: entries.length, nextOffset: null },
        content: path ? { text: files[ref]![path], truncated: false } : null,
        unavailable: null,
      }),
    );
  });

  const result = await loadCandidateDiff(
    'json-experiment',
    'json-parent',
    'json-current',
    new AbortController().signal,
  );
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0]!.kind, 'modified');
  assert.match(result.changes[0]!.reason!, /redacted/iu);
  assert.match(result.changes[0]!.reason!, /keys are sorted/iu);
  const lines = changedLines(
    result.changes[0]!.before,
    result.changes[0]!.after,
  );
  assert.equal(
    lines.some(
      (line) =>
        line.kind === 'removed' && line.text.includes('data_parallel_size'),
    ),
    false,
  );
  assert.equal(
    lines.some(
      (line) =>
        line.kind === 'added' && line.text.includes('speculative_config'),
    ),
    true,
  );
});

test('tuning JSON reports changes hidden entirely by redaction', async (t) => {
  const text =
    '{"max_num_seqs":16,"tokenizer_mode":"[REDACTED]","data_parallel_size":1}';
  const files: Record<string, Record<string, string>> = {
    'redacted-parent': { 'tuning.json': text },
    'redacted-current': { 'tuning.json': text.replaceAll('\n', '\r\n') },
  };
  const digests: Record<string, string> = {
    'redacted-parent': 'parent-private-digest',
    'redacted-current': 'current-private-digest',
  };
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(String(input), 'http://localhost');
    const ref = decodeURIComponent(url.pathname.split('/').at(-1)!);
    const path = url.searchParams.get('path');
    const entries = Object.entries(files[ref]!).map(([name, value]) => ({
      path: name,
      bytes: value.length,
      digest: digests[ref],
    }));
    return new Response(
      JSON.stringify({
        ref,
        kind: 'file-tree',
        files: { items: entries, total: entries.length, nextOffset: null },
        content: path ? { text: files[ref]![path], truncated: false } : null,
        unavailable: null,
      }),
    );
  });

  const result = await loadCandidateDiff(
    'redacted-experiment',
    'redacted-parent',
    'redacted-current',
    new AbortController().signal,
  );
  assert.equal(result.changes.length, 1);
  assert.equal(result.changes[0]!.kind, 'unavailable');
  assert.match(result.changes[0]!.reason!, /Only redacted values differ/iu);
});

test('snapshot comparison uses GET only, detects equal-size edits, and never treats restricted or truncated text as unchanged', async (t) => {
  const files: Record<string, Record<string, string>> = {
    parent: {
      'edit.txt': 'old',
      'same.txt': 'same',
      'remove.txt': 'deleted',
      'secret.txt': 'hidden',
      'large.txt': 'prefix',
    },
    current: {
      'edit.txt': 'new',
      'same.txt': 'same',
      'add.txt': 'added',
      'secret.txt': 'hidden',
      'large.txt': 'prefix',
    },
  };
  const methods: string[] = [];
  const requestedPaths: (string | null)[] = [];
  let useDigests = false;
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      methods.push(init?.method ?? '');
      const url = new URL(String(input), 'http://localhost');
      const ref = decodeURIComponent(url.pathname.split('/').at(-1)!);
      const entries = Object.entries(files[ref]!).map(([path, text]) => ({
        path,
        bytes: text.length,
        ...(useDigests && ['same.txt', 'edit.txt'].includes(path)
          ? { digest: text }
          : {}),
      }));
      const path = url.searchParams.get('path');
      requestedPaths.push(path);
      return new Response(
        JSON.stringify({
          ref,
          kind: 'file-tree',
          files: { items: entries, total: entries.length, nextOffset: null },
          content: path
            ? { text: files[ref]![path], truncated: path === 'large.txt' }
            : null,
          unavailable:
            path === 'secret.txt'
              ? 'Sensitive file content is restricted.'
              : null,
        }),
      );
    },
  );
  const result = await loadCandidateDiff(
    'experiment',
    'parent',
    'current',
    new AbortController().signal,
  );
  assert.equal(result.unchanged, 1);
  assert.deepEqual(
    result.changes.map((change) => [change.path, change.kind]),
    [
      ['add.txt', 'added'],
      ['edit.txt', 'modified'],
      ['large.txt', 'unavailable'],
      ['remove.txt', 'removed'],
      ['secret.txt', 'unavailable'],
    ],
  );
  assert.ok(methods.every((method) => method === 'GET'));
  useDigests = true;
  requestedPaths.length = 0;
  const optimized = await loadCandidateDiff(
    'experiment-digests',
    'parent',
    'current',
    new AbortController().signal,
  );
  assert.deepEqual(optimized, result);
  assert.equal(requestedPaths.includes('same.txt'), false);
  assert.equal(requestedPaths.filter((path) => path === 'edit.txt').length, 2);
  requestedPaths.length = 0;
  const scoped = await loadCandidateDiff(
    'experiment-digests',
    'parent',
    'current',
    new AbortController().signal,
    'edit.',
  );
  assert.equal(
    requestedPaths.length,
    0,
    'reuse indexes and previews across scopes',
  );
  assert.equal(scoped.total, 1);
  assert.deepEqual(
    scoped.changes.map((change) => change.path),
    ['edit.txt'],
  );
  assert.ok(
    requestedPaths.every((path) => path === null || path === 'edit.txt'),
  );
  await loadCandidateDiff(
    'experiment-digests',
    'parent',
    'current',
    new AbortController().signal,
    '',
    true,
  );
  assert.ok(
    requestedPaths.length > 0,
    'explicit refresh bypasses snapshot caches',
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    loadCandidateDiff('experiment', 'parent', 'current', controller.signal),
    { name: 'AbortError' },
  );
});

test('JSON candidate diffs normalize formatting and key order', async (t) => {
  const files: Record<string, Record<string, string>> = {
    parent: {
      'tuning.json': '{"b":2,"a":{"nested":1}}',
    },
    current: {
      'tuning.json': '{\n  "a": {"nested": 1},\n  "b": 3\n}',
    },
  };
  t.mock.method(globalThis, 'fetch', async (input: string | URL) => {
    const url = new URL(String(input), 'http://localhost');
    const ref = decodeURIComponent(url.pathname.split('/').at(-1)!);
    const entries = Object.entries(files[ref]!).map(([path, text]) => ({
      path,
      bytes: text.length,
      digest: text,
    }));
    const path = url.searchParams.get('path');
    return new Response(
      JSON.stringify({
        ref,
        kind: 'file-tree',
        files: { items: entries, total: entries.length, nextOffset: null },
        content: path ? { text: files[ref]![path], truncated: false } : null,
        unavailable: null,
      }),
    );
  });
  const result = await loadCandidateDiff(
    'experiment-json',
    'parent',
    'current',
    new AbortController().signal,
  );
  assert.deepEqual(
    result.changes.map((change) => change.path),
    ['tuning.json'],
  );
  const lines = changedLines(
    result.changes[0]!.before,
    result.changes[0]!.after,
  );
  assert.deepEqual(
    lines.map((line) => [line.kind, line.text]),
    [
      ['context', '  "a": {'],
      ['context', '    "nested": 1'],
      ['context', '  },'],
      ['removed', '  "b": 2'],
      ['added', '  "b": 3'],
      ['context', '}'],
    ],
  );
});

test('JSON diffs do not shift unchanged keys after an inserted key', async () => {
  const before = '{\n  "a": 1,\n  "b": 2\n}';
  const after = '{\n  "a0": 0,\n  "a": 1,\n  "b": 3\n}';
  const lines = changedLines(before, after);
  assert.deepEqual(
    lines.map((line) => [line.kind, line.text]),
    [
      ['context', '{'],
      ['added', '  "a0": 0,'],
      ['context', '  "a": 1,'],
      ['removed', '  "b": 2'],
      ['added', '  "b": 3'],
      ['context', '}'],
    ],
  );
});
