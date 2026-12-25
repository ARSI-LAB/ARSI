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
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  command,
  git,
  observeReviewStart,
} from '../../.github/review/process.mjs';
import { review } from '../../.github/review/review.mjs';

test('both CLI modes validate model options before accessing the repository', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'arsi-review-cli-'));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 3 }));
  await git(cwd, ['init', '--template=', '--initial-branch=master']);
  const worker = join(cwd, '.github/review/worker.mjs');
  await mkdir(dirname(worker), { recursive: true });
  await writeFile(
    worker,
    'export function run({mode, model, reasoningEffort}) { console.log(JSON.stringify({mode, model, reasoningEffort})); }',
  );
  await git(cwd, ['add', '.']);
  await git(cwd, [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'Trusted worker fixture',
  ]);
  await git(cwd, [
    'remote',
    'add',
    'origin',
    'git@github.com:fixture/fixture.git',
  ]);
  const cli = fileURLToPath(
    new URL('../../.github/review/cli.mjs', import.meta.url),
  );
  // The CLI fetches from the local fixture through Git's SSH transport.
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_SSH_COMMAND: "sh -c 'exec git upload-pack .'",
    GIT_SSH_VARIANT: 'ssh',
    GIT_TERMINAL_PROMPT: '0',
  };
  const launch = (...args) =>
    command(process.execPath, [cli, ...args], { cwd, env });
  const help = await launch('--help');
  for (const mode of ['local', 'worker']) {
    assert.match(
      help,
      new RegExp('review:' + mode + '.*--model.*--reasoning-effort'),
    );
    const args = mode === 'worker' ? [mode, '--once'] : [mode];
    assert.deepEqual(
      JSON.parse(
        await launch(
          ...args,
          '--model',
          'A9.0_test-1',
          '--reasoning-effort',
          'test-1',
        ),
      ),
      { mode, model: 'A9.0_test-1', reasoningEffort: 'test-1' },
    );
    await assert.rejects(
      launch(mode, '--model', 'bad/name'),
      /Invalid --model/,
    );
    await assert.rejects(
      launch(mode, '--reasoning-effort', 'bad"level'),
      /Invalid --reasoning-effort/,
    );
  }
  await assert.rejects(launch('local', '--once'), /Invalid review options/);
  for (const [flag, value] of [
    ['--model', ''],
    ['--model', 'a'.repeat(65)],
    ['--reasoning-effort', ''],
    ['--reasoning-effort', 'a'.repeat(33)],
  ]) {
    await assert.rejects(
      launch('worker', flag + '=' + value),
      new RegExp('Invalid ' + flag),
    );
  }
});

