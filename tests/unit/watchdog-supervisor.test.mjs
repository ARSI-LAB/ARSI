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

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { mockAgentEnvironment } from '../fixtures/agent-execution.js';
import { waitForProcessExit } from '../helpers/process-exit.js';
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

test('a startup repair cannot persist an override of a short recipe Solver credential', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'watchdog-auth-'));
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: join(root, 'codex-home') });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'index.mjs'), crashOnMarker);
  await writeFile(join(root, 'crash'), '');
  const path = join(root, 'recipe.yaml');
  await writeFile(
    join(root, 'evaluation.yaml'),
    'services: {default: {api_key: "${SOLVER_KEY}"}}\n',
  );
  await writeFile(
    path,
    JSON.stringify({
      algorithm: 'greedy',
      evaluation: 'evaluation.yaml',
      optimization: { editable: ['review'] },
      watchdog: { mode: 'repair', agentRef: 'agent' },
      worker: {
        plugin: 'agent.codex',
        config: { executable: join(fixture, 'codex.cjs') },
      },
    }),
  );
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
    pluginDirectories: [root],
  });
  t.after(() => runtime.dispose());
  await assert.rejects(
    runtime.manager.run(path, {
      id: 'private',
      signal: AbortSignal.timeout(startupTimeoutMs),
    }),
    /cannot override an authentication credential/,
  );
  assert.match(
    await readFile(join(root, 'diagnosis.log'), 'utf8'),
    /process-exit/,
  );
  for (const entry of await readdir(runtime.manager.directory, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const data = await readFile(join(entry.parentPath, entry.name));
    assert.ok(
      !data.includes('rejected-override-marker') &&
        !data.includes(
          Buffer.from('rejected-override-marker').toString('base64'),
        ),
      entry.name,
    );
  }
});

async function experiment(t, scenario, extension, mode = 'basic') {
  const root = await mkdtemp(join(tmpdir(), 'arsi-supervisor-'));
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: join(root, 'codex-home') });
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'index.mjs'), extension);
  const path = join(root, 'recipe.yaml');
  const declaration = {
    schemaVersion: 'rsi.recipe/v1',
    policyExecution: { trust: 'strategy' },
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
  const { manager } = runtime;
  const run = (options) =>
    manager.run(path, {
      id: 'wd',
      signal: AbortSignal.timeout(startupTimeoutMs),
      ...options,
    });
  return {
    root,
    path,
    manager,
    declaration,
    run,
    read: (name) => readFile(join(root, name), 'utf8'),
    async cancelFromOtherRuntime(marker) {
      const pending = assert.rejects(run(), /cancelled/i);
      await waitForFile(t, join(root, marker));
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
    },
  };
}

function waitForFile(t, path) {
  return t.waitFor(
    async () => {
      const value = await readFile(path, 'utf8');
      assert.ok(value.length, 'Empty fixture marker: ' + path);
      return value;
    },
    { timeout: startupTimeoutMs, interval: 30 },
  );
}

async function trackChild(t, path) {
  const pid = Number(await waitForFile(t, path));
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  t.after(() => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  });
  return pid;
}

