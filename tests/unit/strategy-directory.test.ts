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
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { applicationContract } from '../../src/contracts/index.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { Registry } from '../../src/runtime/registry/index.js';

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'strategy-'));
  const sourcePath = join(root, 'recipe.yaml');
  const directory = join(root, 'search');
  const runtimeDirectory = join(root, '.rsi');
  const registry = new Registry();
  t.after(async () => {
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(directory);
  registry.registerOperation({
    id: 'application.fixture',
    contract: applicationContract,
    configSchema: { type: 'object' },
    async create() {
      throw new Error('Unexpected execution');
    },
  });
  const data = {
    schemaVersion: 'rsi.recipe/v1',
    id: 'trusted',
    application: { plugin: 'application.fixture' },
    policy: { path: './search' },
    memory: false,
    reflection: false,
    watchdog: false,
  };
  const load = async (changes: Record<string, unknown> = {}) => {
    const result = await Recipe.fromJSON(
      { ...data, policyExecution: { trust: 'strategy' }, ...changes },
      registry,
      { sourcePath, runtimeDirectory },
    );
    if (result.localRegistry) t.after(() => result.localRegistry?.dispose());
    return result;
  };
  return {
    root,
    sourcePath,
    directory,
    runtimeDirectory,
    registry,
    data,
    load,
  };
}

test('Strategy loading authorizes execution before running policy or bindings modules', async (t) => {
  const { directory, root, load, registry, sourcePath, data } = await setup(t);
  const probe = join(root, 'executed');
  await writeFile(
    join(directory, 'policy.ts'),
    `
    import { writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(probe)}, 'ran');
    export default {id:'policy.test', async run() { return {} } };
  `,
  );
  await assert.rejects(
    Recipe.fromJSON(data, registry, { sourcePath }),
    /policyExecution/,
  );
  await assert.rejects(
    load({ policyExecution: { trust: 'cooperative' }, reflection: true }),
    /policyExecution/,
  );
  const { Policy } = await import('../../src/runtime/policy/policy.js');
  await assert.rejects(
    Policy.load(directory, registry, JSON.parse('{"trust":true}')),
    /Explicit Strategy trust/,
  );
  await assert.rejects(access(probe), { code: 'ENOENT' });
  const recipe = await load();
  assert.equal(recipe.policy.id, 'policy.test');
  assert.equal(await readFile(probe, 'utf8'), 'ran');
});

test('Strategy snapshots preserve included modules, fail closed on links and restore without the original directory', async (t) => {
  const { root, directory, load, runtimeDirectory, registry } = await setup(t);
  await mkdir(join(root, 'shared'));
  await writeFile(
    join(root, 'shared/data.ts'),
    "export const id = 'policy.test'",
  );
  await writeFile(
    join(directory, 'policy.ts'),
    `
    import { definePolicy } from 'arsi/policy';
    import { id } from '../shared/data.js';
    export default definePolicy({ id, async run() { return {} } });
  `,
  );
  await writeFile(join(directory, '.env'), 'PRIVATE=SECRET');
  await writeFile(join(directory, 'ignored.txt'), 'private');
  await writeFile(join(directory, '.gitignore'), 'policy.ts');
  const settings = {
    policy: {
      path: './search',
      include: ['../shared'],
      exclude: ['ignored.txt'],
    },
  };
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(join(root, 'shared'), join(directory, 'escape'), linkType);
  await assert.rejects(load(settings), /symlink|symbolic link/i);
  await rm(join(directory, 'escape'));
  await symlink(join(root, 'shared'), join(root, 'alias'), linkType);
  await assert.rejects(
    load({ policy: { path: './search', include: ['../alias/data.ts'] } }),
    /symbolic link/i,
  );
  await rm(join(root, 'alias'));
  const result = await load(settings);
  assert.equal(result.policy.id, 'policy.test');
  assert.ok(result.strategySource);
  assert.doesNotMatch(
    JSON.stringify(result.strategySource),
    /ignored\.txt|\.env/,
  );
  await rm(directory, { recursive: true });
  await rm(join(root, 'shared'), { recursive: true });
  const { restoreStrategyDirectory, exportStrategyDirectory } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  const restored = await restoreStrategyDirectory(
    result.strategySource,
    registry,
    runtimeDirectory,
  );
  assert.equal(restored.policy.id, 'policy.test');
  await restored.registry.dispose();
  const exported = await exportStrategyDirectory(
    result.strategySource,
    join(root, 'copy'),
  );
  const reloaded = await load({ policy: { path: exported.directory } });
  assert.equal(reloaded.policy.id, 'policy.test');
});

test('Recipe overrides, resources and shared plugin identity survive export without the original Recipe', async (t) => {
  const { directory, root, load } = await setup(t);
  await writeFile(
    join(directory, 'policy.ts'),
    `
    import {definePolicy} from 'arsi/policy';
    export default definePolicy({id:'policy.test',config:{limit:2},async run(){return {}}});
  `,
  );
  await writeFile(
    join(directory, 'bindings.ts'),
    `
    import {defineBindings,definePlugin} from 'arsi/policy';
    const plugin=definePlugin({
      id:'test.worker',
      configSchema:{type:'object',properties:{prompt:{type:'string','x-rsi-path':'file'}}},
      async execute(input){return input}
    });
    export default defineBindings({
      first:{plugin,config:{prompt:'./base.md',options:{a:1,b:2}}},
      second:{plugin,config:{prompt:'./base.md'}}
    });
  `,
  );
  await writeFile(join(directory, 'base.md'), 'base');
  await writeFile(join(root, 'local.md'), 'local');
  const original = await load({
    policy: { path: './search', config: { limit: 5 } },
    bindings: {
      first: { config: { prompt: './local.md', options: { b: 4 } } },
    },
  });
  assert.ok(original.strategySource);
  assert.equal(
    original.bindings.first.pluginId,
    original.bindings.second.pluginId,
  );
  const { exportStrategyDirectory } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  const saved = await exportStrategyDirectory(
    original.strategySource,
    join(root, 'exported'),
  );
  await rm(join(root, 'local.md'));
  await rm(directory, { recursive: true });
  const reloaded = await load({ policy: { path: saved.directory } });
  assert.equal(reloaded.policyConfig.limit, 5);
  assert.equal(
    reloaded.bindings.first.pluginId,
    original.bindings.first.pluginId,
  );
  assert.deepEqual(reloaded.bindings.first.config.options, { a: 1, b: 4 });
  assert.equal(
    await readFile(String(reloaded.bindings.first.config.prompt), 'utf8'),
    'local',
  );
  assert.equal(
    await readFile(String(reloaded.bindings.second.config.prompt), 'utf8'),
    'base',
  );
  await assert.rejects(
    exportStrategyDirectory(original.strategySource, saved.directory),
    { code: 'EEXIST' },
  );
});

test('invalid types are reported before top-level code executes', async (t) => {
  const { directory, root, registry, runtimeDirectory } = await setup(t);
  const marker = join(root, 'executed');
  await writeFile(
    join(directory, 'policy.ts'),
    `
   import {writeFileSync} from 'node:fs';
   writeFileSync(${JSON.stringify(marker)},'ran');
   const invalid: number = 'oops';
   export default {async run(){return {}}};
 `,
  );
  const { loadStrategyDirectory } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  await assert.rejects(
    loadStrategyDirectory(directory, registry, {
      trust: 'strategy',
      runtimeDirectory,
      check: true,
    }),
    /TS2322/,
  );
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('dependency changes require permissions and a local package installs only in the isolated Strategy', async (t) => {
  const { directory, registry, runtimeDirectory, load } = await setup(t);
  await writeFile(
    join(directory, 'policy.ts'),
    "export default {id:'policy.test',async run(){return {}}}",
  );
  const initial = await load();
  const { loadStrategyDirectory } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  await mkdir(join(directory, 'local'));
  await writeFile(
    join(directory, 'local/package.json'),
    JSON.stringify({
      name: 'fixture-package',
      version: '1.0.0',
      type: 'module',
      main: 'index.js',
    }),
  );
  await writeFile(
    join(directory, 'local/index.js'),
    "export default 'policy.test'",
  );
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'example',
      dependencies: { 'fixture-package': 'file:./local' },
    }),
  );
  await writeFile(
    join(directory, 'policy.ts'),
    "import id from 'fixture-package';export default {id,async run(){return {}}}",
  );
  await assert.rejects(
    loadStrategyDirectory(directory, registry, {
      trust: 'strategy',
      runtimeDirectory,
      parent: initial.strategySource,
    }),
    /locked cannot change/,
  );
  await assert.rejects(load(), /locked requires/);
  await assert.rejects(
    load({ permissions: { dependencies: 'registry' } }),
    /registry cannot install/,
  );
  const revised = await load({ permissions: { dependencies: 'unrestricted' } });
  assert.equal(revised.policy.id, 'policy.test');
  assert.match(JSON.stringify(revised.strategySource), /pnpm-lock.yaml/);
  await assert.rejects(access(join(directory, 'node_modules')), {
    code: 'ENOENT',
  });
  await assert.rejects(access(join(directory, 'pnpm-lock.yaml')), {
    code: 'ENOENT',
  });
});

