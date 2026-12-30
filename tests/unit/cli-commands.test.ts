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

import test, { after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CommanderError } from 'commander';
import type {
  FactStore,
  RuntimeEvolutionKind,
} from '../../src/contracts/index.js';
import { runCommand } from '../../src/entries/cli/commands.js';
import { Manager } from '../../src/runtime/manager/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { codexDefinition } from '../../src/plugins/agent-codex/index.js';
import { piDefinition } from '../../src/plugins/agent-pi/index.js';
import { mockAgentEnvironment } from '../fixtures/agent-execution.js';

const home = await mkdtemp(join(tmpdir(), 'rsi-cli-commands-'));
after(async () => {
  await rm(home, { recursive: true, force: true });
});

function launch(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      resolve('src/entries/cli/main.ts'),
      ...args,
    ],
    {
      cwd: home,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf8',
      timeout: 30000,
      killSignal: 'SIGKILL',
    },
  );
  assert.ifError(result.error);
  return result;
}

function commandFixture(t: TestContext, facts?: FactStore) {
  const registry = new Registry();
  const manager = new Manager({ registry, rootDirectory: home, facts });
  const disposeRuntime = async (): Promise<void> => {
    await manager.dispose();
    await registry.dispose();
  };
  const openRuntime = t.mock.fn(async (_pluginDirectories: string[]) => ({
    manager,
    registry,
    context: manager.context,
    dispose: disposeRuntime,
  }));
  t.after(disposeRuntime);
  return {
    manager,
    openRuntime,
    context: {
      signal: new AbortController().signal,
      openRuntime,
      releaseRuntime: disposeRuntime,
    },
  };
}

test('doctor discovers registered Agents and filters the native Codex catalog without a Recipe', async (t) => {
  const { context, openRuntime } = commandFixture(t);
  const { registry } = await openRuntime([]);
  const cli = join(home, 'catalog.mjs');
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: join(home, 'codex-home') });
  await writeFile(
    cli,
    `
    if(process.env.CODEX_HOME !== process.env.ARSI_CODEX_HOME || process.env.CODEX_SQLITE_HOME !== process.env.CODEX_HOME) process.exit(2);
    const args = process.argv.slice(2).join(' ');
    if (args === '--help') console.log('  debug  Tools');
    else if (args === 'debug --help') console.log('  models  Catalog');
    else if (args === 'debug models') console.log(JSON.stringify({ models: [
      {slug: 'visible', visibility: 'list', instructions: 'private'},
      {slug: 'hidden', visibility: 'hide'},
    ] }));
    else process.exitCode = 1;
  `,
    { mode: 0o755 },
  );
  registry.registerOperation(piDefinition);
  registry.registerOperation(codexDefinition);
  const result = await runCommand(['doctor', 'agents', '--json'], context);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    JSON.parse(result.stdout ?? '')
      .agents.map((a: { id: string }) => a.id)
      .sort(),
    ['agent.codex', 'agent.pi'],
  );
  const args = [
    'doctor',
    'agent',
    'codex',
    '--executable',
    cli,
    '--json',
    '--model',
  ];
  const report = await runCommand(args, context);
  assert.equal(report.exitCode, 0);
  assert.deepEqual(JSON.parse(report.stdout ?? '').agents[0].models, [
    'visible',
  ]);
  assert.doesNotMatch(report.stdout ?? '', /private|hidden/);
  assert.equal((await runCommand([...args, 'absent'], context)).exitCode, 1);
  await writeFile(
    cli,
    "console.log('  debug  Tools\\n  models  Catalog\\nprivate')",
  );
  await assert.rejects(
    runCommand(args, context),
    /Invalid Codex model catalog/,
  );
  await rm(cli);
  assert.equal((await runCommand(args, context)).exitCode, 1);
  await assert.rejects(
    runCommand(['doctor', 'agent', 'unknown'], context),
    /Unknown agent/,
  );
});

test('workspace cleanup uses the Manager to list experiments in a custom fact store', async (t) => {
  const experiment = { id: 'saved', status: 'failed' };
  const store = {
    async read(kind: string, id: string) {
      if (kind === 'experiments' && id === experiment.id) return experiment;
      throw Object.assign(new Error('Missing fact'), { code: 'ENOENT' });
    },
    write: async () => assert.fail('No resources were recorded'),
    list: async (kind: string) => (kind === 'experiments' ? [experiment] : []),
    listIds: () => ['store-internal-key'],
  };
  const { manager, context } = commandFixture(t, store);
  const list = t.mock.method(manager, 'list');
  for (const dryRun of [true, false]) {
    const args = dryRun ? ['cleanup'] : ['cleanup', '--all'];
    const result = await runCommand(args, context);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(JSON.parse(result.stdout ?? ''), {
      dryRun,
      experiments: [
        {
          experimentId: 'saved',
          status: dryRun ? 'preview' : 'complete',
          results: [],
        },
      ],
    });
  }
  assert.equal(list.mock.callCount(), 2);
});