test('A worker crash is diagnosed with stderr still open and the repaired environment reaches extension import', async (t) => {
  const { root, run, read, manager, declaration } = await experiment(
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
  await writeFile(join(root, 'crash'), '');
  const pending = run({ signal: AbortSignal.timeout(75_000) });
  const pid = await trackChild(t, join(root, 'descendant'));
  const result = await pending;
  assert.equal(result.status, 'succeeded');
  assert.equal(result.recipe.budget.operations, 100);
  const definition = await manager.facts.read('definitions', 'wd');
  assert.equal(definition.recipeSourcePath, join(root, 'recipe.yaml'));
  assert.equal(definition.watchdogInstructions, 'Test instructions');
  process.kill(pid, 0);
  const registrations = (await read('registrations'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.deepEqual(registrations.at(-1), ['1', '1']);
  assert.equal(await read('diagnosis.log'), 'process-exit\n');
  const startup = await manager.facts.read('watchdog-startups', 'wd');
  assert.deepEqual(startup.recipe.watchdog, declaration.watchdog);
  const { incidents } = await manager.facts.read('watchdog', 'wd');
  assert.equal(incidents[0].outcome, 'succeeded');
});

test('A committed retry survives worker exit before the supervisor receives its result', async (t) => {
  const { manager, run, read } = await experiment(
    t,
    'retry',
    `
    import { writeFileSync } from 'node:fs';
    export function register() {
      if (!process.send) return;
      const send = process.send.bind(process);
      process.send = (message, ...args) => {
        if (message.type === 'result' && message.outcome.status === 'retry') {
          writeFileSync(new URL('./lost-reply', import.meta.url), message.outcome.incidentId);
          process.exit(42);
        }
        return send(message, ...args);
      };
    }
  `,
  );
  assert.equal((await run()).status, 'succeeded');
  const { incidents } = await manager.facts.read('watchdog', 'wd');
  assert.equal(incidents.length, 1);
  assert.equal(incidents[0].id, await read('lost-reply'));
  assert.equal(incidents[0].outcome, 'succeeded');
  assert.equal(await read('diagnosis.log'), 'call-failed\n');
  assert.equal(await read('business.log'), 'prepare\nevaluate\nevaluate\n');
});

test('Cancellation after a recorded retry finalizes the incident and explicit resume tries the operator recipe', async (t) => {
  const {
    root,
    path,
    run,
    read,
    manager,
    declaration,
    cancelFromOtherRuntime,
  } = await experiment(
    t,
    'retry',
    `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    export function register() {
      if (!process.send) return;
      process.once('disconnect', () => {
        const dir = new URL('./.rsi/experiments/wd/', import.meta.url);
        const head = new URL('head.json',dir);
        if (!existsSync(head)) return;
        const {committedBytes}=JSON.parse(readFileSync(head));
        const events=readFileSync(new URL('history.jsonl',dir)).subarray(0,committedBytes).toString().trimEnd().split('\\n').map(line=>JSON.parse(line));
        const entry=events.findLast(event=>event.type==='watchdog.incident');
        if (!entry || JSON.parse(readFileSync(new URL('runtime/watchdog/'+entry.data.file+'.json',dir))).incidents.at(-1).outcome !== 'resuming') return;
        writeFileSync(new URL('./pending-restart', import.meta.url), 'ready');
        setTimeout(() => {}, 120000);
      });
    }
  `,
  );
  await cancelFromOtherRuntime('pending-restart');
  const { incidents } = await manager.facts.read('watchdog', 'wd');
  assert.equal(incidents[0].decision, 'retry');
  assert.equal(incidents[0].outcome, 'cancelled');
  assert.ok(incidents[0].finishedAt);
  assert.equal(await read('business.log'), 'prepare\nevaluate\n');
  declaration.budget = { operations: 200 };
  await writeFile(path, JSON.stringify(declaration));
  const resumed = await run({ resume: true });
  assert.equal(resumed.status, 'succeeded');
  assert.equal(resumed.recipe.budget.operations, 200);
  assert.equal(await read('diagnosis.log'), 'call-failed\n');
  assert.equal(await read('business.log'), 'prepare\nevaluate\nevaluate\n');
});

test('A new session can resume a worker cancelled during its first registration', async (t) => {
  const { manager, run, read, cancelFromOtherRuntime } = await experiment(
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
  await cancelFromOtherRuntime('entered');
  assert.equal(
    (await manager.facts.read('watchdog-startups', 'wd')).status,
    'cancelled',
  );
  await assert.rejects(manager.get('wd'), { code: 'ENOENT' });
  assert.equal((await run({ resume: true })).status, 'succeeded');
  assert.equal(await read('business.log'), 'prepare\nevaluate\n');
  await assert.rejects(read('diagnosis.log'), {
    code: 'ENOENT',
  });
});

test('A fresh worker crash on explicit resume of a cancelled experiment reaches diagnosis', async (t) => {
  const { root, manager, run } = await experiment(t, 'cancel', crashOnMarker);
  const pending = assert.rejects(run(), /cancelled/i);
  await waitForFile(t, join(root, 'business.log'));
  await manager.cancel('wd');
  await pending;
  assert.equal((await manager.get('wd')).status, 'cancelled');
  await writeFile(join(root, 'crash'), '');
  await writeFile(join(root, 'remote-job'), 'unknown');
  await assert.rejects(run({ resume: true }), /Remote job outcome unknown/);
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
  const { root, path, run, read, manager, declaration } = await experiment(
    t,
    'healthy',
    crashOnMarker,
  );
  await writeFile(join(root, 'crash'), '');
  await writeFile(join(root, 'remote-job'), 'unknown');
  await assert.rejects(run(), /Remote job outcome unknown/);
  await assert.rejects(manager.get('wd'), { code: 'ENOENT' });
  await assert.rejects(manager.run(path, { id: 'wd' }), /already exists/);
  await writeFile(path, JSON.stringify({ ...declaration, watchdog: false }));
  await assert.rejects(run(), /already exists/);
  const result = await run({ resume: true });
  assert.deepEqual(
    [result.id, result.status, result.recipe.watchdog],
    ['wd', 'succeeded', false],
  );
  assert.equal(await read('business.log'), 'prepare\nevaluate\n');
  assert.equal(await read('diagnosis.log'), 'process-exit\n');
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
    const pid = await trackChild(t, join(root, 'worker-pid'));
    cli.kill('SIGINT');
    await delay(100);
    cli.kill('SIGINT');
    assert.equal((await exited)[0], 130);
    await waitForProcessExit(pid, 5000);
  },
);

for (const cancel of [false, true])
  test(
    cancel
      ? 'Cancellation during a blocked handoff joins the worker without starting recovery'
      : 'Watchdog ends a blocked Strategy handoff before recovery and releases its timer for the new Policy',
    async (t) => {
      const { root, path, manager, declaration, run, read } = await experiment(
        t,
        'healthy',
        `
    export function register(registry) {
      registry.registerOperation({
        id:'test.swap',
        contract:registry.get('reflection.agent').contract,
        configSchema:{type:'object'},
        async create(){
          return {
            async execute(input, ctx){
              const tree = await ctx.artifacts.readJson(input.resourceRef);
              const file = tree.files.find((file) => file.path === 'policy.ts');
              const next = Buffer.from(file.base64, 'base64').toString().replace('const old = true;', 'const old = false;');
              file.base64 = Buffer.from(next).toString('base64');
              for(const action of ['checkStrategy','submitStrategy']){
                const {result} = await ctx.validateResourceEdit.development.run(action, {}, tree, ctx.signal);
                if(!result.ok) throw new Error(JSON.stringify(result));
              }
              return {status:'no-change',proposal:null,reason:'submitted'};
            },
            async dispose(){}
          };
        }
      });
    }
  `,
      );
      await mkdir(join(root, 'strategy'));
      await writeFile(
        join(root, 'strategy', 'policy.ts'),
        `
    import { definePolicy } from 'arsi/policy';
    import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
    import { setTimeout as delay } from 'node:timers/promises';
    const old = true;
    const marker = ${JSON.stringify(join(root, 'blocked.pid'))};
    export default definePolicy({
      id:'test.handoff',
      require:{step:'contract.watchdog-step',agent:'contract.agent'},
      state:{ready:false},
      async run(ctx) {
        if(!ctx.state.ready) {
          await ctx.invoke('step',{name:'prepare'});
          ctx.state.ready = true;
        }
        if(!old) {
          const pid = Number(readFileSync(marker, 'utf8'));
          let alive = true;
          try { process.kill(pid,0); } catch { alive = false; }
          await delay(1250);
          return {alive,ready:ctx.state.ready};
        }
        try { await ctx.safePoint(); }
        finally {
          if(!existsSync(marker)){
            writeFileSync(marker,String(process.pid));
            // Simulate an expired execution lease after the supervisor joins this worker.
            utimesSync(${JSON.stringify(join(manager.directory, 'locks', 'wd.lock'))}, 0, 0);
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
          }
        }
        throw new Error('unexpected continuation');
      }
    });
  `,
      );
      await writeFile(
        join(root, 'reflection.yaml'),
        'trigger: {on: coordination, every: 1}\nimplementation: {ref: test.swap}\n',
      );
      await writeFile(
        path,
        JSON.stringify({
          ...declaration,
          policy: { path: './strategy' },
          reflection: { configFile: './reflection.yaml' },
          budget: { cleanupReserveMs: 1000 },
        }),
      );
      if (cancel) {
        const controller = new AbortController();
        const settled = assert.rejects(
          run({
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(startupTimeoutMs),
            ]),
          }),
          /cancelled/i,
        );
        const oldPid = Number(await waitForFile(t, join(root, 'blocked.pid')));
        controller.abort(new Error('Experiment cancelled'));
        await settled;
        assert.throws(() => process.kill(oldPid, 0), { code: 'ESRCH' });
        await assert.rejects(manager.facts.read('watchdog', 'wd'), {
          code: 'ENOENT',
        });
        return;
      }
      const result = await run();
      assert.deepEqual(result.output, { alive: false, ready: true });
      assert.equal(await read('business.log'), 'prepare\n');
      const { incidents } = await manager.facts.read('watchdog', 'wd');
      assert.equal(incidents.length, 1);
      assert.equal(incidents[0].trigger, 'process-exit');
      assert.match(
        incidents[0].detail,
        /Strategy handoff did not finish within 1000 ms/,
      );
      assert.equal(incidents[0].outcome, 'succeeded');
    },
  );