test('locked revisions can edit package metadata and formatting without changing installation or resolution', async (t) => {
  const { directory, registry, runtimeDirectory, load } = await setup(t);
  const { loadStrategyDirectory } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  await writeFile(
    join(directory, 'policy.ts'),
    "export default {id:'policy.test',async run(){return {}}}",
  );
  const file = join(directory, 'package.json');
  const imports = { '#helper': { node: './node.js', default: './other.js' } };
  const scripts = { test: 'node --test' };
  await writeFile(
    file,
    JSON.stringify({ imports, scripts, description: 'old' }),
  );
  const initial = await load();
  await writeFile(
    join(directory, 'config.json'),
    JSON.stringify({ policy: {}, bindings: {} }),
  );
  const revise = () =>
    loadStrategyDirectory(directory, registry, {
      trust: 'strategy',
      runtimeDirectory,
      parent: initial.strategySource,
    });
  const metadata = {
    description: 'new',
    license: 'Apache-2.0',
    scripts,
    imports,
  };
  await writeFile(file, JSON.stringify(metadata, null, 2));
  const accepted = await revise();
  t.after(() => accepted.registry.dispose());
  assert.equal(accepted.policy.id, 'policy.test');

  for (const change of [
    { dependencies: { sample: 'file:./other' } },
    { scripts: { postinstall: 'node install.cjs' } },
    { pnpm: { overrides: { sample: '1.0.0' } } },
    { packageManager: 'pnpm@10.0.0' },
    { imports: { '#helper': { default: './other.js', node: './node.js' } } },
  ]) {
    await writeFile(file, JSON.stringify({ ...metadata, ...change }));
    await assert.rejects(revise(), /locked cannot change package.json/);
  }
  await writeFile(file, JSON.stringify(metadata));
  await writeFile(
    join(directory, 'pnpm-lock.yaml'),
    'lockfileVersion: "9.0"\n',
  );
  await assert.rejects(revise(), /locked cannot change pnpm-lock.yaml/);
});

