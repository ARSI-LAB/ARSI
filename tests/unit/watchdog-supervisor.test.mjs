import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRuntime } from '../../src/runtime/context.js';

const fixture = resolve('tests/fixtures/watchdog');
const startupTimeoutMs = 180_000;
const crashOnMarker = `
  import { existsSync, unlinkSync } from 'node:fs';
  export function register() {
    const marker = new URL('./crash', import.meta.url);
    if (process.send && existsSync(marker)) {
      unlinkSync(marker);
      process.exit(42);
    }
  }
`;

async function experiment(t, scenario, extension, mode = 'basic') {
  const root = await mkdtemp(join(tmpdir(), 'arsi-supervisor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'index.mjs'), extension);
  const path = join(root, 'recipe.yaml');
  const declaration = {
    schemaVersion: 'rsi.recipe/v1',
    id: 'wd',
    watchdog: { mode, agentRef: 'agent', promptFile: 'instructions.md' },
    memory: false,
    reflection: false,
    application: { plugin: 'test.watchdog-app' },
    policy: { id: 'policy.watchdog-test' },
    bindings: {
      step: { plugin: 'test.watchdog-step', config: { scenario } },
      agent: {
        plugin: 'agent.codex',
        config: { executable: join(fixture, 'codex.cjs') },
      },
    },
  };
  await writeFile(path, JSON.stringify(declaration));
  await writeFile(join(root, 'instructions.md'), 'Test instructions');
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
    pluginDirectories: [fixture, root],
  });
  t.after(() => runtime.dispose());
  return { root, path, manager: runtime.manager, declaration };
}

async function waitForFile(path) {
  const deadline = Date.now() + startupTimeoutMs;
  for (;;) {
    try {
      const value = await readFile(path, 'utf8');
      if (value.length) return value;
      assert.ok(Date.now() < deadline, 'Empty fixture marker: ' + path);
      await delay(30);
    } catch (error) {
      if (error.code !== 'ENOENT' || Date.now() > deadline) throw error;
      await delay(30);
    }
  }
}

test('A worker crash is diagnosed with stderr still open and the repaired environment reaches extension import', async (t) => {
  const { root, path, manager, declaration } = await experiment(
    t,
    'healthy',
    `
    import { spawn } from 'node:child_process';
    import { appendFileSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
    const marker = new URL('./crash', import.meta.url);
    const imported = process.env.ARSI_TEST_REPAIRED;
    export function register() {
      if (!process.send) return;
      if (existsSync(marker)) {
        unlinkSync(marker);
        // Instructions were snapshotted by the supervisor before the first fork.
        unlinkSync(new URL('./instructions.md', import.meta.url));
        // Model a separate process that can outlive the worker on Windows as well as POSIX.
        const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 180000)'], {
          detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'],
        });
        writeFileSync(new URL('./descendant', import.meta.url), String(child.pid));
        child.unref();
        process.exit(42);
      }
      appendFileSync(new URL('./registrations', import.meta.url), JSON.stringify([imported, process.env.ARSI_TEST_REPAIRED]) + '\\n');
    }
  `,
    'repair',
  );
  const deadline = AbortSignal.timeout(75_000);
  await writeFile(join(root, 'crash'), '');
  const run = manager.run(path, { id: 'wd', signal: deadline });
  const pid = Number(await waitForFile(join(root, 'descendant')));
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  t.after(() => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  });
  assert.equal((await run).status, 'succeeded');
  process.kill(pid, 0);
  const registrations = (await readFile(join(root, 'registrations'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.deepEqual(registrations.at(-1), ['1', '1']);
  assert.equal(
    await readFile(join(root, 'diagnosis.log'), 'utf8'),
    'process-exit\n',
  );
  const startup = await manager.facts.read('watchdog-startups', 'wd');
  assert.deepEqual(startup.recipe.watchdog, declaration.watchdog);
  const { incidents } = await manager.facts.read('watchdog', 'wd');
  assert.equal(incidents[0].outcome, 'succeeded');
});

test('Cancellation after a recorded retry finalizes the incident and explicit resume tries the operator recipe', async (t) => {
  const { root, path, manager, declaration } = await experiment(
    t,
    'retry',
    `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    export function register() {
      if (!process.send) return;
      process.once('disconnect', () => {
        const history = new URL('./.rsi/facts/watchdog/wd.json', import.meta.url);
        if (!existsSync(history) || JSON.parse(readFileSync(history)).incidents.at(-1).outcome !== 'resuming') return;
        writeFileSync(new URL('./pending-restart', import.meta.url), 'ready');
        setTimeout(() => {}, 120000);
      });
    }
  `,
  );
  const pending = assert.rejects(manager.run(path, { id: 'wd' }), /cancelled/i);
  await waitForFile(join(root, 'pending-restart'));
  const other = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
  });
  try {
    await other.manager.cancel('wd');
  } finally {
    await other.dispose();
  }
  await pending;
  const { incidents } = await manager.facts.read('watchdog', 'wd');
  assert.equal(incidents[0].decision, 'retry');
  assert.equal(incidents[0].outcome, 'cancelled');
  assert.ok(incidents[0].finishedAt);
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\n',
  );
  declaration.bindings.step.config.scenario = 'healthy';
  declaration.bindings.agent.config.executable = join(root, 'absent-agent');
  await writeFile(path, JSON.stringify(declaration));
  assert.equal(
    (await manager.run(path, { id: 'wd', resume: true })).status,
    'succeeded',
  );
  assert.equal(
    await readFile(join(root, 'diagnosis.log'), 'utf8'),
    'call-failed\n',
  );
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\nevaluate\n',
  );
});

