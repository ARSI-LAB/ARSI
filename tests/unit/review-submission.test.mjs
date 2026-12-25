// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { command } from '../../.github/review/process.mjs';

const source = new URL('../../.github/review/', import.meta.url);
const schema = JSON.parse(
  await readFile(new URL('finding.schema.json', source), 'utf8'),
);

test('submission MCP validates drafts and retries a failed staging write', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'arsi-review-submission-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const context = join(dir, 'context.json');
  const state = join(dir, 'state.json');
  const staging = join(dir, 'state.json.staging');
  const failFirstWrite = join(dir, 'fail-first-write.mjs');
  await writeFile(
    failFirstWrite,
    `
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
const [, , , statePath, stagingPath] = process.argv;
const writeFile = fs.writeFile;
let first = true;
fs.writeFile = async (path, text, options) => {
  assert.equal(path, stagingPath);
  if (first) {
    first = false;
    await writeFile(path, '{', options);
    throw new Error('Simulated partial staging write');
  }
  await assert.rejects(fs.access(statePath), { code: 'ENOENT' });
  assert.equal(await fs.readFile(stagingPath, 'utf8'), '{');
  return writeFile(path, text, options);
};
syncBuiltinESMExports();
`,
  );
  const prepared = JSON.stringify({
    schema,
    anchors: [['diff.ts', { LEFT: [[3, 4]], RIGHT: [[2, 5]] }]],
    open: ['thread-one', 'thread-two'],
    changedLines: 751,
    findingLimit: 4,
  });
  await writeFile(context, prepared);
  const finding = {
    finding_id: 'wrong-value',
    bug_class: 'wrong-output',
    file: 'diff.ts',
    side: 'RIGHT',
    line: 5,
    severity: 'Important',
    category: 'functional',
    problem: 'Returns the input.',
    impact: 'The caller receives the wrong value.',
    recommendation: 'Apply the documented transform.',
    evidence: 'The function returns the argument unchanged.',
    remediation: 'Return the transformed value.',
    acceptance: 'Verify that input 2 is transformed to 4.',
  };
  const corrected = { ...finding, side: 'LEFT', line: 4 };
  const advisory = {
    ...finding,
    finding_id: 'nit',
    severity: 'Nit',
    category: 'usability',
    line: 12,
  };
  const functional = ['f1', 'f2', 'f3'].map((finding_id) => ({
    ...finding,
    finding_id,
  }));
  const usability = ['u1', 'u2', 'u3'].map((finding_id) => ({
    ...advisory,
    finding_id,
  }));
  const reclassified = { ...functional[0], category: 'usability' };
  const replacement = { ...finding, finding_id: 'replacement' };
  const open = {
    thread_id: 'thread-one',
    disposition: 'open',
    evidence: 'The author is still investigating.',
  };
  const accepted = {
    ...open,
    disposition: 'accepted',
    evidence: 'The author identified the caller that handles the case.',
  };
  const fixed = { ...open, thread_id: 'thread-two', disposition: 'fixed' };
  const report = (fields, error) => [
    'report_finding',
    { ...finding, ...fields },
    error,
  ];
  const calls = [
    ['finish_review', {}, /thread-one, thread-two/],
    report({ finding_id: 'Wrong_Value' }, /finding_id must match/),
    report({ bug_class: 'wrong--output' }, /bug_class must match/),
    report({ problem: '  \n' }, /problem must contain non-whitespace text/),
    report({ evidence: 'x'.repeat(4001) }, /evidence must be at most 4000/),
    report({ remediation: [] }, /remediation must be a string/),
    report({ line: 1.5 }, /line must be an integer/),
    report({ side: 'right' }, /side must be one of LEFT, RIGHT/),
    report({ severity: 'Critical' }, /severity must be one of/),
    report({ category: undefined }, /Missing category/),
    report(
      { category: 'other' },
      /category must be one of functional, usability/,
    ),
    report({ file: 'other.ts' }, /file must match an exact path/),
    report({ side: 'LEFT', line: 2 }, /line 2 is outside the LEFT diff hunks/),
    report({ line: 6 }, /line 6 is outside the RIGHT diff hunks/),
    report({ output: state }, /Unexpected field output/),
    report({}),
    report({}, /Duplicate finding_id/),
    ['retract_finding', { finding_id: finding.finding_id }],
    report(corrected),
    report(advisory),
    ...functional.map((f) => report(f)),
    report(replacement, /functional=4, usability=1, limit=4.*retract_finding/),
    ...usability.slice(0, 2).map((f) => report(f)),
    report(
      { ...usability[2], file: 'untouched.ts' },
      /file must match an exact path/,
    ),
    report(usability[2]),
    report(reclassified, /Duplicate finding_id/),
    ['retract_finding', { finding_id: reclassified.finding_id }],
    report(reclassified, /functional=3, usability=4, limit=4.*retract_finding/),
    ['retract_finding', { finding_id: advisory.finding_id }],
    report(reclassified),
    report(replacement),
    [
      'dispose_open_thread',
      { ...open, thread_id: 'external' },
      /not an open AI thread/,
    ],
    [
      'dispose_open_thread',
      { ...open, disposition: 'closed' },
      /disposition must be one of/,
    ],
    [
      'dispose_open_thread',
      { ...open, evidence: '\t' },
      /evidence must contain non-whitespace text/,
    ],
    ['dispose_open_thread', open],
    ['finish_review', {}, /thread-two/],
    ['dispose_open_thread', accepted],
    ['dispose_open_thread', fixed],
    ['finish_review', {}, /Simulated partial staging write/],
    ['finish_review', {}],
    report({ finding_id: 'late-finding' }, /Review already finalized/),
    ['finish_review', {}],
  ];
  const requests = [
    { id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { method: 'notifications/initialized' },
    { id: 1, method: 'tools/list' },
    ...calls.map(([name, args], index) => ({
      id: index + 2,
      method: 'tools/call',
      params: { name, arguments: args },
    })),
  ];
  const stdout = await command(
    process.execPath,
    [
      '--import',
      pathToFileURL(failFirstWrite).href,
      fileURLToPath(new URL('submission-mcp.mjs', source)),
      context,
      state,
      staging,
    ],
    {
      input:
        requests
          .map((request) => JSON.stringify({ jsonrpc: '2.0', ...request }))
          .join('\n') + '\n',
      timeout: 10_000,
    },
  );
  const [initialized, listed, ...responses] = stdout
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.equal(initialized.result.protocolVersion, '2025-06-18');
  assert.equal(listed.id, 1);
  assert.deepEqual(
    listed.result.tools.map((tool) => tool.name),
    [
      'report_finding',
      'retract_finding',
      'dispose_open_thread',
      'finish_review',
    ],
  );
  assert.deepEqual(
    listed.result.tools[0].inputSchema,
    schema.properties.findings.items,
  );
  assert.match(listed.result.tools[0].description, /751 text lines.*up to 4/);
  assert.deepEqual(
    listed.result.tools[2].inputSchema,
    schema.properties.threads.items,
  );
  assert.equal(responses.length, calls.length);
  for (const [index, [name, , error]] of calls.entries()) {
    const { result } = responses[index];
    assert.equal(
      result.isError,
      Boolean(error),
      name + ': ' + result.content[0].text,
    );
    if (error) assert.match(result.content[0].text, error);
  }
  assert.deepEqual(JSON.parse(await readFile(state, 'utf8')), {
    findings: [
      corrected,
      ...functional.slice(1),
      ...usability,
      reclassified,
      replacement,
    ],
    threads: [accepted, fixed],
  });
  await assert.rejects(readFile(staging), { code: 'ENOENT' });
  assert.equal(await readFile(context, 'utf8'), prepared);
});