test('local declarations cannot bind a system component through another name or use a host dependency', async (t) => {
  const { directory, load } = await setup(t);
  const path = join(directory, 'policy.ts');
  await writeFile(
    path,
    "export default {bindings:{innocent:{plugin:'application.fixture'}},async run(){return {}}}",
  );
  await assert.rejects(load(), /System component/);
  await writeFile(
    path,
    "import {parse} from 'yaml'; export default {id:parse('test'),async run(){return {}}}",
  );
  await assert.rejects(load(), /Undeclared Strategy package/);
  await writeFile(path, 'export default {async run(){return {}}}');
  await assert.rejects(
    load({ policy: { path: './search/policy.ts' } }),
    /directory/,
  );
  await writeFile(
    join(directory, 'config.json'),
    JSON.stringify({ endpoint: 'https://user:secret@example.invalid/' }),
  );
  await assert.rejects(load(), /credential/);
});

test('a retry with a different directory or dependency level refuses the locked graph before initialization', async (t) => {
  const {
    root,
    directory,
    registry,
    sourcePath,
    runtimeDirectory,
    data,
    load,
  } = await setup(t);
  const marker = join(root, 'marker');
  await writeFile(
    join(directory, 'policy.ts'),
    `
   import {writeFileSync} from 'node:fs';
   writeFileSync(${JSON.stringify(marker)},'ran');
   export default {id:'policy.test',async run(){return {}}};
 `,
  );
  const lockedStrategy = (await load()).strategySource;
  await rm(marker);
  for (const changes of [
    { policy: { path: './different' } },
    { permissions: { dependencies: 'unrestricted' } },
  ]) {
    await assert.rejects(
      Recipe.fromJSON(
        { ...data, policyExecution: { trust: 'strategy' }, ...changes },
        registry,
        { sourcePath, runtimeDirectory, lockedStrategy },
      ),
      /locked Strategy/,
    );
  }
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('registry changes regenerate the lock in staging without running lifecycle scripts', async (t) => {
  const { root, directory, load } = await setup(t);
  await writeFile(
    join(directory, 'policy.ts'),
    "export default {id:'policy.test',async run(){return {}}}",
  );
  const marker = join(root, 'lifecycle');
  await writeFile(
    join(directory, 'install.cjs'),
    `require('fs').writeFileSync(${JSON.stringify(marker)},'installed');`,
  );
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'sample',
      version: '1.0.0',
      scripts: { postinstall: 'node install.cjs' },
    }),
  );
  await writeFile(
    join(directory, 'pnpm-lock.yaml'),
    'lockfileVersion: "9.0"\n',
  );
  const result = await load({ permissions: { dependencies: 'registry' } });
  assert.ok(result.strategySource);
  const { exportStrategyDirectory } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  const saved = await exportStrategyDirectory(
    result.strategySource,
    join(root, 'copy'),
  );
  const restored = await load({ policy: { path: saved.directory } });
  assert.equal(restored.policy.id, 'policy.test');
  assert.match(
    await readFile(join(saved.directory, 'pnpm-lock.yaml'), 'utf8'),
    /importers:/,
  );
  assert.equal(
    await readFile(join(directory, 'pnpm-lock.yaml'), 'utf8'),
    'lockfileVersion: "9.0"\n',
  );
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('Strategy tests run only on request from a frozen copy and leave the checked source untouched', async (t) => {
  const { directory, root, load } = await setup(t);
  const { testStrategy } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  const probe = join(root, 'observed');
  await writeFile(
    join(directory, 'policy.ts'),
    `
    import {definePolicy} from 'arsi/policy';
    export default definePolicy({id:'policy.test',async run(){return {value:7}}});
  `,
  );
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({ scripts: { test: 'exit 1' } }),
  );
  const empty = await load();
  const signal = new AbortController().signal;
  assert.equal((await testStrategy(empty.strategySource!, signal)).ok, false);
  const folder = join(directory, 'tests', 'basic');
  await mkdir(folder, { recursive: true });
  const file = join(folder, 'example.test.ts');
  await writeFile(
    file,
    `
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import {writeFileSync} from 'node:fs';
    import policy from '../../policy.js';
    test('test a local policy',()=>{
      assert.equal(policy.id,'policy.test');
      writeFileSync(${JSON.stringify(probe)}, process.cwd());
      writeFileSync('policy.ts','edited in temporary directory');
    });
  `,
  );
  const checked = await load();
  await assert.rejects(access(probe), { code: 'ENOENT' });
  await writeFile(
    file,
    `import test from 'node:test'; test('fails',()=>{throw new Error('private diagnostics')})`,
  );
  const result = await testStrategy(checked.strategySource!, signal);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.files, ['tests/basic/example.test.ts']);
  const workspace = await readFile(probe, 'utf8');
  assert.notEqual(workspace, directory);
  await assert.rejects(access(workspace), { code: 'ENOENT' });
  assert.match(await readFile(join(directory, 'policy.ts'), 'utf8'), /value:7/);
  const failed = await testStrategy((await load()).strategySource!, signal);
  assert.equal(failed.ok, false);
  assert.doesNotMatch(JSON.stringify(failed), /private diagnostics/);
});