test('the reviewer submits through MCP and the separate verifier uses structured output', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'arsi-review-codex-'));
  t.after(() => rm(temp, { recursive: true, force: true, maxRetries: 3 }));
  const exe = join(
    temp,
    process.platform === 'win32'
      ? 'node_modules/@openai/codex/bin/codex.js'
      : 'codex',
  );
  await mkdir(dirname(exe), { recursive: true });
  await writeFile(
    exe,
    `#!/usr/bin/env node
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, 'utf8');
fs.appendFileSync('calls.jsonl', JSON.stringify({ args, prompt }) + '\\n');
const setting = (name) => JSON.parse(args.find((arg) => arg.startsWith(name + '=')).slice(name.length + 1));
if (args.includes('--output-schema')) {
  fs.copyFileSync('verifier.json', args[args.indexOf('--output-last-message') + 1]);
} else if (!fs.existsSync('early-exit')) {
  const serverArgs = setting('mcp_servers.review_submission.args');
  const review = JSON.parse(fs.readFileSync('first.json', 'utf8'));
  const requests = [
    ['initialize', { protocolVersion: '2025-11-25' }],
    ['tools/call', { name: 'report_finding', arguments: review.findings[0] }],
    ['tools/call', { name: 'dispose_open_thread', arguments: review.threads[0] }],
    ['tools/call', { name: 'finish_review' }],
  ];
  const server = spawnSync(setting('mcp_servers.review_submission.command'), serverArgs, {
    cwd: setting('mcp_servers.review_submission.cwd'),
    encoding: 'utf8',
    input: requests.map(([method, params], id) => JSON.stringify({ jsonrpc: '2.0', id, method, params })).join('\\n') + '\\n',
  });
  if (server.status !== 0) throw new Error(server.stderr || server.error);
  for (const line of server.stdout.trim().split('\\n')) {
    const { result, error } = JSON.parse(line);
    if (error || result.isError) throw new Error(line);
  }
}
`,
    { mode: 0o755 },
  );
  const previousPath = process.env.PATH;
  process.env.PATH = temp + delimiter + previousPath;
  t.after(() => {
    process.env.PATH = previousPath;
  });
  const finding = {
    finding_id: 'fixture',
    bug_class: 'fixture-class',
    severity: 'Important',
    category: 'functional',
    file: 'a',
    side: 'RIGHT',
    line: 1,
    problem: 'p',
    impact: 'i',
    recommendation: 'r',
    evidence: 'e',
    remediation: 'r',
    acceptance: 'a',
  };
  const action = {
    thread_id: 'open-fixture',
    disposition: 'open',
    evidence: 'Pending evidence.',
  };
  await writeFile(
    join(temp, 'first.json'),
    JSON.stringify({ findings: [finding], threads: [action] }),
  );
  await writeFile(
    join(temp, 'verifier.json'),
    JSON.stringify({
      decisions: [
        {
          finding_id: 'fixture',
          verdict: 'confirm',
          evidence: 'fixture evidence',
        },
      ],
    }),
  );
  const snapshot = {
    temp,
    worktree: temp,
    emptyGhConfig: temp,
    changedLines: 751,
    findingLimit: 4,
    schema: JSON.parse(
      await readFile(
        new URL('../../.github/review/finding.schema.json', import.meta.url),
        'utf8',
      ),
    ),
    anchors: new Map([['a', { LEFT: [], RIGHT: [[1, 1]] }]]),
    prompt: 'Trusted strategy fixture',
  };
  const input = { rules: [], issues: [], threads: [{ id: action.thread_id }] };
  for (const options of [
    {},
    { model: 'fixture-v2', reasoningEffort: 'test-1' },
  ]) {
    await writeFile(join(temp, 'calls.jsonl'), '');
    const result = await review(snapshot, input, options);
    assert.deepEqual(result.findings, [
      { ...finding, evidence: 'fixture evidence' },
    ]);
    assert.deepEqual(result.threads, [action]);
    const calls = (await readFile(join(temp, 'calls.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(calls.length, 2);
    const [first, verifier] = calls;
    assert.ok(
      first.args.includes('mcp_servers.review_submission.required=true'),
    );
    assert.ok(
      first.args.includes(
        'mcp_servers.review_submission.default_tools_approval_mode="approve"',
      ),
    );
    assert.ok(!first.args.includes('--output-schema'));
    assert.ok(!first.args.includes('--output-last-message'));
    const mcpArgs = 'mcp_servers.review_submission.args=';
    const serverArgs = JSON.parse(
      first.args.find((arg) => arg.startsWith(mcpArgs)).slice(mcpArgs.length),
    );
    const prepared = JSON.parse(await readFile(serverArgs.at(-3), 'utf8'));
    assert.equal(prepared.changedLines, 751);
    assert.equal(prepared.findingLimit, 4);
    assert.match(
      first.prompt,
      /751 text lines.*at most 4 functional findings and at most 4 usability findings/,
    );
    assert.match(
      first.prompt,
      /finish_review[\s\S]*Trusted strategy fixture[\s\S]*<untrusted-data-/,
    );
    assert.ok(verifier.args.includes('--output-schema'));
    assert.ok(
      !verifier.args.some((arg) =>
        arg.startsWith('mcp_servers.review_submission.'),
      ),
    );
    assert.doesNotMatch(verifier.prompt, /Trusted strategy fixture/);
    for (const { args } of calls) {
      assert.ok(args.includes('--ignore-user-config'));
      assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
      if (process.platform === 'win32')
        assert.ok(args.includes('windows.sandbox="unelevated"'));
      assert.ok(
        args.some(
          (arg) =>
            arg.startsWith('developer_instructions=') &&
            arg.includes('untrusted-data'),
        ),
      );
      assert.deepEqual(
        args.flatMap((arg, i) => (arg === '-m' ? [args[i + 1]] : [])),
        options.model ? [options.model] : [],
      );
      assert.deepEqual(
        args.flatMap((arg, i) =>
          arg === '-c' && args[i + 1].startsWith('model_reasoning_effort=')
            ? [args[i + 1]]
            : [],
        ),
        options.reasoningEffort ? ['model_reasoning_effort="test-1"'] : [],
      );
    }
  }
  await writeFile(join(temp, 'early-exit'), '');
  await assert.rejects(
    review(snapshot, input),
    /Missing review submission.*finish_review/,
  );
});

test(
  'only the first model item starts a review, even across JSONL chunk boundaries',
  { timeout: 5000 },
  async (t) => {
    const stdout = new PassThrough();
    t.after(() => stdout.destroy());
    const first = Promise.withResolvers();
    let calls = 0;
    const observing = observeReviewStart(
      stdout,
      new AbortController().signal,
      () => {
        calls++;
        first.resolve();
      },
    );
    stdout.write(
      'diagnostic\n{"type":"thread.started"}\r\n{"type":"turn.started"}\n',
    );
    stdout.write(
      '{"type":"item.completed","item":{"type":"error","message":"agent_message"}}\n',
    );
    stdout.write('{"type":"item.st');
    await setImmediate();
    assert.equal(calls, 0);

    stdout.write('arted","item":{"type":"command_execution"}}\r\n');
    await first.promise;
    stdout.end('{"type":"item.completed","item":{"type":"agent_message"}}\n');
    await observing;
    assert.equal(calls, 1);
  },
);

test('process startup failures do not notify and notification failures propagate before cleanup', async () => {
  const launch = (source, onStarted) =>
    command(process.execPath, ['-e', source], {
      timeout: 10000,
      consumeStdout: (stdout, signal) =>
        observeReviewStart(stdout, signal, onStarted),
    });
  let calls = 0;
  await assert.rejects(
    launch(
      "console.log(JSON.stringify({type:'turn.failed',error:{message:'quota exceeded'}}));process.exitCode=1",
      () => calls++,
    ),
    /quota exceeded/,
  );
  assert.equal(calls, 0);

  const first = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finish = launch(
    "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message'}}))",
    async () => {
      first.resolve();
      await release.promise;
      throw new Error('review no longer eligible');
    },
  );
  const rejected = assert.rejects(finish, /review no longer eligible/);
  await first.promise;
  await setImmediate();
  release.resolve();
  await rejected;
});

test(
  'review preserves the original failure only when the denied process group is gone',
  { skip: process.platform === 'win32' },
  async (t) => {
    const denied = Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    const original = new Error('quota exceeded');
    const kill = process.kill;
    for (const state of ['gone', 'live', 'denied']) {
      const signalGroup = t.mock.method(process, 'kill', (pid, signal) => {
        if (pid >= 0) return kill(pid, signal);
        if (signal !== 0 || state === 'denied') throw denied;
        if (state === 'live') return true;
        throw Object.assign(new Error('group gone'), { code: 'ESRCH' });
      });
      // Fail before the short-lived child can emit its exit event.
      await assert.rejects(
        command(process.execPath, ['-e', ''], {
          async consumeStdout(stdout) {
            stdout.resume();
            throw original;
          },
        }),
        (error) => error === (state === 'gone' ? original : denied),
        state,
      );
      signalGroup.mock.restore();
    }
  },
);