test('CLI forwards run options and repeatable global plugin directories', async (t) => {
  const { manager, openRuntime, context } = commandFixture(t);
  const run = t.mock.method(manager, 'run', async () => ({ status: 'ok' }));

  const result = await runCommand(
    [
      '--plugin-dir',
      'a',
      'run',
      'recipe.yaml',
      '--id=experiment',
      '--resume',
      '--plugin-dir',
      'b',
    ],
    context,
  );
  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(result.stdout ?? ''), { status: 'ok' });
  assert.deepEqual(openRuntime.mock.calls[0].arguments, [['a', 'b']]);
  assert.deepEqual(run.mock.calls[0].arguments, [
    resolve('recipe.yaml'),
    { id: 'experiment', resume: true, signal: context.signal },
  ]);

  await runCommand(['run', 'recipe.yaml'], context);
  assert.deepEqual(run.mock.calls[1].arguments, [
    resolve('recipe.yaml'),
    { id: undefined, resume: false, signal: context.signal },
  ]);
  await runCommand(['run', '--id', 'experiment', '--resume'], context);
  assert.deepEqual(run.mock.calls[2].arguments, [
    '',
    { id: 'experiment', resume: true, signal: context.signal },
  ]);
});

test('CLI preserves errors thrown by command actions', async (t) => {
  const { manager, context } = commandFixture(t);
  const failure = new CommanderError(0, 'fixture.failure', 'Action failed');
  t.mock.method(manager, 'run', async () => {
    throw failure;
  });
  await assert.rejects(runCommand(['run', 'recipe.yaml'], context), (error) => {
    assert.equal(error, failure);
    return true;
  });
});

test('CLI prints command-specific and nested help to stdout', () => {
  for (const args of [
    [],
    ['-h'],
    ['run', '-h'],
    ['doctor', '--help'],
    ['dashboard', '--help'],
    ['cleanup', '--help'],
    ['reflection', '-h'],
    ['reflection', 'apply', '-h'],
    ['run', '--help'],
    ['help', 'run'],
    ['reflection', 'apply', '--help'],
    ['memory', 'show', '--help'],
  ]) {
    const result = launch(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /Usage: arsi/);
    if (args.length === 0) assert.match(result.stdout, /Run facts are saved/);
    if (args.includes('run')) assert.match(result.stdout, /--resume/);
    if (args.includes('doctor')) {
      assert.doesNotMatch(result.stdout, /--static/);
      assert.match(result.stdout, /--json/);
    }
    if (args.includes('dashboard')) assert.match(result.stdout, /--tracer/);
    if (args.includes('cleanup')) {
      assert.match(result.stdout, /--dry-run/);
      assert.match(result.stdout, /--all/);
      assert.match(result.stdout, /previews the workspace/);
    }
    if (args.includes('show') || args.includes('apply'))
      assert.match(result.stdout, /--to <directory>/);
    if (args.includes('apply')) assert.match(result.stdout, /revisionID/);
  }
});

test('CLI reports invalid input and focused help to stderr before runtime initialization', () => {
  for (const [args, message, command = ''] of [
    [['run'], /missing required argument/, ' run'],
    [['cleanup', 'id', '--all'], /cannot be combined/, ' cleanup'],
    [['cleanup', '--all', 'id', '--dry-run'], /cannot be combined/, ' cleanup'],
    [['cleanup', 'id', 'other'], /too many arguments/, ' cleanup'],
    [['run', 'r', '--resume'], /requires --id/, ' run'],
    [['run', 'r', '--id', 'run', '--retry'], /unknown option/, ' run'],
    [['doctor', 'r', '--static'], /unknown option '--static'/, ' doctor'],
    [['show', 'id', '--operator-search-usage'], /unknown option/, ' show'],
    [['show', 'id', 'extra'], /too many arguments/, ' show'],
    [
      ['show', 'id', '--checkpoint', '--summary'],
      /cannot be used with/,
      ' show',
    ],
    [['catalog', '--bad'], /unknown option/, ' catalog'],
    [['list', 'bad'], /allowed choices/i, ' list'],
    [['reflection', 'apply'], /missing required argument/, ' reflection apply'],
    [['reflection'], /Usage: arsi reflection/, ' reflection'],
    [['--plugin-dir', 'missing-extension'], /Usage: arsi/],
    [['dashboard', '--port', '0'], /port must be 1\.\.65535/, ' dashboard'],
    [['dashboard', '--port', '65536'], /port must be 1\.\.65535/, ' dashboard'],
    [
      ['dashboard', '--tracer', '--public-read-only'],
      /cannot be used with option/,
      ' dashboard',
    ],
    [['--plugin-dir'], /argument missing/],
    [['serve'], /unknown command/],
    [['unknown'], /unknown command/],
    [['validate', 'r.yaml'], /unknown command/],
  ] as const) {
    const result = launch('--plugin-dir', 'missing-extension', ...args);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, message);
    assert.ok(result.stderr.includes(`Usage: arsi${command} `), result.stderr);
  }
});