test('Strategy tests propagate cancellation and remove the temporary workspace', async (t) => {
  const { directory, root, load } = await setup(t);
  const { testStrategy } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  const probe = join(root, 'started');
  await writeFile(
    join(directory, 'policy.ts'),
    "export default {id:'policy.test',async run(){return {}}};",
  );
  await mkdir(join(directory, 'tests'));
  await writeFile(
    join(directory, 'tests', 'waiting.test.ts'),
    `
    import test from 'node:test';
    import {writeFileSync} from 'node:fs';
    test('wait',async()=>{
      writeFileSync(${JSON.stringify(probe)},process.cwd());
      await new Promise(resolve => setTimeout(resolve,60_000));
    });
  `,
  );
  const controller = new AbortController();
  const run = testStrategy((await load()).strategySource!, controller.signal);
  const timer = setInterval(async () => {
    if (
      await access(probe).then(
        () => true,
        () => false,
      )
    )
      controller.abort(new Error('cancel requested'));
  }, 25);
  try {
    await assert.rejects(run, /cancel requested/);
    await assert.rejects(access(await readFile(probe, 'utf8')), {
      code: 'ENOENT',
    });
  } finally {
    clearInterval(timer);
    controller.abort();
  }
});

test('catalog discovery honors exported layouts and excludes external and private metadata references', async (t) => {
  const { root, directory, registry, load } = await setup(t);
  const { describeCatalog } = await import('../../src/entries/cli/catalog.js');
  await mkdir(join(directory, 'nested'));
  await writeFile(
    join(directory, 'strategy.layout.json'),
    JSON.stringify({ entry: 'nested/policy.ts' }),
  );
  await writeFile(
    join(directory, 'nested/policy.ts'),
    "export default {id:'policy.test', async run(){return {}}};",
  );
  const meta = join(directory, 'nested/definition.yaml');
  await writeFile(
    meta,
    'id: policy.test\ndescription: Shared files\ninputSchema: { $ref: ../input.yaml }\n',
  );
  await writeFile(
    join(directory, 'input.yaml'),
    'type: object\nrequired: [n]\n',
  );
  registry.registerPolicy('policy.test', directory);
  const catalog = await describeCatalog(registry);
  assert.equal(catalog.policies[0]!.description, 'Shared files');
  assert.deepEqual(catalog.policies[0]!.input_schema, {
    type: 'object',
    required: ['n'],
  });
  await writeFile(join(root, 'outside.yaml'), 'description: external\n');
  await writeFile(meta, '$ref: ../../outside.yaml\n');
  await assert.rejects(describeCatalog(registry), /outside.*Strategy/i);
  await assert.rejects(load(), /outside.*Strategy/i);
  await writeFile(
    join(directory, 'credentials.yaml'),
    'description: private\n',
  );
  await writeFile(meta, '$ref: ../credentials.yaml\n');
  await assert.rejects(describeCatalog(registry), /private.*Strategy/i);
  await writeFile(
    join(directory, 'strategy.layout.json'),
    JSON.stringify({ entry: 'nested/other.ts' }),
  );
  await assert.rejects(load(), /layout.*policy.ts/);
});

