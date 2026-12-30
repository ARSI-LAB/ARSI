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
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { createRuntime } from '../../src/runtime/context.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { createServer } from '../../src/entries/web/server.js';

const execute = promisify(execFile);
const cli = resolve('src/entries/cli/main.ts');
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
async function runCli(root: string, ...args: string[]): Promise<unknown> {
  const result = await execute(
    process.execPath,
    ['--import', tsx, cli, ...args],
    {
      cwd: root,
      env: { ...process.env, USERPROFILE: root, HOME: root },
      // A cold tsx and runtime load can exceed 30 seconds in parallel on Windows.
      timeout: 60000,
    },
  );
  return JSON.parse(result.stdout);
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'rsi-external-'));
  await mkdir(join(root, 'extension'));
  await writeFile(
    join(root, 'extension/index.mjs'),
    `
import { fileURLToPath } from 'node:url';
export async function register(registry) {
  registry.registerOperation({
    id: 'external.application',
    contract: registry.contract('contract.application'),
    configSchema: { type: 'object', additionalProperties: false },
    async create() {
      return {
        async execute(input, context) {
          if (input.action !== 'initialize') throw Error('Unexpected Application action');
          const artifact = await context.artifacts.putJson({ kind: 'file-tree', files: [] });
          return { action: input.action, capabilities: [], target: {},
            initialCandidateRef: await context.recordCandidate(artifact, null) };
        },
        async dispose() {},
      };
    },
  });
  registry.registerPolicy('external.policy', fileURLToPath(new URL('./policy', import.meta.url)));
}
`,
  );
  await mkdir(join(root, 'extension/policy'));
  await writeFile(
    join(root, 'extension/policy/policy.ts'),
    `
import {definePolicy} from 'arsi/policy';
export default definePolicy({ id: 'external.policy', async run(){ return {loaded:true}; } });
`,
  );
  await writeFile(
    join(root, 'recipe.yaml'),
    `schemaVersion: rsi.recipe/v1
id: external-recipe
policyExecution: { trust: strategy }
memory: false
reflection: false
application: { plugin: external.application, config: {} }
policy: { id: external.policy, config: {}, input: {} }
bindings: {}
budget: { operations: 5, elapsedWallMs: 30000 }
`,
  );
  return root;
}

