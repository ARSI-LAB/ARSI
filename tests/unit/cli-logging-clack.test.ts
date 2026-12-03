import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { getLogger, withContext } from '@logtape/logtape';
import stringWidth from 'string-width';
import {
  cliLogger,
  configureCliLogging,
  formatTerminalLine,
  parseLogLevels,
  type RunningTask,
  runtimeLogger,
} from '../../src/entries/cli/logging/index.js';
import { renderBanner } from '../../src/entries/cli/ui/banner.js';
import {
  parseShellLine,
  splitCommandLine,
} from '../../src/entries/cli/ui/shell-parser.js';
import {
  createTaskSpinner,
  formatTokenPanel,
  type TokenPanel,
} from '../../src/entries/cli/ui/task-runner.js';
import type { TokenBudgetProgress } from '../../src/shared/task-progress.js';
import { TerminalRenderer } from '../../src/entries/cli/ui/terminal-renderer.js';
import { reportTaskProgress } from '../../src/shared/task-progress.js';

test('log levels use the most specific category and quiet still permits logging to a file', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-clack-logs-'));
  const logFile = join(root, 'cli.log');
  const terminal: string[] = [];
  const logging = configureCliLogging(false, (text) => terminal.push(text));
  t.after(() => logging.dispose());
  t.after(() => rm(root, { recursive: true, force: true }));
  const logLevel = parseLogLevels('cli.runtime=trace', parseLogLevels('warn'));
  await logging.run({ logLevel, logFile }, () =>
    withContext({ command: 'list' }, async () => {
      await Promise.resolve();
      cliLogger.info('hidden');
      runtimeLogger.trace('opening details');
    }),
  );
  await logging.run({ logLevel, logFile, quiet: true }, async () => {
    runtimeLogger.debug('file only');
    cliLogger.error('visible error');
  });
  assert.match(terminal.join(''), /TRACE.*\[list\].*opening details/);
  assert.match(terminal.join(''), /ERROR.*visible error/);
  assert.doesNotMatch(terminal.join(''), /hidden|file only/);
  const saved = await readFile(logFile, 'utf8');
  assert.match(saved, /file only/);
  assert.doesNotMatch(saved, /hidden/);
});

test('banner shows version and environment, and shell syntax preserves quoted arguments', () => {
  const banner = renderBanner({
    version: '1.2.3',
    workspace: 'test workspace',
    level: 'info',
  });
  assert.match(banner, /ARSI 1\.2\.3.*Node v\d+/);
  assert.match(banner, /Workspace test workspace/);
  assert.match(banner, /Log level info/);
  assert.deepEqual(
    splitCommandLine(
      String.raw`run "C:\My Recipes\test.yaml" --id 'test run' --plugin-dir ""`,
    ),
    [
      'run',
      'C:\\My Recipes\\test.yaml',
      '--id',
      'test run',
      '--plugin-dir',
      '',
    ],
  );
  assert.deepEqual(parseShellLine('arsi help reflection'), {
    kind: 'builtin',
    name: 'help',
    args: ['reflection'],
  });
  assert.deepEqual(parseShellLine('catalog'), {
    kind: 'command',
    argv: ['catalog'],
  });
  assert.throws(
    () => parseShellLine('run "unfinished'),
    /Unclosed double quote/,
  );
  assert.deepEqual(
    splitCommandLine(
      '"C:\\My Data\\\\" "\\\\wsl.localhost\\Ubuntu\\home\\ARSI\\\\" "/mnt/d/My Data/"',
    ),
    [
      'C:\\My Data\\',
      '\\\\wsl.localhost\\Ubuntu\\home\\ARSI\\',
      '/mnt/d/My Data/',
    ],
  );
  assert.deepEqual(splitCommandLine('"one\\"two"'), ['one"two']);
});