test('Strategy defaults survive explicit schemas and exported overrides retain resource origins', async (t) => {
  const { directory, root, load } = await setup(t);
  await writeFile(
    join(directory, 'policy.ts'),
    `
 export default {id:'policy.test',config:{solver:{limit:3,precision:'fast'}},
  configSchema:{type:'object',properties:{solver:{type:'object'}}},async run(){return {}}};
 `,
  );
  await mkdir(join(directory, 'metadata'));
  await writeFile(
    join(directory, 'definition.yaml'),
    'defaults:\n  bindings:\n    first:\n      config: { $ref: ./metadata/config.yaml }\n',
  );
  await writeFile(
    join(directory, 'metadata/config.yaml'),
    'prompt: ./base.md\n',
  );
  await writeFile(join(directory, 'metadata/base.md'), 'base');
  await writeFile(
    join(directory, 'bindings.ts'),
    `
 export default {first:{plugin:{
  id:'worker',configSchema:{type:'object',properties:{prompt:{type:'string','x-rsi-path':'file'}}},
  async execute(input){return input}
 }}};
 `,
  );
  await writeFile(join(root, 'override.md'), 'replacement');
  const source = await load({
    policy: { path: './search', config: { solver: { limit: 8 } } },
    bindings: { first: { config: { prompt: 'override.md' } } },
  });
  assert.deepEqual(source.policyConfig.solver, { limit: 8, precision: 'fast' });
  const { exportStrategyDirectory } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  const exported = await exportStrategyDirectory(
    source.strategySource!,
    join(root, 'export'),
  );
  await rm(join(root, 'override.md'));
  const copy = await load({ policy: { path: exported.directory } });
  assert.deepEqual(copy.policyConfig, source.policyConfig);
  assert.equal(
    await readFile(String(copy.bindings.first.config.prompt), 'utf8'),
    'replacement',
  );
});

