import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { RuntimeContext } from '../../src/contracts/index.js';
import {
  executions,
  executionFiles,
  verifyCitation,
} from '../../src/plugins/shared/agent-editing/trace-search/execution-index.js';

test('trace helper follows recorded calls, preserves source lines and disambiguates history', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'arsi-trace-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const timeline = [
    {
      type: 'tool_call',
      seq: 10,
      data: {
        tool: 'bash',
        callId: 'read',
        input: { command: 'read table' },
        truncated: true,
      },
    },
    { type: 'thinking', text: 'private thought' },
    { type: 'tool_call', seq: 11, data: { tool: 'write', callId: 'write' } },
    {
      type: 'tool_result',
      seq: 12,
      data: {
        callId: 'write',
        result: 'preview',
        truncated: true,
        resultRef: 'tool-outputs/missing.txt',
      },
    },
    {
      type: 'tool_result',
      seq: 13,
      data: {
        callId: 'read',
        status: 'completed',
        result: 'preview',
        truncated: true,
        resultRef: 'agent/tool-outputs/a.txt',
      },
    },
  ]
    .map((row) => JSON.stringify(row))
    .join('\n');
  const ctx = {
    signal: new AbortController().signal,
    async readEvidence([ref]: string[], options: unknown) {
      assert.deepEqual(options, { view: 'execution', format: 'files' });
      return {
        files: {
          input: 'Compare rows',
          trace: timeline,
          output: 'Header\n' + ref + ' detail\nMore detail',
          unlinked: 'unlinked',
          final: 'Wrote the report',
          private: 'hidden answer',
        },
        measurements: [
          {
            measurementRef: ref,
            entries: ['first', 'second'].flatMap((attemptId) =>
              [
                {
                  kind: 'trajectory',
                  files: [{ path: 'input', source: { pointer: '' } }],
                },
                {
                  kind: 'trajectory',
                  files: [
                    { path: 'trace', source: { path: 'trajectory.jsonl' } },
                    { path: 'output', source: { path: 'tool-outputs/a.txt' } },
                    {
                      path: 'unlinked',
                      source: { path: 'tool-outputs/unlinked.txt' },
                    },
                  ],
                },
                {
                  kind: 'final-text',
                  files: [{ path: 'final', source: { pointer: '' } }],
                },
                {
                  kind: 'verifier',
                  files: [{ path: 'private', source: { pointer: '' } }],
                },
              ].map((entry) => ({ ...entry, attemptId, itemId: 'train/a' })),
            ),
          },
        ],
      };
    },
  } as unknown as RuntimeContext;
  const previous = await executions(ctx, ['old'], ['train/a'], 0);
  const current = await executions(ctx, ['new', 'repeat'], ['train/a'], 1);
  const files = executionFiles(current, 'context/execution', [previous]);
  assert.doesNotMatch(
    Object.values(files).join('\n'),
    /private thought|hidden answer/,
  );
  for (const [name, text] of Object.entries(files)) {
    const path = join(cwd, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  await cp(
    'src/plugins/shared/agent-editing/trace-search/trace.mjs',
    join(cwd, 'tools/trace.mjs'),
  );
  const cli = (...args: string[]) =>
    execFileSync(process.execPath, ['tools/trace.mjs', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  const filter = ['--rollout', '1', '--attempt', 'first'];
  const row = JSON.parse(cli('task', 't0001', ...filter));
  assert.equal(row.round, 1);
  assert.equal(files[row.dir + '/instruction.md'], 'Compare rows');
  assert.equal(files[row.dir + '/final-answer.md'], 'Wrote the report');
  assert.equal(files[row.dir + '/trajectory.jsonl']!.split('\n')[1], '');
  assert.equal(
    files[row.dir + '/tool-outputs/000013.txt'],
    'Header\nnew detail\nMore detail',
  );
  assert.equal(JSON.parse(files[row.sources]!).truncatedInputs[0].seq, 10);
  const { steps } = JSON.parse(cli('steps', 'train/a', ...filter));
  assert.equal(steps[0].tool, 'bash');
  assert.equal(steps[0].resultLine, 5);
  assert.match(
    cli('show', 't0001', '--seq', '10', ...filter),
    /new detail\nMore detail/,
  );
  assert.match(cli('show', 't0001', '--seq', '11', ...filter), /unavailable/);
  assert.throws(() => cli('show', 't0001', '--seq', '10'), /filter with/);
  assert.throws(
    () => cli('show', 't0001', '--file', '../../outside', ...filter),
    /source/,
  );
  assert.equal(cli('search', 'unlinked'), '');
  assert.match(
    cli('search', 'old detail', '--round', '0', ...filter),
    /000013\.txt/,
  );
  assert.equal(
    cli('compare', 't0001', '--from', '0', '--to', '1', ...filter)
      .trim()
      .split('\n').length,
    2,
  );
  const cite = JSON.parse(
    cli('cite', 't0001', '--seq', '13', '--lines', '2-3', ...filter),
  );
  assert.equal(cite.path, 'tool-outputs/a.txt');
  assert.equal(verifyCitation(current, cite).callId, 'read');
  const answer = JSON.parse(
    cli(
      'cite',
      't0001',
      '--file',
      'final-answer.md',
      '--lines',
      '1',
      ...filter,
    ),
  );
  assert.equal(verifyCitation(current, answer).path, 'final-text.txt');
  assert.equal(
    verifyCitation(current, { ...answer, path: 'final-answer.md' }).path,
    'final-text.txt',
  );
  assert.equal(
    verifyCitation(current, { ...cite, path: 'tool-outputs/000013.txt' }).path,
    'tool-outputs/a.txt',
  );
  const old = JSON.parse(
    cli(
      'cite',
      't0001',
      '--round',
      '0',
      '--seq',
      '10',
      '--quote',
      'read table',
      ...filter,
    ),
  );
  assert.equal(verifyCitation(previous, old).seq, 10);
  assert.throws(() => verifyCitation(current, old), /round/);
  await writeFile(join(cwd, row.dir, 'tool-outputs/000013.txt'), 'invented');
  const forged = JSON.parse(
    cli('cite', 't0001', '--seq', '13', '--lines', '1', ...filter),
  );
  assert.throws(() => verifyCitation(current, forged), /Quote/);
});