test('the banner places the README flame beside text when color and width are available', () => {
  const options = {
    version: '1.2.3',
    workspace: 'test workspace',
    level: 'info',
    color: true,
  };
  const wide = renderBanner({ ...options, columns: 80 });
  assert.match(wide, /\x1b\[38;5;202(?:;|m)[^\n]*[▀▄█]/);
  assert.match(stripVTControlCharacters(wide), /[▀▄█][^\n]*ARSI 1\.2\.3/);
  for (const banner of [
    renderBanner({ ...options, columns: 30 }),
    renderBanner({ ...options, color: false }),
  ]) {
    assert.match(banner, /Workspace test workspace/);
    assert.doesNotMatch(banner, /[▀▄█]/);
  }
});

test('the same reason is retained for independent calls and deduplicated along a parent chain', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'arsi-cli-error-chains-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const logFile = join(workspace, 'errors.log');
  const terminal: string[] = [];
  const logging = configureCliLogging(true, (text) => terminal.push(text));
  t.after(() => logging.dispose());
  const reason = 'same failure reason';
  await logging.run(
    { logFile },
    async () => {
      runtimeLogger.debug('parent started', {
        callId: 'parent',
        parentCallId: 'root',
      });
      runtimeLogger.debug('wrapper started', {
        callId: 'wrapper',
        parentCallId: 'parent',
      });
      runtimeLogger.error('child failed', {
        callId: 'child',
        parentCallId: 'wrapper',
        error: reason,
      });
      runtimeLogger.error('parent failed', {
        callId: 'parent',
        parentCallId: 'root',
        error: reason,
      });
      runtimeLogger.error('independent failed', {
        callId: 'independent',
        parentCallId: 'root',
        error: reason,
      });
    },
    { command: 'run' },
  );
  assert.match(terminal.join(''), /child failed: same failure reason/);
  assert.match(terminal.join(''), /independent failed: same failure reason/);
  assert.doesNotMatch(terminal.join(''), /parent failed: same failure reason/);
  assert.equal((await readFile(logFile, 'utf8')).split(reason).length - 1, 2);
});

