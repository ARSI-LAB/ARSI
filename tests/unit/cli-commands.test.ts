import test, { after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CommanderError } from 'commander';
import type { FactStore } from '../../src/contracts/index.js';
import { runCommand } from '../../src/entries/cli/commands.js';
import { Manager } from '../../src/runtime/manager/index.js';
import { Registry } from '../../src/runtime/registry/index.js';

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

test('CLI selects an NGO workflow transition from a stage result', async (t) => {
  const { context, openRuntime } = commandFixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'rsi-ngo-decision-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workflow = join(directory, 'workflow.yaml');
  const decision = join(directory, 'decision.json');
  await writeFile(
    workflow,
    'schema_version: ngo.workflow/v1\nentry: compose\nstages:\n  - id: compose\n    kind: stageCompose\n    max_visits: 2\n    transitions:\n      - to: compose\n        when: {metric: latency_ratio, op: gt, value: 1}\n      - to: end\n',
  );
  await writeFile(
    decision,
    JSON.stringify({
      schema_version: 'ngo.stage-decision/v1',
      run_id: 'test-run',
      stage_id: 'compose',
      result: { latency_ratio: 1.2 },
      visits: { compose: 1 },
    }),
  );
  const response = await runCommand(
    ['next-ngo-stage', workflow, decision],
    context,
  );
  assert.equal(response.exitCode, 0);
  assert.deepEqual(JSON.parse(response.stdout ?? ''), {
    schema_version: 'ngo.stage-decision/v1',
    run_id: 'test-run',
    next_stage: 'compose',
  });
  const process = launch('next-ngo-stage', workflow, decision);
  assert.equal(process.status, 0, process.stderr);
  assert.deepEqual(JSON.parse(process.stdout), {
    schema_version: 'ngo.stage-decision/v1',
    run_id: 'test-run',
    next_stage: 'compose',
  });
  await writeFile(
    decision,
    JSON.stringify({
      schema_version: 'ngo.stage-decision/v1',
      stage_id: 'compose',
      result: { latency_ratio: 1.2 },
      visits: { compose: 1 },
    }),
  );
  await assert.rejects(
    runCommand(['next-ngo-stage', workflow, decision], context),
    /Invalid NGO stage decision request/,
  );
  // The bounded planner must not boot the experiment runtime.
  assert.equal(openRuntime.mock.callCount(), 0);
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
});

test('CLI rejects a mismatched NGO workflow before starting an experiment', async (t) => {
  const { manager, context } = commandFixture(t);
  const run = t.mock.method(manager, 'run', async () => ({ status: 'ok' }));
  const workflow = join(home, 'invalid-ngo-workflow.yaml');
  await writeFile(
    workflow,
    'schema_version: obsolete\nentry: graph\nstages: []\n',
  );
  const previous = process.env.NGO_COMPILE_WORKFLOW;
  process.env.NGO_COMPILE_WORKFLOW = workflow;
  try {
    await assert.rejects(runCommand(['run', 'recipe.yaml'], context));
  } finally {
    if (previous === undefined) delete process.env.NGO_COMPILE_WORKFLOW;
    else process.env.NGO_COMPILE_WORKFLOW = previous;
  }
  assert.equal(run.mock.callCount(), 0);
});

test('CLI validates the NGO stage request before running RSI', async (t) => {
  const { manager, context } = commandFixture(t);
  const run = t.mock.method(manager, 'run', async () => ({ status: 'ok' }));
  const path = join(home, 'ngo-stage-request.json');
  const request = {
    schema_version: 'ngo.stage-request/v1',
    run_id: 'workflow-1',
    stage_id: 'op',
    kind: 'stageOp',
    visit: 1,
    inputs: {},
    feedback: null,
    state: null,
    config: {
      budget_s: null,
      max_latency_ratio: null,
      policy: null,
      agent: null,
    },
  };
  const previous = process.env.NGO_COMPILE_STAGE_REQUEST;
  process.env.NGO_COMPILE_STAGE_REQUEST = path;
  try {
    await writeFile(path, JSON.stringify(request));
    const result = await runCommand(['run', 'recipe.yaml'], context);
    assert.equal(result.exitCode, 0);
    assert.equal(run.mock.callCount(), 1);
    await writeFile(path, JSON.stringify({ ...request, kind: 'stageCompose' }));
    await assert.rejects(
      runCommand(['run', 'recipe.yaml'], context),
      /stageOp/,
    );
    assert.equal(run.mock.callCount(), 1);
  } finally {
    if (previous === undefined) delete process.env.NGO_COMPILE_STAGE_REQUEST;
    else process.env.NGO_COMPILE_STAGE_REQUEST = previous;
  }
});