test('snapshot lists log the nested command and print JSON to stdout', async () => {
  const log = join(home, 'snapshots.log');
  for (const kind of ['memory', 'reflection']) {
    const result = launch(kind, 'list', '--quiet', '--log-file', log);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), []);
    assert.ok((await readFile(log, 'utf8')).includes(`Starting ${kind} list`));
  }
});

test('CLI dispatches experiment actions and nested snapshot actions', async (t) => {
  const { manager, context } = commandFixture(t);
  const cancel = t.mock.method(manager, 'cancel', async () => {});
  t.mock.method(manager, 'get', async (id: string) => ({ experiment: id }));
  t.mock.method(manager, 'list', async () => [{ experiment: 'exp' }]);
  const revisions = manager.snapshots('reflection');
  t.mock.method(revisions, 'list', async (id?: string) => [
    { id: id ?? 'all' },
  ]);
  t.mock.method(revisions, 'show', async (id: string, options = {}) => ({
    shown: id,
    ...options,
  }));
  t.mock.method(revisions, 'apply', async (id: string, options = {}) => ({
    applied: id,
    ...options,
  }));

  const run = async (...args: string[]): Promise<unknown> => {
    const result = await runCommand(args, context);
    assert.equal(result.exitCode, 0);
    return JSON.parse(result.stdout ?? '');
  };
  const memories = manager.snapshots('memory');
  t.mock.method(manager, 'snapshots', (kind: RuntimeEvolutionKind) =>
    kind === 'memory' ? memories : revisions,
  );
  t.mock.method(
    memories,
    'apply',
    async (id: string, options: { to?: string } = {}) => ({ id, ...options }),
  );
  assert.deepEqual(
    await run('memory', 'apply', 'snapshot', '--to', 'destination'),
    { id: 'snapshot', to: 'destination' },
  );
  assert.deepEqual(await run('list'), [{ experiment: 'exp' }]);
  assert.deepEqual(await run('show', 'exp'), { experiment: 'exp' });
  assert.deepEqual(await run('cancel', 'exp'), {
    id: 'exp',
    cancellationRequested: true,
  });
  assert.deepEqual(cancel.mock.calls[0].arguments, ['exp']);
  assert.deepEqual(await run('reflection', 'list'), [{ id: 'all' }]);
  assert.deepEqual(await run('reflection', 'list', ''), [{ id: 'all' }]);
  assert.deepEqual(await run('reflection', 'list', 'exp'), [{ id: 'exp' }]);
  t.mock.method(
    manager,
    'exportStrategy',
    async (id: string, to: string, revision?: string) => ({ id, to, revision }),
  );
  assert.deepEqual(
    await run('reflection', 'export', 'exp', '--to', 'current'),
    { id: 'exp', to: 'current' },
  );
  assert.deepEqual(
    await run(
      'reflection',
      'export',
      'exp',
      '--revision',
      'r1',
      '--to',
      'historical',
    ),
    { id: 'exp', revision: 'r1', to: 'historical' },
  );
  assert.deepEqual(await run('reflection', 'show', 'rev'), { shown: 'rev' });
  assert.deepEqual(await run('reflection', 'apply', 'rev'), { applied: 'rev' });
  assert.deepEqual(await run('reflection', 'show', 'rev', '--to', 'export'), {
    shown: 'rev',
    to: 'export',
  });
  assert.deepEqual(await run('reflection', 'apply', 'rev', '--to', 'export'), {
    applied: 'rev',
    to: 'export',
  });
  await assert.rejects(
    run('reflection', 'apply', ''),
    /Revision ID is required/,
  );
});

test('show --summary distinguishes a completed run from its failed measurements', async (t) => {
  const { manager, context } = commandFixture(t);
  const id = 'summary-mixed';
  await manager.facts.write('experiments', id, { id, status: 'succeeded' });
  for (const [ref, status, coverage] of [
    ['complete', 'succeeded', 'complete'],
    ['partial', 'succeeded', 'partial'],
    ['cancelled', 'cancelled', 'none'],
    ['failed', 'failed', 'none'],
  ] as const) {
    await manager.facts.write('measurements', ref, {
      ref,
      experimentId: id,
      status,
      coverage,
    });
  }
  const result = await runCommand(['show', id, '--summary'], context);
  const summary = JSON.parse(result.stdout ?? '');
  assert.equal(summary.status, 'succeeded');
  assert.deepEqual(summary.measurementCounts, {
    total: 4,
    complete: 1,
    incomplete: 1,
    cancelled: 1,
    failed: 1,
    unknown: 0,
  });
});

