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

test('the first and verifier Codex processes receive the requested overrides and preserve CLI defaults', async (t) => {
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
const args = process.argv.slice(2);
const schema = args[args.indexOf('--output-schema') + 1];
fs.appendFileSync('calls.jsonl', JSON.stringify(args) + '\\n');
fs.copyFileSync(schema.endsWith('verification.schema.json') ? 'verifier.json' : 'first.json', args[args.indexOf('--output-last-message') + 1]);
process.stdin.resume();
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
    severity: 'Important',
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
  await writeFile(
    join(temp, 'first.json'),
    JSON.stringify({ findings: [finding], threads: [] }),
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
    schemaFile: join(temp, 'first.schema.json'),
    schema: {},
    anchors: new Map([['a', { RIGHT: [[1, 1]] }]]),
  };
  const input = { rules: [], issues: [], threads: [] };
  for (const options of [
    {},
    { model: 'fixture-v2', reasoningEffort: 'test-1' },
  ]) {
    await writeFile(join(temp, 'calls.jsonl'), '');
    await review(snapshot, input, options);
    const calls = (await readFile(join(temp, 'calls.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(calls.length, 2);
    for (const args of calls) {
      assert.ok(args.includes('--ignore-user-config'));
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