test('Ora follows live calls and prints Cargo records during foreground work', async (t) => {
  const logging = configureCliLogging(true);
  t.after(() => logging.dispose());
  let output = '';
  const frames: string[] = [];
  const terminal = Object.assign(
    new Writable({
      write(buffer: Buffer, _encoding, done) {
        const text = buffer.toString();
        output += text;
        if (text.includes('Running '))
          frames.push(stripVTControlCharacters(text));
        done();
      },
    }),
    {
      isTTY: true as const,
      columns: 100,
      rows: 30,
      cursorTo: () => true,
      clearLine: () => true,
      moveCursor: () => true,
    },
  );
  t.after(() => {
    terminal.destroy();
  });
  const spinner = createTaskSpinner(terminal);
  const restore = logging.takeTerminal(
    (record, mode) =>
      terminal.write(formatTerminalLine(record, mode, terminal)),
    (task) => spinner.update(task),
  );
  const activeTask = { id: 'test', label: 'evaluator (baseline)' };
  try {
    await logging.run(
      { noLogFile: true },
      async () => {
        runtimeLogger.debug('Opening runtime');
        runtimeLogger.debug('Running {label}', { ...activeTask, activeTask });
        cliLogger.warn('Transient network error');
        terminal.columns = 58;
        terminal.emit('resize');
        reportTaskProgress(
          runtimeLogger,
          activeTask.id,
          '检查中\n' + '界🌐'.repeat(30),
        );
        cliLogger.info('evaluator · 1/2 task-a completed', {
          stage: 'Progress',
        });
        runtimeLogger.info('{label} 0.0s', {
          label: activeTask.label,
          stage: 'Completed',
          activeTask: { ...activeTask, done: true },
        });
      },
      { command: 'run' },
    );
  } finally {
    spinner.dispose();
    restore();
  }
  const plain = stripVTControlCharacters(output);
  assert.match(plain, /Running evaluator \(baseline\) · \d+\.\ds/);
  assert.match(plain, / {3}Warning Transient network error/);
  assert.match(plain, / {2}Progress evaluator · 1\/2 task-a completed/);
  const updated = frames.find((frame) => frame.includes('检查中'));
  assert.ok(updated);
  assert.match(
    updated,
    /Running evaluator \(baseline\) · 检查中 .*… · \d+\.\ds$/u,
  );
  assert.ok(stringWidth(updated) < terminal.columns);
  assert.equal(output.match(/\x1b\[\?25l/g)?.length, 1);
  assert.match(plain, / Completed evaluator \(baseline\) 0\.0s/);
  assert.doesNotMatch(plain, /Opening runtime|Executing/);
});

type DisplayMessage =
  | { text: string }
  | { task: RunningTask | null; tokens?: TokenPanel };

function rendererChannel(t: TestContext) {
  const child = new ChildProcess();
  const batches: DisplayMessage[][] = [];
  const send = t.mock.fn(
    (batch: DisplayMessage[], sent: (error: Error | null) => void) => {
      batches.push(batch);
      sent(null);
      return false;
    },
  );
  const disconnect = t.mock.fn(() => {
    Object.assign(child, { connected: false });
    child.emit('disconnect');
    child.emit('exit', 0, null);
  });
  Object.assign(child, { connected: true, send, disconnect });
  const acknowledge = () => child.emit('message', 'terminal-written');
  return { child, batches, send, disconnect, acknowledge };
}

test('renderer sends one batch until the terminal ACK, coalesces tasks, and keeps errors and summaries', async (t) => {
  const { child, batches, acknowledge, disconnect } = rendererChannel(t);
  const renderer = new TerminalRenderer(child);
  renderer.write('stderr', 'in flight');
  for (const label of ['old task', 'current task'])
    renderer.setTask({ label, startedAt: 0 });
  assert.equal(batches.length, 1);
  acknowledge();
  assert.deepEqual(batches[1], [
    { task: { label: 'current task', detail: '', startedAt: 0 } },
  ]);

  renderer.setTask({ label: 'stale progress', startedAt: 0 });
  renderer.write('stderr', 'keep this error', true);
  for (let i = 0; i < 200; i++) renderer.write('stderr', 'line ' + i);
  renderer.write('stderr', 'keep this summary', true);
  assert.equal(batches.length, 2);

  const finished = renderer.finish();
  for (let i = 0; i < 9; i++) acknowledge();
  await finished;
  assert.equal(disconnect.mock.callCount(), 1);
  assert.ok(batches.every((batch) => batch.length <= 16));
  const pending = batches.slice(2).flat();
  assert.equal(pending.length, 128);
  assert.deepEqual(pending[0], { stream: 'stderr', text: 'keep this error' });
  assert.deepEqual(pending.at(-1), {
    stream: 'stderr',
    text: 'keep this summary',
  });
  assert.ok(pending.every((message) => 'text' in message));
});

test('renderer coalesces token snapshots and fits the table to terminal width', async (t) => {
  const { child, batches, acknowledge } = rendererChannel(t);
  const renderer = new TerminalRenderer(child);
  renderer.write('stderr', 'in flight');
  const task = { label: 'Proposing', startedAt: 0 };
  const progress = (totalTokens: number): TokenBudgetProgress => {
    const components = { proposer: { totalTokens, unreportedRequests: 0 } };
    return {
      totalTokens,
      limit: 20,
      unreportedRequests: 0,
      components,
      round: { components, iteration: { loopPath: 'steps/search', index: 1 } },
    };
  };
  renderer.setTask(task, progress(8));
  renderer.setTask(task, progress(12));
  assert.equal(batches.length, 1);
  acknowledge();
  assert.equal(batches[1]?.length, 1);
  const message = batches[1]?.[0];
  assert.ok(message && 'task' in message && message.tokens);
  const table = formatTokenPanel(message.tokens, 58, 12);
  assert.match(table, /Tokens 12 \/ 20/);
  assert.match(table, /Policy search #2/);
  assert.match(table, /proposer +12 +12/);
  assert.ok(table.split('\n').every((line) => stringWidth(line) <= 58));
  const narrow = formatTokenPanel(message.tokens, 25, 12);
  assert.match(narrow, /^Tokens 12 \/ 20/);
  assert.ok(!narrow.includes('\n') && stringWidth(narrow) <= 25);
  const finished = renderer.finish();
  acknowledge();
  await finished;
});

test('short token tables group hidden components into Other', () => {
  const panel: TokenPanel = {
    used: 21,
    roundLabel: 'search #1',
    unreportedRequests: 0,
    rows: [
      { name: 'proposer', round: 2, total: 5 },
      { name: 'reviewer', round: 3, total: 7 },
      { name: 'Other', round: 4, total: 9 },
    ],
  };
  const short = formatTokenPanel(panel, 58, 6).split('\n');
  assert.equal(short.length, 6);
  assert.match(short[3]!, /^proposer +2 +5$/);
  assert.match(short[4]!, /^Other +7 +16$/);
  assert.match(short[5]!, /^Total +9 +21$/);
  const shortest = formatTokenPanel(panel, 58, 5).split('\n');
  assert.equal(shortest.length, 5);
  assert.match(shortest[3]!, /^Other +9 +21$/);
});

test('Token progress is ephemeral and round summaries go only to the file', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'arsi-token-log-'));
  const logFile = join(directory, 'experiment.log');
  const terminal: string[] = [];
  const updates: (number | undefined)[] = [];
  const logging = configureCliLogging(true);
  t.after(() => logging.dispose());
  t.after(() => rm(directory, { recursive: true, force: true }));
  const restore = logging.takeTerminal(
    (record, mode) => terminal.push(formatTerminalLine(record, mode)),
    (_task, tokens) => updates.push(tokens?.totalTokens),
  );
  t.after(restore);
  const managerLogger = getLogger(['arsi', 'runtime', 'manager']);
  await logging.run(
    { logFile },
    async () => {
      managerLogger.debug('Token budget progress', {
        progressOnly: true,
        tokenProgress: {
          totalTokens: 12,
          limit: 20,
          unreportedRequests: 0,
          components: { proposer: { totalTokens: 12, unreportedRequests: 0 } },
        },
      });
      managerLogger.info('Tokens · steps/search/iteration-0 · totalTokens=12', {
        fileOnly: true,
      });
      managerLogger.info('totalTokens=12 tokenBudget=20 tokensRemaining=8', {
        stage: 'Usage',
        tokenComponents: 'proposer=12',
      });
    },
    { command: 'run', experimentId: 'tokens' },
  );
  assert.deepEqual(updates, [12, undefined]);
  const file = await readFile(logFile, 'utf8');
  assert.match(file, /Tokens · steps\/search\/iteration-0 · totalTokens=12/);
  assert.match(file, /tokensRemaining=8 · component tokens · proposer=12/);
  assert.doesNotMatch(file, /Token budget progress/);
  assert.match(terminal.join(''), /totalTokens=12 tokenBudget=20/);
  assert.doesNotMatch(terminal.join(''), /iteration-0|component tokens/);
});