test('a missing legacy measurement leaves the rest of the summary readable', async (t) => {
  const { manager, context } = commandFixture(t);
  const id = 'legacy-summary';
  const store = manager.records(id);
  await store.write('experiments', id, { id, status: 'succeeded' });
  await store.write('measurements', 'good', {
    status: 'failed',
    coverage: 'none',
  });
  // Older publication headers contained no outcome fields.
  await store.write('measurements', 'old', { ref: 'old', experimentId: id });
  const path = join(
    manager.directory,
    'experiments',
    id,
    'measurements',
    'old.json',
  );
  await rm(path);
  const show = () => runCommand(['show', id, '--summary'], context);
  const summary = JSON.parse((await show()).stdout ?? '');
  assert.equal(summary.status, 'succeeded');
  assert.partialDeepStrictEqual(summary.measurementCounts, {
    total: 2,
    failed: 1,
    unknown: 1,
  });
  await writeFile(path, '{');
  await assert.rejects(show(), SyntaxError);
});

test('catalog and unauthorized checks never evaluate a Strategy module', async (t) => {
  const { context, openRuntime } = commandFixture(t);
  const { registry } = await openRuntime([]);
  const directory = await mkdtemp(join(home, 'policy-'));
  const marker = join(home, 'module-initialized');
  const recipe = join(home, 'unauthorized.yaml');
  await writeFile(
    join(directory, 'policy.ts'),
    `
   import {writeFileSync} from 'node:fs';
   import {definePolicy} from 'arsi/policy';
   writeFileSync(${JSON.stringify(marker)},'ran');
   export default definePolicy({id:'test.local',async run(){return {}}});
 `,
  );
  await writeFile(
    recipe,
    JSON.stringify({
      schemaVersion: 'rsi.recipe/v1',
      id: 'unauthorized',
      policy: { path: directory },
      application: { plugin: 'example' },
    }),
  );
  registry.registerPolicy('test.local', directory);
  const catalog = await runCommand(['list', 'policies'], context);
  assert.deepEqual(JSON.parse(catalog.stdout!), [{ id: 'test.local' }]);
  await assert.rejects(
    runCommand(['policy', 'check', directory], context),
    /trust-strategy/,
  );
  await assert.rejects(
    runCommand(['policy', 'check', directory, '--recipe', recipe], context),
    /policyExecution/,
  );
  const report = await runCommand(['doctor', recipe, '--json'], context);
  assert.equal(report.exitCode, 1);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  const checked = await runCommand(
    ['policy', 'check', directory, '--trust-strategy'],
    context,
  );
  assert.equal(JSON.parse(checked.stdout!).id, 'test.local');
  assert.equal(await readFile(marker, 'utf8'), 'ran');
});

test('standalone Policy checks validate defaults once and require complete, self-contained revision settings', async (t) => {
  const { context } = commandFixture(t);
  const directory = await mkdtemp(join(home, 'policy-settings-'));
  const check = () =>
    runCommand(['policy', 'check', directory, '--trust-strategy'], context);
  const settings = join(directory, 'config.json');
  await writeFile(
    join(directory, 'policy.ts'),
    `export default {
      id: 'test.settings',
      configSchema: {
        type: 'object', required: ['trials'],
        properties: { trials: { type: 'integer', default: 3 } }
      },
      bindings: {
        rank: {
          id: 'ranker',
          configSchema: {
            type: 'object', required: ['prompt'],
            properties: { prompt: { type: 'string', 'x-rsi-path': 'file', default: 'prompt.md' } }
          },
          async execute() { throw new Error('check must not execute plugins'); }
        }
      },
      async run() { throw new Error('check must not run the Policy'); }
    };`,
  );
  await assert.rejects(check(), /rank\/prompt: missing file prompt\.md/);
  await writeFile(join(directory, 'prompt.md'), 'rank the candidates');
  assert.equal(JSON.parse((await check()).stdout!).valid, true);
  await assert.rejects(readFile(settings), { code: 'ENOENT' });

  const save = (policy: object, config: object) =>
    writeFile(
      settings,
      JSON.stringify({
        policy,
        bindings: { rank: { plugin: 'local.ranker', config } },
      }),
    );
  await save({}, { prompt: 'prompt.md' });
  await assert.rejects(check(), /policy\.config.*trials/);
  await save({ trials: 5 }, {});
  await assert.rejects(check(), /Binding rank\.config.*prompt/);
  await save({ trials: 5 }, { prompt: 'missing.md' });
  await assert.rejects(check(), /rank\/prompt: missing file missing\.md/);
  await save({ trials: 5 }, { prompt: 'prompt.md' });
  assert.equal(JSON.parse((await check()).stdout!).valid, true);
});