test('private paths and credential literals cannot become portable Recipe overrides', async (t) => {
  const { directory, root, load } = await setup(t);
  await writeFile(
    join(directory, 'policy.ts'),
    `
 export default {id:'policy.test',configSchema:{type:'object',properties:{prompt:{type:'string','x-rsi-path':'file'}}},async run(){return {}}};
 `,
  );
  await mkdir(join(root, '.ssh'));
  await writeFile(join(root, '.ssh', 'id_rsa'), 'must not be captured');
  await assert.rejects(
    load({ policy: { path: './search', config: { prompt: '.ssh/id_rsa' } } }),
    /Invalid Strategy resource/,
  );
  await assert.rejects(
    load({ policy: { path: './search', config: { password: 'private' } } }),
    /credential/,
  );
  await load({
    policy: { path: './search', config: { password: '${SECRET_REF}' } },
  });
});

test('managed package manager settings cannot enable scripts or redirect a locked local dependency', async (t) => {
  const { directory, load } = await setup(t);
  await writeFile(
    join(directory, 'policy.ts'),
    "export default {id:'policy.test',async run(){return {}}};",
  );
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'sample',
      dependencies: { sample: 'file:../outside' },
      devDependencies: { sample: '1.0.0' },
    }),
  );
  await writeFile(
    join(directory, 'pnpm-lock.yaml'),
    'lockfileVersion: "9.0"\n',
  );
  await assert.rejects(load(), /dependency outside the Strategy/);
  await assert.rejects(
    load({ permissions: { dependencies: 'registry' } }),
    /registry cannot install/,
  );
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({ name: 'sample' }),
  );
  await writeFile(
    join(directory, 'pnpm-workspace.yaml'),
    'dangerouslyAllowAllBuilds: true\n',
  );
  await assert.rejects(
    load({ permissions: { dependencies: 'registry' } }),
    /pnpm-workspace/,
  );
});

