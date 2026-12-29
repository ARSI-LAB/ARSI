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

import { diagnoseBinding } from '../../src/runtime/doctor/index.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  realpath,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { Policy } from '../../src/runtime/policy/index.js';
import {
  FileArtifacts,
  FileFacts,
  FileWorkspaces,
} from '../../src/runtime/storage/index.js';
import { object } from '../../src/shared/json.js';
import type { DoctorContext } from '../../src/contracts/index.js';
import { mockAgentEnvironment } from '../fixtures/agent-execution.js';

const target = (path: string): JsonObject => ({
  schemaVersion: 'rsi.target/v1',
  id: 'doctor-fixture',
  entries: [
    { path, kind: 'file', description: 'Editable source', changes: ['modify'] },
  ],
});

function shortenDoctorDeadline(t: TestContext, timeoutMs: number): void {
  const schedule = globalThis.setTimeout;
  t.mock.method(
    globalThis,
    'setTimeout',
    (
      callback: (...args: unknown[]) => void,
      delay?: number,
      ...args: unknown[]
    ) => schedule(callback, delay === 60000 ? timeoutMs : delay, ...args),
  );
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), 'rsi-doctor-applications-'),
  );
  mockAgentEnvironment(t, { ARSI_CODEX_HOME: join(root, 'codex-home') });
  const baseline = join(root, 'baseline');
  await mkdir(baseline);
  await writeFile(
    join(baseline, 'input.py'),
    'def kernel_function(x):\n    return x\n',
  );
  const registry = new Registry();
  await registerBuiltins(registry);
  t.after(async () => {
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const artifacts = new FileArtifacts(join(root, 'artifacts'));
  const facts = new FileFacts(join(root, 'facts'));
  const workspaces = new FileWorkspaces(join(root, 'workspaces'), artifacts);
  const controller = new AbortController();
  const runtime = new RuntimeContext().extend({
    rootDirectory: root,
    dataDirectory: root,
    artifacts,
    facts,
    workspaces,
    signal: controller.signal,
    cleanup: new AbortController().signal,
    experimentId: 'doctor',
    callId: 'doctor',
    bindingId: 'probe',
    directory: root,
  });
  const config = {
    target: { schema: target('input.py') },
    baseline: { directory: baseline },
  };
  const kernelConfig = {
    ...config,
    format: 'triton-ascend',
    entryFile: 'input.py',
  };
  const policy = new Policy({
    schemaVersion: 'rsi.policy/v1',
    id: 'doctor.fixture',
    input_schema: { type: 'object' },
    output_schema: { type: 'object' },
    steps: [],
    output: {},
  });
  const recipe = await Recipe.fromJSON(
    {
      schemaVersion: 'rsi.recipe/v1',
      id: 'doctor-fixture',
      application: {
        plugin: 'application.kernel',
        config: kernelConfig,
      },
      policy: { id: policy.id },
    },
    registry,
    { sourcePath: join(root, 'recipe.yaml'), policy },
  );
  const run = async (pluginId: string, settings: JsonObject) => {
    const context: DoctorContext = {
      binding: {
        name: 'probe',
        pluginId,
        config: settings,
        definition: registry.get(pluginId),
      },
      recipe,
      registry,
      runtime,
      directory: root,
      signal: controller.signal,
    };
    return diagnoseBinding(registry, context);
  };
  return {
    root,
    baseline,
    config,
    kernelConfig,
    runtime,
    controller,
    run,
    registry,
    recipe,
  };
}

test('Codex Doctor verifies sandboxed command execution and the actual written file before passing', async (t) => {
  const { root, registry, recipe, runtime, controller } = await fixture(t);
  const executable = join(root, 'codex.mjs');
  await writeFile(
    executable,
    'process.exit(process.argv[2] === "--help" ? 0 : 1);',
  );
  const check = async (mode: string, named = false) => {
    const options = ['-c', 'windows.sandbox="unelevated"'];
    const methods: string[] = [];
    const proposer = named ? 'proposer.custom' : 'proposer.agent';
    const result = await diagnoseBinding(registry, {
      binding: {
        name: 'agent',
        pluginId: 'agent.codex',
        definition: registry.get('agent.codex'),
        config: { executable, options },
      },
      recipe: {
        application: recipe.application,
        policyConfig: {},
        bindings: {
          proposer: {
            name: 'proposer',
            pluginId: proposer,
            definition: registry.get('proposer.agent'),
            config: { agentRef: 'agent' },
          },
        },
      },
      registry,
      directory: root,
      signal: controller.signal,
      runtime: runtime.extend({
        async runAgentProcess(spec, onLine) {
          assert.equal(spec.env?.CODEX_HOME, join(root, 'codex-home'));
          assert.equal(spec.env?.CODEX_SQLITE_HOME, spec.env?.CODEX_HOME);
          assert.deepEqual(spec.args.slice(-2), options);
          const sent: JsonObject[] = [];
          const reply = async (message: JsonObject) => {
            await onLine(JSON.stringify(message), (request) => {
              const row = object(request);
              sent.push(row);
              methods.push(String(row.method));
            });
          };
          await reply({ id: 1, result: {} });
          const config: JsonObject = named
            ? { default_permissions: 'restricted' }
            : {};
          await reply({ id: 4, result: { config } });
          const start = object(sent.at(-1)?.params);
          assert.equal(start.approvalPolicy, 'never');
          assert.equal(start.sandbox, named ? undefined : 'workspace-write');
          assert.equal(start.ephemeral, true);
          if (mode === 'init-error') {
            await reply({
              id: 2,
              error: { code: -32603, message: 'setup helper: 1223 SECRET' },
            });
            return;
          }
          const sandbox = { type: 'workspaceWrite', networkAccess: false };
          await reply({
            id: 2,
            result: {
              thread: { id: 'ephemeral' },
              sandbox,
              approvalPolicy: 'never',
              activePermissionProfile: named ? { id: 'restricted' } : null,
            },
          });
          const request = sent.at(-1)!;
          assert.equal(request.method, 'command/exec');
          const params = object(request.params);
          assert.equal(params.cwd, start.cwd);
          assert.deepEqual(params.sandboxPolicy, named ? undefined : sandbox);
          assert.equal(
            params.permissionProfile,
            named ? 'restricted' : undefined,
          );
          assert.ok(Array.isArray(params.command));
          assert.match(
            params.command.join(' '),
            /doctor-input\.txt.*doctor-output\.txt/,
          );
          if (mode === 'handshake-only') return;
          if (mode === 'rpc-error') {
            await reply({
              id: request.id!,
              error: { code: -32601, message: 'SECRET' },
            });
            return;
          }
          const directory = String(params.cwd);
          const token = await readFile(
            join(directory, 'doctor-input.txt'),
            'utf8',
          );
          if (mode !== 'no-file')
            await writeFile(
              join(directory, 'doctor-output.txt'),
              mode === 'wrong-file' ? 'wrong' : token,
            );
          await reply({
            id: request.id!,
            result: {
              ...(mode === 'missing-exit'
                ? {}
                : {
                    exitCode:
                      mode === 'canceled' ? -1 : mode === 'nonzero' ? 7 : 0,
                  }),
              stdout: mode === 'wrong-stdout' ? 'wrong' : token,
              stderr:
                mode === 'canceled'
                  ? 'orchestrator_helper_launch_canceled: ShellExecuteExW failed to launch setup helper: 1223 SECRET'
                  : 'SECRET',
            },
          });
        },
      }),
    });
    const workspace = result.checks.find((c) => c.id === 'edit-workspace')!;
    assert.equal(
      workspace.status,
      mode === 'success' ? 'passed' : 'failed',
      JSON.stringify(result),
    );
    assert.doesNotMatch(workspace.reason ?? '', /SECRET/);
    if (mode === 'canceled' || mode === 'init-error')
      assert.match(workspace.reason ?? '', /1223/);
    if (mode === 'nonzero') assert.match(workspace.reason ?? '', /exit code 7/);
    assert.ok(!methods.includes('turn/start'));
    assert.ok(
      !(await readdir(root)).some((entry) => entry.startsWith('codex-edit-')),
    );
  };
  await check('success', true);
  for (const mode of [
    'success',
    'init-error',
    'rpc-error',
    'handshake-only',
    'canceled',
    'nonzero',
    'missing-exit',
    'wrong-stdout',
    'no-file',
    'wrong-file',
  ])
    await check(mode);
});

test('doctor verifies a configured kernel entry with an editable helper and reports a missing entry', async (t) => {
  const { baseline, kernelConfig, runtime, run } = await fixture(t);
  await mkdir(join(baseline, 'pkg'));
  await writeFile(
    join(baseline, 'pkg/entry.py'),
    'from helper import kernel_function\n',
  );
  await writeFile(
    join(baseline, 'helper.py'),
    'def kernel_function(x): return x\n',
  );
  await rm(join(baseline, 'input.py'));
  const settings = {
    ...kernelConfig,
    entryFile: 'pkg/entry.py',
    target: { schema: target('helper.py') },
  };
  const working = await run('application.kernel', settings);
  assert.deepEqual(
    working.checks.map(({ id, status }) => ({ id, status })),
    [
      { id: 'baseline', status: 'passed' },
      { id: 'verify-source', status: 'passed' },
      { id: 'acquire-instance', status: 'passed' },
    ],
  );
  assert.deepEqual(await readdir(runtime.workspaces.directory), []);
  assert.deepEqual(await runtime.facts.list('experiments'), []);
  assert.deepEqual(await runtime.facts.list('measurements'), []);
  await rm(join(baseline, 'pkg/entry.py'));
  const broken = await run('application.kernel', settings);
  assert.match(
    broken.checks.find((check) => check.id === 'baseline')?.reason ?? '',
    /pkg[/\\]entry.py/,
  );
  assert.equal(
    broken.checks.find((check) => check.id === 'acquire-instance')?.status,
    'unchecked',
  );
  assert.match(
    broken.checks.find(({ id }) => id === 'baseline')?.reason ?? '',
    /Restore the file or correct baseline\.pkg\/entry\.py/,
  );
  assert.deepEqual(await readdir(runtime.workspaces.directory), []);
});

test('doctor verifies native workflow lifecycle and links missing Target input to checks not run', async (t) => {
  const { baseline, runtime, run } = await fixture(t);
  await writeFile(join(baseline, 'workflow.yaml'), 'app: {}\nworkflow: {}\n');
  const config = {
    root: 'resources',
    harness: 'dify',
    target: { schema: target('workflow.yaml') },
    baseline: { directory: baseline },
  };
  const working = await run('application.harness', config);
  assert.deepEqual(
    working.checks.map(({ id, status }) => ({ id, status })),
    [
      { id: 'baseline', status: 'passed' },
      { id: 'verify-harness', status: 'passed' },
      { id: 'acquire-instance', status: 'passed' },
    ],
  );
  assert.deepEqual(await readdir(runtime.workspaces.directory), []);
  await rm(join(baseline, 'workflow.yaml'));
  const absent = await run('application.harness', config);
  assert.equal(
    absent.checks.find((check) => check.id === 'baseline')?.status,
    'failed',
  );
  assert.equal(
    absent.checks.find((check) => check.id === 'verify-harness')?.status,
    'unchecked',
  );
  assert.ok(
    absent.checks
      .find(({ id }) => id === 'baseline')
      ?.reason?.includes(join(baseline, 'workflow.yaml')),
  );
  await writeFile(join(baseline, 'workflow.yaml'), 'app: {}\nworkflow: {}\n');
  await writeFile(join(baseline, 'auth.json'), '{}\n');
  const malformed = await run('application.harness', config);
  const rejected = malformed.checks.find(
    (check) => check.id === 'verify-harness',
  );
  assert.equal(rejected?.status, 'failed');
  assert.match(rejected.reason ?? '', /auth\.json/u);
  assert.deepEqual(await readdir(runtime.workspaces.directory), []);
});

test('doctor checks local and remote inference launch inputs without starting the service', async (t) => {
  const { root, baseline, config, run } = await fixture(t);
  const local = {
    ...config,
    start: {
      argv: [process.execPath, '-e', 'throw new Error("must not launch")'],
    },
    endpoint: { model: 'fixture' },
  };
  assert.deepEqual(
    (await run('application.inference', local)).checks.map(
      ({ id, status }) => ({ id, status }),
    ),
    [
      { id: 'baseline', status: 'passed' },
      { id: 'launch-prerequisites', status: 'passed' },
      { id: 'credentials', status: 'passed' },
    ],
  );
  const brokenLocal = await run('application.inference', {
    ...local,
    start: { argv: ['rsi-doctor-absent-executable'] },
  });
  assert.match(
    brokenLocal.checks.find((check) => check.id === 'launch-prerequisites')
      ?.reason ?? '',
    /Executable is unavailable/,
  );
  const script = join(root, 'control.py');
  await writeFile(script, 'raise Exception("must not execute")\n');
  await writeFile(join(baseline, 'tuning.json'), '{}\n');
  const remote = {
    ...config,
    remote: { script, executable: process.execPath },
    endpoint: { model: 'fixture', origin: 'http://localhost:8080' },
  };
  assert.deepEqual(
    (await run('application.inference', remote)).checks.map(
      ({ id, status }) => ({ id, status }),
    ),
    [
      { id: 'baseline', status: 'passed' },
      { id: 'remote-executable', status: 'passed' },
      { id: 'launch-prerequisites', status: 'passed' },
      { id: 'credentials', status: 'passed' },
    ],
  );
  const invalidOrigin = await run('application.inference', {
    ...remote,
    endpoint: { model: 'fixture', origin: 'http://localhost:8080/service' },
  });
  assert.match(
    invalidOrigin.checks.find((check) => check.id === 'script')?.reason ?? '',
    /endpoint.origin/,
  );
  await rm(join(baseline, 'tuning.json'));
  const brokenRemote = await run('application.inference', remote);
  assert.equal(
    brokenRemote.checks.find((check) => check.id === 'launch-prerequisites')
      ?.status,
    'failed',
  );
  assert.match(
    brokenRemote.checks.find(({ id }) => id === 'launch-prerequisites')
      ?.reason ?? '',
    /Restore the file or correct remote\.parametersFile/,
  );
});

test('doctor resolves Pi model references and token limits without inference or secret output', async (t) => {
  const { run } = await fixture(t);
  const requests: {
    url: string;
    method: string;
    authorization: string | null;
  }[] = [];
  let status = 200;
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        authorization: new Headers(init?.headers).get('authorization'),
      });
      return new Response(JSON.stringify({ data: [{ id: 'fixture' }] }), {
        status,
      });
    },
  );
  const name = 'RSI_DOCTOR_FIXTURE_KEY';
  const previous = process.env[name];
  process.env[name] = 'fixture-secret-never-print';
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
  const config = {
    model: 'fixture',
    base_url: 'http://localhost:8080/v1',
    api_key: '${RSI_DOCTOR_FIXTURE_KEY}',
    contextWindow: 100,
    maxTokens: 50,
  };
  const working = await run('agent.pi', config);
  assert.equal(working.checks[0].status, 'passed');
  assert.equal(
    working.checks.find((check) => check.id === 'model-access')?.status,
    'passed',
  );
  assert.match(
    String(
      working.checks.find((check) => check.id === 'model-access')?.details
        ?.observation ?? '',
    ),
    /Proposal.*fixture/,
  );
  assert.deepEqual(requests, [
    {
      url: 'http://localhost:8080/v1/models',
      method: 'GET',
      authorization: 'Bearer fixture-secret-never-print',
    },
  ]);
  status = 403;
  const denied = await run('agent.pi', config);
  assert.equal(
    denied.checks.find((check) => check.id === 'model-access')?.status,
    'failed',
  );
  assert.match(
    denied.checks.find((check) => check.id === 'model-access')?.reason ?? '',
    /Proposal.*denied.*API key/,
  );
  const tooLarge = await run('agent.pi', { ...config, maxTokens: 101 });
  assert.match(
    tooLarge.checks[0].reason ?? '',
    /maxTokens must not exceed contextWindow/,
  );
  delete process.env[name];
  const absent = await run('agent.pi', config);
  assert.match(absent.checks[0].reason ?? '', /RSI_DOCTOR_FIXTURE_KEY/);
  assert.ok(!JSON.stringify(absent).includes('fixture-secret-never-print'));
  assert.equal(
    absent.checks.find((check) => check.id === 'model-access')?.status,
    'unchecked',
  );
  assert.equal(
    requests.length,
    2,
    'invalid configuration must not send a model request',
  );
  assert.ok(
    !JSON.stringify([working, denied]).includes('fixture-secret-never-print'),
  );
});