test('A new session can resume a worker cancelled during its first registration', async (t) => {
  const { root, path, manager } = await experiment(
    t,
    'healthy',
    `
    import { existsSync, writeFileSync } from 'node:fs';
    export async function register() {
      const marker = new URL('./entered', import.meta.url);
      if (!process.send || existsSync(marker)) return;
      writeFileSync(marker, 'ready');
      await new Promise((resolve) => process.once('message', resolve));
    }
    `,
  );
  const pending = assert.rejects(
    manager.run(path, {
      id: 'wd',
      signal: AbortSignal.timeout(startupTimeoutMs),
    }),
    /cancelled/i,
  );
  await waitForFile(join(root, 'entered'));
  const other = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
  });
  try {
    await other.manager.cancel('wd');
  } finally {
    await other.dispose();
  }
  await pending;
  assert.equal(
    (await manager.facts.read('watchdog-startups', 'wd')).status,
    'cancelled',
  );
  await assert.rejects(manager.get('wd'), { code: 'ENOENT' });
  assert.equal(
    (await manager.run(path, { id: 'wd', resume: true })).status,
    'succeeded',
  );
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\n',
  );
  await assert.rejects(readFile(join(root, 'diagnosis.log')), {
    code: 'ENOENT',
  });
});

test('A fresh worker crash on explicit resume of a cancelled experiment reaches diagnosis', async (t) => {
  const { root, path, manager } = await experiment(t, 'cancel', crashOnMarker);
  const pending = assert.rejects(
    manager.run(path, {
      id: 'wd',
      signal: AbortSignal.timeout(startupTimeoutMs),
    }),
    /cancelled/i,
  );
  await waitForFile(join(root, 'business.log'));
  await manager.cancel('wd');
  await pending;
  assert.equal((await manager.get('wd')).status, 'cancelled');
  await writeFile(join(root, 'crash'), '');
  await writeFile(join(root, 'remote-job'), 'unknown');
  await assert.rejects(
    manager.run(path, { id: 'wd', resume: true }),
    /Remote job outcome unknown/,
  );
  const { incidents } = await manager.facts.read('watchdog', 'wd');
  assert.deepEqual(
    incidents.map(({ trigger, exitCode, decision }) => [
      trigger,
      exitCode,
      decision,
    ]),
    [['process-exit', 42, 'blocked']],
  );
});

test('A blocked startup can resume under the same ID with Watchdog disabled', async (t) => {
  const { root, path, manager, declaration } = await experiment(
    t,
    'healthy',
    crashOnMarker,
  );
  await writeFile(join(root, 'crash'), '');
  await writeFile(join(root, 'remote-job'), 'unknown');
  await assert.rejects(
    manager.run(path, { id: 'wd' }),
    /Remote job outcome unknown/,
  );
  await assert.rejects(manager.get('wd'), { code: 'ENOENT' });
  await writeFile(path, JSON.stringify({ ...declaration, watchdog: false }));
  await assert.rejects(manager.run(path, { id: 'wd' }), /already exists/);
  const result = await manager.run(path, { id: 'wd', resume: true });
  assert.deepEqual(
    [result.id, result.status, result.recipe.watchdog],
    ['wd', 'succeeded', false],
  );
  assert.equal(
    await readFile(join(root, 'business.log'), 'utf8'),
    'prepare\nevaluate\n',
  );
  assert.equal(
    await readFile(join(root, 'diagnosis.log'), 'utf8'),
    'process-exit\n',
  );
});

test(
  'A forced second CLI interrupt terminates its detached worker',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { root, path } = await experiment(
      t,
      'healthy',
      `
    import { writeFileSync } from 'node:fs';
    export async function register() {
      if (!process.send) return;
      writeFileSync(new URL('./worker-pid', import.meta.url), String(process.pid));
      await new Promise(() => setInterval(() => {}, 120000));
    }
  `,
    );
    const cli = spawn(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        resolve('src/entries/cli/main.ts'),
        '--plugin-dir',
        fixture,
        '--plugin-dir',
        root,
        'run',
        path,
        '--id',
        'wd',
      ],
      {
        cwd: root,
        stdio: 'ignore',
      },
    );
    const exited = once(cli, 'exit');
    t.after(() => cli.kill('SIGKILL'));
    const pid = Number(await waitForFile(join(root, 'worker-pid')));
    assert.ok(Number.isSafeInteger(pid) && pid > 1);
    t.after(() => {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    });
    cli.kill('SIGINT');
    await delay(100);
    cli.kill('SIGINT');
    assert.equal((await exited)[0], 130);
    const deadline = Date.now() + 5000;
    for (;;) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if (error.code === 'ESRCH') break;
        throw error;
      }
      assert.ok(
        Date.now() < deadline,
        'detached worker survived the forced CLI exit',
      );
      await delay(25);
    }
  },
);