test('the same source cannot silently re-evaluate its binding factory with different configuration on activation', async (t) => {
  const { registry, directory, runtimeDirectory, root } = await setup(t);
  const settings = join(root, 'mutable.txt');
  await writeFile(settings, 'one');
  await writeFile(
    join(directory, 'policy.ts'),
    "export default {id:'factory',async run(){return {}}};",
  );
  await writeFile(
    join(directory, 'bindings.ts'),
    `import {readFileSync} from 'node:fs';
 export default ()=>({worker:{plugin:{id:'local',async execute(){return {}}},config:{model:readFileSync(${JSON.stringify(settings)},'utf8')}}})`,
  );
  const { loadStrategyDirectory } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  const first = await loadStrategyDirectory(directory, registry, {
    trust: 'strategy',
    runtimeDirectory,
    check: true,
  });
  t.after(() => first.registry.dispose());
  await writeFile(settings, 'two');
  await assert.rejects(
    loadStrategyDirectory(directory, registry, {
      trust: 'strategy',
      runtimeDirectory,
      locked: first.source,
    }),
    /declarations changed/,
  );
});

test('a sealed Strategy uses the editable config even when defaults and factory output change', async (t) => {
  const { root, directory, load, registry, runtimeDirectory } = await setup(t);
  const setting = join(root, 'current-value');
  await writeFile(setting, 'original');
  await writeFile(
    join(directory, 'policy.ts'),
    `
 export default {id:'policy.config',config:{count:2},configSchema:{type:'object',properties:{count:{type:'number'},enabled:{type:'boolean',default:true}}},async run(){return {}}};
 `,
  );
  await writeFile(
    join(directory, 'bindings.ts'),
    `
 import {readFileSync} from 'node:fs';
 export default ()=>({worker:{plugin:{id:'worker',configSchema:{type:'object',properties:{size:{type:'number',default:4}}},async execute(){return {}}},config:{model:readFileSync(${JSON.stringify(setting)},'utf8')}}});
 `,
  );
  const created = await load({
    policy: { path: './search', config: { count: 3 } },
  });
  const { exportStrategyDirectory, restoreStrategyDirectory } = await import(
    '../../src/runtime/loaders/strategy-directory.js'
  );
  const { directory: copy } = await exportStrategyDirectory(
    created.strategySource!,
    join(root, 'copy'),
  );
  const config = join(copy, 'config.json');
  assert.deepEqual(JSON.parse(await readFile(config, 'utf8')), {
    policy: { count: 3, enabled: true },
    bindings: {
      worker: {
        plugin: 'local.worker',
        config: { size: 4, model: 'original' },
      },
    },
  });
  await writeFile(setting, 'new');
  const restored = await restoreStrategyDirectory(
    created.strategySource!,
    registry,
    runtimeDirectory,
  );
  t.after(() => restored.registry.dispose());
  assert.deepEqual(restored.config, { count: 3, enabled: true });
  assert.equal(
    JSON.stringify(restored.policy.defaults.bindings).includes('original'),
    true,
  );
  await writeFile(
    config,
    JSON.stringify({
      policy: {},
      bindings: { other: { plugin: 'local.worker', config: {} } },
    }),
  );
  const edited = await load({ policy: { path: copy } });
  assert.deepEqual(edited.policyConfig, {});
  assert.deepEqual(Object.keys(edited.bindings), ['other']);
  assert.deepEqual(edited.bindings.other.config, {});
  await writeFile(
    config,
    JSON.stringify({
      policy: {},
      bindings: { other: { plugin: 'local.unknown', config: {} } },
    }),
  );
  await assert.rejects(
    load({ policy: { path: copy } }),
    /missing local implementation/,
  );
});