test('doctor invokes native Codex diagnostics with configured model and inherited environment without claiming model discovery', async (t) => {
  mockAgentEnvironment(t, { RSI_TEST_CODEX_DOCTOR_MODEL: 'proposal-model' });
  const { root, run } = await fixture(t);
  const executable = join(root, 'fake-codex.mjs');
  const calls = join(root, 'codex-calls.jsonl');
  const report = {
    schemaVersion: 1,
    overallStatus: 'ok',
    checks: {
      'config.load': { status: 'ok' },
      'network.provider_reachability': {
        status: 'ok',
        details: { credentials: 'private-native-store-secret' },
      },
    },
  };
  await writeFile(
    executable,
    `import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, cwd: process.cwd(), marker: existsSync(join(process.cwd(), '.rsi-project')), path: process.env.PATH, home: process.env.CODEX_HOME, sqlite: process.env.CODEX_SQLITE_HOME }) + '\\n');
if (args[0] === '--help') process.stdout.write('Commands:\\n  doctor  Diagnose local health\\n');
else if (args[0] === 'doctor' && args[1] === '--help') process.stdout.write('Options:\\n  --json Emit redacted JSON\\n  --network-only Probe provider connections\\n');
else if (args.includes('doctor') && args.includes('--json')) process.stdout.write(${JSON.stringify(JSON.stringify(report))});
else throw new Error('No model inference or session may start');
`,
  );
  const result = await run('agent.codex', {
    executable,
    options: [
      '--config=model="${RSI_TEST_CODEX_DOCTOR_MODEL}"',
      '-c',
      'model_reasoning_effort="high"',
      '-cmodel_verbosity="low"',
    ],
  });
  assert.equal(
    result.checks.find((check) => check.id === 'options')?.status,
    'passed',
  );
  assert.equal(
    result.checks.find((check) => check.id === 'doctor')?.status,
    'passed',
  );
  assert.match(
    String(
      result.checks.find((check) => check.id === 'doctor')?.details
        ?.observation ?? '',
    ),
    /reached the configured model service/,
  );
  assert.equal(
    result.checks.find((check) => check.id === 'model-access')?.status,
    'unchecked',
  );
  assert.ok(!JSON.stringify(result).includes('private-native-store-secret'));
  const invocations = (await readFile(calls, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => object(JSON.parse(line)));
  assert.deepEqual(
    invocations.map((call) => call.args),
    [
      ['--help'],
      ['doctor', '--help'],
      [
        '-c',
        'project_root_markers=[".rsi-project"]',
        '--config=model="proposal-model"',
        '-c',
        'model_reasoning_effort="high"',
        '-cmodel_verbosity="low"',
        'doctor',
        '--json',
        '--network-only',
      ],
    ],
  );
  assert.ok(invocations.every((call) => call.path === process.env.PATH));
  assert.ok(
    invocations.every(
      (call) =>
        call.home === join(root, 'codex-home') && call.sqlite === call.home,
    ),
  );
  assert.ok(invocations.slice(0, 2).every((call) => call.cwd === root));
  const directory = invocations[2].cwd;
  assert.equal(typeof directory, 'string');
  assert.ok(
    typeof directory === 'string' &&
      directory.startsWith(join(root, 'codex-doctor-')),
  );
  assert.equal(invocations[2].marker, true);
  if (typeof directory === 'string')
    await assert.rejects(readdir(directory), /ENOENT/);
  const absent = await run('agent.codex', {
    executable: join(root, 'missing-codex.exe'),
  });
  assert.equal(absent.checks[0].status, 'failed');
  assert.match(absent.checks[0].reason ?? '', /missing-codex/);
});

test('doctor validates Codex options without sending an unsupported native diagnostic subcommand', async (t) => {
  mockAgentEnvironment(t, {
    RSI_TEST_CODEX_LEGACY_MODEL: 'legacy-model',
    RSI_TEST_CODEX_LEGACY_MISSING: undefined,
    RSI_TEST_CODEX_LEGACY_RESERVED: '--listen=off',
  });
  const { root, run } = await fixture(t);
  const executable = join(root, 'legacy-codex.mjs');
  const calls = join(root, 'legacy-calls.jsonl');
  await writeFile(
    executable,
    `import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
if (args.length !== 1 || args[0] !== '--help') throw new Error('Must not send a prompt');
process.stdout.write('Commands:\\n  exec  Run Codex\\n');
`,
  );
  const cases = [
    {
      option: '--config=model="${RSI_TEST_CODEX_LEGACY_MODEL}"',
      expectedFailure: undefined,
    },
    {
      option: '${RSI_TEST_CODEX_LEGACY_MISSING}',
      expectedFailure: /options\[0\].*RSI_TEST_CODEX_LEGACY_MISSING/,
    },
    {
      option: '${RSI_TEST_CODEX_LEGACY_RESERVED}',
      expectedFailure: /options.*\/0.*must match pattern/,
    },
  ];
  for (const { option, expectedFailure } of cases) {
    await t.test(option, async () => {
      const result = await run('agent.codex', {
        executable,
        options: [option],
      });
      const check = result.checks.find(({ id }) => id === 'options');
      assert.equal(check?.status, expectedFailure ? 'failed' : 'passed');
      if (expectedFailure) assert.match(check?.reason ?? '', expectedFailure);
      assert.equal(
        result.checks.find(({ id }) => id === 'doctor')?.status,
        'unchecked',
      );
      assert.equal(
        result.checks.find(({ id }) => id === 'model-access')?.status,
        'unchecked',
      );
    });
  }
  assert.equal(
    await readFile(calls, 'utf8'),
    '["--help"]\n'.repeat(cases.length),
  );
});

test('doctor reports Codex native failures and invalid output without exposing credential-store diagnostics', async (t) => {
  const { root, run } = await fixture(t);
  const executable = join(root, 'broken-codex.mjs');
  for (const body of [
    `process.stdout.write(JSON.stringify({ schemaVersion: 1, overallStatus: 'error', checks: { 'auth.credentials': { status: 'error', details: { token: 'private-native-store-secret' } } } }));`,
    `process.stdout.write('invalid-json private-native-store-secret');`,
    `process.stderr.write('private-native-store-secret'); process.exitCode = 1;`,
  ]) {
    await writeFile(
      executable,
      `const args = process.argv.slice(2);
if (args[0] === '--help') process.stdout.write('Commands:\\n  doctor  Diagnose local health\\n');
else if (args[1] === '--help') process.stdout.write('Options:\\n  --json Emit report\\n');
else if (args.includes('doctor') && args.includes('--json')) { ${body} }
else throw new Error('Must not run inference');
`,
    );
    const result = await run('agent.codex', { executable });
    assert.equal(
      result.checks.find((check) => check.id === 'doctor')?.status,
      'failed',
    );
    assert.ok(!JSON.stringify(result).includes('private-native-store-secret'));
  }
  await writeFile(
    executable,
    `process.stderr.write('private-native-store-secret'); process.exitCode = 1;`,
  );
  const unavailable = await run('agent.codex', { executable });
  assert.equal(unavailable.checks[0].status, 'failed');
  assert.ok(
    !JSON.stringify(unavailable).includes('private-native-store-secret'),
  );
});

test('doctor does not infer Codex network access from successful local-only diagnostics', async (t) => {
  const { root, run } = await fixture(t);
  const executable = join(root, 'local-codex.mjs');
  await writeFile(
    executable,
    `const args = process.argv.slice(2);
if (args[0] === '--help') process.stdout.write('Commands:\\n  doctor  Diagnose local health\\n');
else if (args[1] === '--help') process.stdout.write('Options:\\n  --json Emit report\\n');
else process.stdout.write(JSON.stringify({ schemaVersion: 1, overallStatus: 'ok', checks: { 'config.load': { status: 'ok' } } }));
`,
  );
  const result = await run('agent.codex', { executable });
  assert.match(
    String(
      result.checks.find((check) => check.id === 'doctor')?.details
        ?.observation ?? '',
    ),
    /native health checks/,
  );
  assert.equal(
    result.checks.find((check) => check.id === 'model-access')?.status,
    'unchecked',
  );
});

test('doctor cancels the Codex diagnostic process at its check deadline', async (t) => {
  const { root, run } = await fixture(t);
  const executable = join(root, 'hanging-codex.mjs');
  await writeFile(
    executable,
    `const args = process.argv.slice(2);
if (args[0] === '--help') process.stdout.write('Commands:\\n  doctor  Diagnose local health\\n');
else if (args[1] === '--help') process.stdout.write('Options:\\n  --json Emit report\\n');
else setInterval(() => {}, 1000);
`,
  );
  shortenDoctorDeadline(t, 1000);
  const result = await run('agent.codex', { executable });
  assert.equal(
    result.checks.find((check) => check.id === 'doctor')?.status,
    'failed',
  );
  assert.match(
    result.checks.find((check) => check.id === 'doctor')?.reason ?? '',
    /timed out|cancelled/,
  );
  assert.ok(
    !(await readdir(root)).some((entry) => entry.startsWith('codex-doctor-')),
  );
});

test('doctor disposes a cancelled application acquisition and leaves no workspace', async (t) => {
  const { kernelConfig, runtime, controller, run } = await fixture(t);
  const create = runtime.workspaces.create.bind(runtime.workspaces);
  let calls = 0;
  runtime.workspaces.create = async (...args) => {
    const result = await create(...args);
    if (++calls === 2)
      controller.abort(new Error('cancelled after materialization'));
    return result;
  };
  await assert.rejects(
    run('application.kernel', kernelConfig),
    /cancelled after materialization/,
  );
  assert.deepEqual(await readdir(runtime.workspaces.directory), []);
  assert.ok(
    (await runtime.facts.list('instances')).every(
      (instance) => instance.status === 'released',
    ),
  );
});

test('doctor releases an application lease after its probe deadline while the command remains active', async (t) => {
  const { kernelConfig, runtime, controller, run } = await fixture(t);
  const create = runtime.workspaces.create.bind(runtime.workspaces);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  runtime.workspaces.create = async (...args) => {
    const result = await create(...args);
    if (++calls === 2) t.mock.timers.tick(60_000);
    return result;
  };
  const result = await run('application.kernel', kernelConfig);
  assert.match(
    result.checks.find((check) => check.id === 'acquire-instance')?.reason ??
      '',
    /timed out/i,
  );
  assert.equal(controller.signal.aborted, false);
  assert.equal(result.checks.length, 3);
  assert.deepEqual(await readdir(runtime.workspaces.directory), []);
  assert.ok(
    (await runtime.facts.list('instances')).every(
      (instance) => instance.status === 'released',
    ),
  );
});

test('doctor retains release failure and unconfirmed cleanup in its first failed instance check', async (t) => {
  const { kernelConfig, runtime, run } = await fixture(t);
  const release = runtime.workspaces.release.bind(runtime.workspaces);
  let calls = 0;
  t.mock.method(runtime.workspaces, 'release', async (ref: string) => {
    if (++calls === 2) throw new Error('release-probe-fixture');
    await release(ref);
  });
  const result = await run('application.kernel', kernelConfig);
  assert.equal(result.checks.length, 3);
  assert.deepEqual(
    result.checks.map(({ id, status }) => ({ id, status })),
    [
      { id: 'baseline', status: 'passed' },
      { id: 'verify-source', status: 'passed' },
      { id: 'acquire-instance', status: 'failed' },
    ],
  );
  assert.match(result.checks[2].reason ?? '', /release-probe-fixture/);
  assert.match(result.checks[2].reason ?? '', /release was not confirmed/);
  assert.ok(
    (await runtime.facts.list('instances')).every(
      (instance) => instance.status === 'released',
    ),
  );
  assert.deepEqual(await readdir(runtime.workspaces.directory), []);
});

test('Harness Doctor checks the assembled project and supplies the captured baseline during acquisition', async (t) => {
  const { baseline, run } = await fixture(t);
  const resources = join(baseline, '..', 'resources');
  await mkdir(join(resources, 'skills', 'verify'), { recursive: true });
  const path = 'skills/verify/SKILL.md';
  await writeFile(
    join(resources, path),
    '---\nname: verify\ndescription: Inspect the result\n---\nCheck twice.\n',
  );
  const config = {
    root: 'project',
    harness: 'custom',
    baseline: { directory: baseline },
    resources,
    authoredResources: true,
    target: { schema: target('resources/' + path) },
  };
  const report = await run('application.harness', config);
  for (const id of ['baseline', 'verify-harness', 'acquire-instance']) {
    const check = report.checks.find((check) => check.id === id);
    assert.equal(check?.status, 'passed', check?.reason);
  }
  const missing = await run('application.harness', {
    ...config,
    target: { schema: target('resources/skills/missing/SKILL.md') },
  });
  assert.equal(
    missing.checks.find((check) => check.id === 'baseline')?.status,
    'failed',
  );
});