test('a CLI-only workspace can export an offline starter and inspect its measurements', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-starter-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = async (...args: string[]) =>
    (await runCli(root, ...args)) as Record<string, unknown>;
  const catalog = await runCli(root, 'list', 'recipes');
  assert.ok(Array.isArray(catalog));
  const id = 'recipe.skill-search';
  const starter = catalog.find((entry) => entry.id === id);
  assert.equal(starter.policy, 'policy.skill-search');
  assert.equal(starter.output_schema.properties.measurementRef.type, 'string');

  const directory = join(root, 'my experiment');
  const recipe = join(directory, 'recipe.yaml');
  const extension = join(directory, 'extension');
  const exportArgs = ['recipe', 'export', id, '--to', directory];
  assert.deepEqual(await run(...exportArgs), {
    id,
    recipe,
    pluginDirs: [extension],
  });
  const flags = ['--plugin-dir', extension];
  const inspected = await run('recipe', 'inspect', recipe, ...flags);
  assert.equal(inspected.policy, starter.policy);
  assert.equal(inspected.application, 'application.harness');
  assert.equal(inspected.watchdog, 'basic');
  assert.equal(inspected.memory, false);
  assert.equal(inspected.reflection, false);
  assert.deepEqual(inspected.bindings, {
    proposer: 'proposer.skill-fixed',
    evaluator: 'evaluator.skill-text',
    selector: 'selector.metric',
  });
  assert.deepEqual(inspected.budget, starter.budget);
  assert.deepEqual(await runCli(root, 'list'), []);
  const executed = await run('run', recipe, '--id', 'offline', ...flags);
  assert.equal(executed.status, 'succeeded');
  const summary = await run('show', 'offline', '--summary');
  assert.equal(summary.status, 'succeeded');
  assert.equal(summary.policyRef, starter.policy);
  assert.equal(summary.recipe, undefined);
  const page = await run('measurements', 'offline', '--limit', '1');
  assert.equal(page.total, 2);
  assert.equal(page.nextOffset, 1);
  const last = await run('measurements', 'offline', '--offset', '1');
  assert.equal(last.nextOffset, null);
  assert.ok(Array.isArray(page.items) && Array.isArray(last.items));
  assert.deepEqual(
    [page.items[0], last.items[0]].map((item) => item.metrics[0].values.value),
    [0, 1],
  );
  assert.deepEqual(executed.output, {
    baselineMeasurementRef: page.items[0].ref,
    candidateRef: last.items[0].candidateRef,
    measurementRef: last.items[0].ref,
  });
  const items = await run(
    'measurements',
    'offline',
    '--items',
    last.items[0].ref,
  );
  assert.equal(items.total, 1);
  assert.ok(Array.isArray(items.items));
  assert.equal(items.items[0].item.id, 'prompt-check');
  assert.equal(items.items[0].metrics[0].values.value, 1);
  await assert.rejects(run('measurements', 'offline', '--items', 'missing'));

  await writeFile(recipe, 'user edits');
  await assert.rejects(
    run('recipe', 'inspect', recipe, ...flags),
    /expected object/,
  );
  await assert.rejects(run(...exportArgs), /EEXIST|already exists/);
  assert.equal(await readFile(recipe, 'utf8'), 'user edits');
  await assert.rejects(
    run('recipe', 'export', '../unknown', '--to', 'other'),
    /Unknown bundled Recipe/,
  );
});

test('the exported TS example checks and executes the selected local Policy', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-ts-starter-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await runCli(root, 'recipe', 'export', 'recipe.skill-search', '--to', 'demo');
  const flags = ['--plugin-dir', 'demo/extension'];
  const check = ['policy', 'check', 'demo/policy', '--recipe'];
  const recipe = 'demo/recipe.yaml';
  const checked = await runCli(root, ...check, recipe, ...flags);
  assert.partialDeepStrictEqual(checked, {
    valid: true,
    id: 'policy.skill-search',
  });
  await assert.rejects(
    runCli(
      root,
      'policy',
      'check',
      'demo/extension',
      '--recipe',
      recipe,
      ...flags,
    ),
    /different Policy|does not match|policy.ts|mismatch/,
  );
  assert.deepEqual(await runCli(root, 'list'), []);
  const result = await runCli(root, 'run', recipe, '--id', 'ts-demo', ...flags);
  const page = await runCli(root, 'measurements', 'ts-demo');
  assert.ok(page && typeof page === 'object' && 'items' in page);
  assert.ok(Array.isArray(page.items));
  const [baseline, winner] = page.items;
  assert.deepEqual(
    page.items.map((row) => row.metrics[0].values.value),
    [0, 1],
  );
  assert.partialDeepStrictEqual(result, {
    status: 'succeeded',
    recipe: { policy: { id: 'policy.skill-search' } },
    usage: { evaluationRuns: 2 },
    output: {
      baselineMeasurementRef: baseline.ref,
      measurementRef: winner.ref,
      candidateRef: winner.candidateRef,
    },
  });
});

test('CLI reports a missing operation factory while loading an external plugin', async (t) => {
  const directory = await mkdtemp(
    join(tmpdir(), 'rsi-incomplete-application-'),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, 'index.mjs'),
    `
export function register(registry) {
  registry.registerOperation({
    id: 'external.incomplete', contract: registry.contract('contract.application'), configSchema: {}
  });
}
`,
  );
  await assert.rejects(
    runCli(directory, 'catalog', '--plugin-dir', directory),
    /external\.incomplete.*create must be a function/,
  );
});