test('renderer caps UTF-8 backlog and clips only the terminal copy of oversized text', async (t) => {
  const { child, batches, acknowledge } = rendererChannel(t);
  const renderer = new TerminalRenderer(child);
  renderer.write('stderr', 'in flight');
  const wide = '界'.repeat(16000);
  for (let i = 0; i < 5; i++) renderer.write('stderr', wide + i);
  acknowledge();
  assert.deepEqual(batches[1], [
    { stream: 'stderr', text: wide + 3 },
    { stream: 'stderr', text: wide + 4 },
  ]);

  const large = '🌐'.repeat(40000);
  renderer.write('stdout', large, true);
  acknowledge();
  const message = batches[2]?.[0];
  assert.ok(message && 'text' in message);
  assert.ok(Buffer.byteLength(message.text) <= 128 * 1024);
  assert.match(message.text, /^(?:🌐)+…\n$/u);
  const finished = renderer.finish();
  acknowledge();
  await finished;
});

test('renderer drops output after an IPC send failure', async (t) => {
  const { child, send, disconnect } = rendererChannel(t);
  send.mock.mockImplementation((_batch, sent) => {
    sent(new Error('IPC closed'));
    return false;
  });
  const renderer = new TerminalRenderer(child);
  renderer.write('stderr', 'IPC failed');
  renderer.write('stderr', 'another error', true);
  await renderer.finish();
  assert.equal(send.mock.callCount(), 1);
  assert.equal(disconnect.mock.callCount(), 1);
});