test('CLI rejects a stage request that drifts from the workflow', async (t) => {
  const { manager, context } = commandFixture(t);
  const run = t.mock.method(manager, 'run', async () => ({ status: 'ok' }));
  const workflowPath = join(home, 'bound-ngo-workflow.yaml');
  const requestPath = join(home, 'bound-ngo-stage.json');
  await writeFile(
    workflowPath,
    [
      'schema_version: ngo.workflow/v1',
      'entry: op',
      'stages:',
      '  - id: op',
      '    kind: stageOp',
      '    max_visits: 1',
      '    budget_s: 30',
      '    policy: policy.operator-search',
      '    transitions:',
      '      - to: end',
    ].join('\n'),
  );
  await writeFile(
    requestPath,
    JSON.stringify({
      schema_version: 'ngo.stage-request/v1',
      run_id: 'workflow-1',
      stage_id: 'op',
      kind: 'stageOp',
      visit: 1,
      inputs: {},
      feedback: null,
      state: null,
      config: {
        budget_s: 60,
        max_latency_ratio: null,
        policy: 'policy.operator-search',
        agent: null,
      },
    }),
  );
  const previousWorkflow = process.env.NGO_COMPILE_WORKFLOW;
  const previousRequest = process.env.NGO_COMPILE_STAGE_REQUEST;
  process.env.NGO_COMPILE_WORKFLOW = workflowPath;
  process.env.NGO_COMPILE_STAGE_REQUEST = requestPath;
  try {
    await assert.rejects(
      runCommand(['run', 'recipe.yaml'], context),
      /budget_s differs/,
    );
  } finally {
    if (previousWorkflow === undefined) delete process.env.NGO_COMPILE_WORKFLOW;
    else process.env.NGO_COMPILE_WORKFLOW = previousWorkflow;
    if (previousRequest === undefined)
      delete process.env.NGO_COMPILE_STAGE_REQUEST;
    else process.env.NGO_COMPILE_STAGE_REQUEST = previousRequest;
  }
  assert.equal(run.mock.callCount(), 0);
});

test('CLI exports the selected candidate through the Manager', async (t) => {
  const { manager, context } = commandFixture(t);
  const exportCandidate = t.mock.method(
    manager,
    'exportBestCandidate',
    async () => ({ schemaVersion: 'rsi.candidate-export/v1' }),
  );
  const result = await runCommand(
    ['export', 'experiment', '--dest', 'candidate'],
    context,
  );
  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(result.stdout ?? ''), {
    schemaVersion: 'rsi.candidate-export/v1',
  });
  assert.deepEqual(exportCandidate.mock.calls[0].arguments, [
    'experiment',
    'candidate',
  ]);
});

test('Manager exports only a successful experiment candidate', async (t) => {
  const { manager } = commandFixture(t);
  t.mock.method(manager, 'get', async () => ({
    id: 'experiment',
    status: 'succeeded',
    output: { bestCandidateRef: 'best' },
  }));
  t.mock.method(manager.facts, 'read', async () => ({
    experimentId: 'experiment',
    artifactRef: 'artifact',
  }));
  const materialize = t.mock.method(
    manager.artifacts,
    'materialize',
    async () => undefined,
  );
  const destination = join(home, 'exported');
  assert.deepEqual(
    await manager.exportBestCandidate('experiment', destination),
    {
      schemaVersion: 'rsi.candidate-export/v1',
      experimentId: 'experiment',
      candidateRef: 'best',
      artifactRef: 'artifact',
      destination,
    },
  );
  assert.deepEqual(materialize.mock.calls[0].arguments, [
    'artifact',
    destination,
  ]);
});

test('Manager refuses a candidate from another experiment', async (t) => {
  const { manager } = commandFixture(t);
  t.mock.method(manager, 'get', async () => ({
    id: 'experiment',
    status: 'succeeded',
    output: { bestCandidateRef: 'best' },
  }));
  t.mock.method(manager.facts, 'read', async () => ({
    experimentId: 'other',
    artifactRef: 'artifact',
  }));
  const materialize = t.mock.method(
    manager.artifacts,
    'materialize',
    async () => undefined,
  );
  await assert.rejects(
    manager.exportBestCandidate('experiment', join(home, 'foreign')),
    /another experiment/,
  );
  assert.equal(materialize.mock.callCount(), 0);
});

test('Manager materializes the selected candidate file tree', async (t) => {
  const { manager } = commandFixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'rsi-export-candidate-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'source');
  await mkdir(source);
  await writeFile(
    join(source, 'input.py'),
    'def kernel_function(): return 1\n',
  );
  const artifactRef = await manager.artifacts.capture(source);
  await manager.facts.write('candidates', 'export-best', {
    experimentId: 'export-experiment',
    artifactRef,
  });
  await manager.facts.write('experiments', 'export-experiment', {
    id: 'export-experiment',
    status: 'succeeded',
    output: { bestCandidateRef: 'export-best' },
  });
  const destination = join(directory, 'candidate');
  const receipt = await manager.exportBestCandidate(
    'export-experiment',
    destination,
  );
  assert.equal(receipt.schemaVersion, 'rsi.candidate-export/v1');
  assert.equal(
    await readFile(join(destination, 'input.py'), 'utf8'),
    'def kernel_function(): return 1\n',
  );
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
    [['show', 'id', 'extra'], /too many arguments/, ' show'],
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
  const revisions = manager.reflection();
  t.mock.method(manager, 'reflection', () => revisions);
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
  const memories = manager.memory();
  t.mock.method(manager, 'memory', () => memories);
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