test('CLI loads external implementation and Policy for catalog, doctor and execution', async () => {
  const root = await fixture();
  const run = async (...args: string[]): Promise<Record<string, unknown>> =>
    (await runCli(root, ...args)) as Record<string, unknown>;
  try {
    const extension = join(root, 'extension');
    const catalog = await run('catalog', '--plugin-dir', extension);
    assert.ok(
      Array.isArray(catalog.plugins) &&
        catalog.plugins.includes('external.application'),
    );
    assert.ok(
      Array.isArray(catalog.policies) &&
        catalog.policies.includes('external.policy'),
    );
    const preflight = await run(
      'doctor',
      join(root, 'recipe.yaml'),
      '--json',
      '--plugin-dir',
      extension,
    );
    assert.equal(preflight.recipeId, 'external-recipe');
    assert.deepEqual(Object.keys(preflight).sort(), ['checks', 'recipeId']);
    assert.deepEqual(
      (preflight.checks as { id: string; status: string }[]).map(
        ({ id, status }) => [id, status],
      ),
      [
        ['recipe.validate', 'passed'],
        ['memory.status', 'unchecked'],
        ['reflection.status', 'unchecked'],
        ['application.plugin', 'unchecked'],
      ],
    );
    const executed = await run(
      'run',
      'recipe.yaml',
      '--id',
      'cli-run',
      '--plugin-dir',
      './extension',
    );
    assert.equal(executed.status, 'succeeded');
    assert.deepEqual(executed.output, {
      loaded: true,
    });
    // A second extension and a repeated directory exercise ordered loading and deduplication.
    await mkdir(join(root, 'second'));
    await writeFile(
      join(root, 'second/index.mjs'),
      `export function register(registry) {
      if (!registry.catalog().plugins.includes('external.application')) throw Error('Wrong load order');
    }`,
    );
    const program = await createRuntime({
      rootDirectory: root,
      directory: join(root, '.rsi'),
      pluginDirectories: [extension, join(root, 'second'), extension],
    });
    try {
      const server = await createServer(program);
      try {
        const response = await server.inject({ url: '/api/catalog' });
        assert.ok(response.json().policies.includes('external.policy'));
      } finally {
        await server.close();
      }
      const result = await program.manager.run(join(root, 'recipe.yaml'), {
        id: 'external-run',
      });
      assert.equal(result.status, 'succeeded');
      assert.deepEqual(result.output, { loaded: true });
    } finally {
      await program.dispose();
    }
    await assert.rejects(
      run('catalog', '--plugin-dir'),
      /--plugin-dir.*argument missing/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('failed extension registration reports its directory and disposes prior registrations', async () => {
  const root = await fixture();
  const registry = new Registry();
  try {
    await mkdir(join(root, 'broken'));
    await writeFile(
      join(root, 'broken/index.mjs'),
      `export async function register() { throw Error('registration failed'); }`,
    );
    await assert.rejects(
      createRuntime({
        registry,
        pluginDirectories: [join(root, 'extension'), join(root, 'broken')],
      }),
      (error) =>
        error instanceof Error &&
        error.message.includes('broken') &&
        error.cause instanceof Error &&
        error.cause.message === 'registration failed',
    );
    assert.deepEqual(registry.catalog(), { plugins: [], policies: [] });
    await mkdir(join(root, 'invalid'));
    await writeFile(
      join(root, 'invalid/index.mjs'),
      'export const unrelated = true;',
    );
    await assert.rejects(
      createRuntime({ pluginDirectories: [join(root, 'invalid')] }),
      /plugin directory/,
    );
    await assert.rejects(
      createRuntime({ pluginDirectories: [join(root, 'missing')] }),
      /plugin directory/,
    );
    await mkdir(join(root, 'collision'));
    await writeFile(
      join(root, 'collision/index.mjs'),
      `export function register(registry) { registry.registerPolicy('external.policy', 'unused.yaml'); }`,
    );
    await assert.rejects(
      createRuntime({
        pluginDirectories: [join(root, 'extension'), join(root, 'collision')],
      }),
      (error) =>
        error instanceof Error &&
        error.cause instanceof Error &&
        /Duplicate ID/.test(error.cause.message),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('home discovery loads extensions once and CLI describes schemas', async () => {
  const root = await fixture();
  try {
    const home = join(root, '.arsi');
    await mkdir(join(home, 'plugins'), { recursive: true });
    const { rename } = await import('node:fs/promises');
    await rename(join(root, 'extension'), join(home, 'plugins', 'demo'));
    const runtime = await createRuntime({
      homeDirectory: home,
      pluginDirectories: [join(home, 'plugins', 'demo')],
    });
    try {
      assert.ok(
        runtime.registry.catalog().plugins.includes('external.application'),
      );
    } finally {
      await runtime.dispose();
    }
    const run = (...args: string[]): Promise<unknown> => runCli(root, ...args);
    const plugins = (await run('list', 'plugins')) as {
      id: string;
      description: string | null;
      contract: string;
      input_schema: unknown;
      output_schema: unknown;
      config_schema: unknown;
      compatiblePolicies: { policy: string; binding: string }[];
    }[];
    const plugin = plugins.find((entry) => entry.id === 'external.application');
    assert.equal(plugin?.contract, 'contract.application');
    assert.ok(
      plugin?.input_schema && plugin.output_schema && plugin.config_schema,
    );
    assert.equal(plugin?.description, null);
    const policies = (await run('list', 'policies')) as {
      id: string;
      description?: string | null;
      defaultedInputs?: string[];
      require?: Record<
        string,
        {
          contract: string;
          plugins: string[];
          binding_schema?: unknown;
        }
      >;
    }[];
    for (const entry of [...plugins, ...policies]) {
      if (!entry.id.startsWith('external.'))
        assert.ok(entry.description?.trim(), entry.id);
    }
    assert.deepEqual(
      policies.find((entry) => entry.id === 'external.policy'),
      { id: 'external.policy' },
    );
    for (const policy of policies) {
      if (!policy.id.startsWith('external.')) assert.ok(policy.require);
      for (const [binding, slot] of Object.entries(policy.require ?? {})) {
        for (const id of slot.plugins) {
          const impl = plugins.find((entry) => entry.id === id);
          assert.equal(impl?.contract, slot.contract);
          assert.ok(
            impl?.compatiblePolicies.some(
              (match) =>
                match.policy === policy.id && match.binding === binding,
            ),
          );
        }
      }
    }
    const grid = policies.find((entry) => entry.id === 'policy.parameter-grid');
    assert.deepEqual(grid?.defaultedInputs, []);
    assert.deepEqual(grid?.require?.proposer?.plugins, ['proposer.grid']);
    const harness = policies.find((entry) => entry.id === 'policy.harness2');
    assert.deepEqual(harness?.defaultedInputs, []);
    const operator = policies.find(
      (entry) => entry.id === 'policy.operator-search',
    );
    assert.partialDeepStrictEqual(
      operator?.require?.deliverySelector?.binding_schema,
      {
        properties: { plugin: { const: 'selector.metric' } },
      },
    );
    assert.deepEqual(await run('list'), []);
    await assert.rejects(run('list', 'typo'), /invalid.*kind|Allowed choices/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('missing home is allowed, isolation disables discovery, and broken home extensions fail', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-home-'));
  try {
    const runtime = await createRuntime({ homeDirectory: root });
    await runtime.dispose();
    await mkdir(join(root, 'plugins', 'broken'), { recursive: true });
    await assert.rejects(
      createRuntime({ homeDirectory: root }),
      /Failed to load plugin directory/,
    );
    const isolated = await createRuntime({ homeDirectory: false });
    await isolated.dispose();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