test('renderer kills a stalled child when the finish deadline expires', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { child, disconnect } = rendererChannel(t);
  const kill = t.mock.method(child, 'kill', (signal: NodeJS.Signals) => {
    child.emit('exit', null, signal);
    return true;
  });
  const renderer = new TerminalRenderer(child);
  renderer.write('stderr', 'blocked terminal write');
  const finished = renderer.finish();
  t.mock.timers.tick(499);
  assert.equal(kill.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await finished;
  assert.equal(kill.mock.callCount(), 1);
  assert.deepEqual(kill.mock.calls[0].arguments, ['SIGKILL']);
  assert.equal(disconnect.mock.callCount(), 0);
});

test('Cargo announces real parent calls lazily and labels interleaved child output', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'arsi-call-tree-'));
  const logFile = join(workspace, 'run.log');
  const terminal: string[] = [];
  const logging = configureCliLogging(true, (line) => terminal.push(line));
  t.after(() => logging.dispose());
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const start = (id: string, label: string, parentId = 'root') => {
    const fields = { callId: id, parentCallId: parentId, label };
    const activeTask = { id, label, parentId };
    runtimeLogger.debug('Running {label}', { ...fields, activeTask });
    return { ...fields, activeTask: { ...activeTask, done: true } };
  };
  await logging.run(
    { logFile },
    async () => {
      runtimeLogger.info('{label} 0.0s', {
        ...start('init', 'initialize'),
        stage: 'Completed',
      });
      const proposer = start('p', 'proposer (propose)');
      const memory = start('m', 'memoryUpdater (remember)');
      const acquire = start('q', 'acquire', 'p');
      runtimeLogger.info('{label} 0.4s', {
        ...acquire,
        stage: 'Completed',
        applicationAction: 'acquire',
        durationMs: 400,
      });
      assert.doesNotMatch(terminal.join(''), /Running proposer|acquire/);
      const agent = start('pa', 'agent', 'p');
      runtimeLogger.info('{label} 2.0s', { ...agent, stage: 'Completed' });
      const memoryAgent = start('ma', 'agent', 'm');
      runtimeLogger.info('{label} 1.0s', {
        ...memoryAgent,
        stage: 'Completed',
      });
      const commit = start('pc', 'application.commit', 'p');
      runtimeLogger.info('{label} 0.1s', { ...commit, stage: 'Completed' });
      const release = start('mr', 'release', 'm');
      runtimeLogger.info('{label} 0.5s', {
        ...release,
        stage: 'Completed',
        applicationAction: 'release',
        durationMs: 500,
      });
      runtimeLogger.info('{label} 2.2s', { ...proposer, stage: 'Completed' });
      runtimeLogger.info('{label} 1.5s', { ...memory, stage: 'Completed' });
    },
    { command: 'run' },
  );
  const output = stripVTControlCharacters(terminal.join(''));
  assert.match(
    output,
    /Completed initialize 0\.0s\n[^\n]*Running proposer \(propose\)\n {11}├─ agent 2\.0s/,
  );
  assert.match(
    output,
    /Running memoryUpdater \(remember\)\n {11}├─ agent 1\.0s\n {11}proposer \(propose\)\n {11}├─ application\.commit 0\.1s\n {11}memoryUpdater \(remember\)\n {11}├─ release 0\.5s/,
  );
  assert.match(
    output,
    /Completed proposer \(propose\) 2\.2s\n Completed memoryUpdater/,
  );
  assert.doesNotMatch(output, /Running initialize|acquire/);
  assert.match(await readFile(logFile, 'utf8'), /Completed acquire 0\.4s/);

  terminal.length = 0;
  await logging.run(
    { quiet: true, noLogFile: true },
    async () => {
      start('eval', 'evaluator (validate)');
      const release = start('bad-release', 'release', 'eval');
      runtimeLogger.error('{label} 0.1s', {
        ...release,
        stage: 'Failed',
        error: 'Cleanup failed',
      });
    },
    { command: 'run' },
  );
  assert.match(
    terminal.join(''),
    /Failed evaluator \(validate\) → release 0\.1s\n\s*Cleanup failed/,
  );
  assert.doesNotMatch(terminal.join(''), /Running evaluator/);
});
