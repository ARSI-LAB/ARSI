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

import { createHash } from 'node:crypto';
import { inputDigest } from '../../src/plugins/shared/evaluator-adapter/harness-replay.js';
import { readYaml } from '../../src/shared/yaml.js';
import { createRuntime } from '../../src/runtime/context.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  realpath,
  writeFile,
  readFile,
  mkdir,
  rm,
  readdir,
  stat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockHarnessRuntime as lockRuntime } from 'arsi-evaluator';
import { digest, object, string } from '../../src/shared/json.js';
import type { JsonObject } from '../../src/contracts/index.js';
import {
  runtimeRequest,
  type RuntimeSelection,
} from '../../src/plugins/shared/evaluator-adapter/runtime-sdk.js';
import {
  inspectHarnessBinding,
  prepareHarnessRecipe,
} from '../../src/runtime/loaders/harness-recipe.js';
import {
  lockHarnessRuntime,
  exportHarnessReplay,
  harnessBinding,
} from '../../src/plugins/shared/evaluator-adapter/harness-runtime.js';

async function exportRuntime(
  recipe: JsonObject,
  lock: JsonObject,
  root: string,
) {
  const binding = harnessBinding(structuredClone(recipe));
  assert.ok(binding);
  await mkdir(root);
  await exportHarnessReplay(
    binding,
    root,
    { root: 'resources', directory: root },
    lock,
  );
  const config = await readYaml(join(root, 'evaluator.yaml'));
  return string(
    object(object(object(object(config.evaluation).solver).config).runtime)
      .path,
  );
}

async function setup(t: import('node:test').TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'arsi-selection-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const expand = async (
    solver: JsonObject | string,
    edit = false,
    selection?: RuntimeSelection,
  ) => {
    await writeFile(
      join(root, 'evaluation.yaml'),
      JSON.stringify({
        benchmark: { name: 'gpqa' },
        environment: 'local',
        evaluation: { solver },
      }),
    );
    return prepareHarnessRecipe(
      {
        algorithm: 'greedy',
        evaluation: 'evaluation.yaml',
        optimization: edit
          ? { editable: ['source'], source: { include: ['main.py'] } }
          : { editable: ['skill'] },
      },
      join(root, 'rsi.yaml'),
      selection,
    );
  };
  return { root, expand };
}
function runtime(declaration: JsonObject) {
  const evaluator = object(object(declaration.bindings).evaluator);
  const solver = object(object(object(evaluator.config).evaluation).solver);
  return object(object(solver.config).runtime);
}

test('inspection leaves latest offline and retry retains the locked version', async (t) => {
  const { root, expand } = await setup(t);
  const pinned = await expand({
    name: 'codex',
    config: { runtime: { version: '0.167.0' } },
  });
  await lockHarnessRuntime(pinned, root);
  assert.deepEqual(runtime(pinned), { version: '0.167.0' });
  for (const solver of [
    'codex',
    { name: 'codex', config: { runtime: { version: 'latest' } } },
  ]) {
    const recipe = await expand(solver);
    assert.deepEqual(runtime(recipe), { version: 'latest' });
    await lockHarnessRuntime(recipe, root, { recipe: pinned });
    assert.deepEqual(runtime(recipe), runtime(pinned));
  }
});
test('JiuwenSwarm defaults to latest and reuses the pinned release in both Recipe forms', async (t) => {
  const { root, expand } = await setup(t);
  const name = 'jiuwenswarm';
  const pinned = await expand({
    name,
    config: { runtime: { version: '0.2.11' } },
  });
  assert.deepEqual(object((await lockHarnessRuntime(pinned, root))?.identity), {
    version: '0.2.11',
  });
  assert.deepEqual(runtime(pinned), { version: '0.2.11' });
  const recipe = await expand(name);
  assert.deepEqual(runtime(recipe), { version: 'latest' });
  const full = structuredClone(recipe);
  const binding = harnessBinding(full);
  assert.ok(binding);
  binding.evaluation.solver = name;
  for (const retry of [recipe, full]) {
    const lock = await lockHarnessRuntime(retry, root, { recipe: pinned });
    assert.deepEqual(lock?.identity, { version: '0.2.11' });
    assert.deepEqual(runtime(retry), runtime(pinned));
  }
});

async function localCheckout(
  t: import('node:test').TestContext,
  source: string,
) {
  const win = process.platform === 'win32';
  const bin = join(source, '.venv', win ? 'Scripts' : 'bin');
  await mkdir(bin, { recursive: true });
  const python = join(bin, win ? 'python.exe' : 'python');
  await writeFile(python, 'python', { mode: 0o755 });
  await writeFile(
    join(bin, win ? 'jiuwenswarm-process.exe' : 'jiuwenswarm-process'),
    'launcher',
    { mode: 0o755 },
  );
  for (const key of ['JIUWENSWARM_BIN', 'JIUWENSWARM_CHECKOUT']) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  delete process.env.JIUWENSWARM_BIN;
  process.env.JIUWENSWARM_CHECKOUT = source;
  return python;
}

test('JiuwenSwarm keeps source projects editable and explicit local checkouts fixed', async (t) => {
  const { root, expand } = await setup(t);
  const name = 'jiuwenswarm';
  const source = join(root, 'checkout');
  const python = await localCheckout(t, source);
  const cli = join(source, 'jiuwenswarm/channels/process_cli');
  await mkdir(cli, { recursive: true });
  await writeFile(join(cli, 'main.py'), '');
  await writeFile(
    join(source, 'pyproject.toml'),
    '[project]\nname = "workswarm"\nversion = "0.2.11"\n',
  );
  const project = await expand(
    { name, config: { runtime: { path: './checkout' } } },
    true,
  );
  assert.equal(object(object(project.application).config).root, 'project');
  assert.equal((await lockHarnessRuntime(project, root))?.schemaVersion, 1);
  assert.equal(runtime(project).path, source);

  // Local discovery must keep the same environment after the checkout is copied.
  const selection: RuntimeSelection = {};
  const solver = { name, config: { runtime: { source: 'local' } } };
  const local = await expand(solver, false, selection);
  const program = await lockHarnessRuntime(
    local,
    root,
    undefined,
    undefined,
    root,
    selection.requested,
  );
  assert.ok(program && object(program.identity).digest);
  assert.notEqual(runtime(local).path, source);
  assert.equal(
    await readFile(
      join(
        string(object(program.config).path),
        'jiuwenswarm/channels/process_cli/main.py',
      ),
      'utf8',
    ),
    '',
  );
  const latest = await expand(name);
  assert.deepEqual(runtime(latest), { version: 'latest' });
  assert.equal(
    runtime(await expand(solver, false, { previous: program })).path,
    object(program.config).path,
  );
  await assert.rejects(
    expand(name, false, { previous: program }),
    /selection changed/,
  );
  assert.ok(!(await readdir(string(runtime(local).path))).includes('.venv'));
  await writeFile(python, 'changed');
  await assert.rejects(
    expand(solver, false, { previous: program }),
    /installation changed/,
  );
});

test('JiuwenSwarm keeps the installed launcher beside Python and replays via local discovery', async (t) => {
  const { root, expand } = await setup(t);
  const win = process.platform === 'win32';
  const bin = join(root, win ? 'Scripts' : 'bin');
  const site = join(root, win ? 'Lib' : 'lib/python3.11', 'site-packages');
  await mkdir(join(site, 'workswarm-0.2.11.dist-info'), { recursive: true });
  await mkdir(bin);
  await writeFile(join(bin, win ? 'python.exe' : 'python'), 'python', {
    mode: 0o755,
  });
  const path = join(
    bin,
    win ? 'jiuwenswarm-process.exe' : 'jiuwenswarm-process',
  );
  await writeFile(path, 'launcher', { mode: 0o755 });
  const recipe = await expand({
    name: 'jiuwenswarm',
    config: { runtime: { path } },
  });
  const program = await lockHarnessRuntime(recipe, root);
  assert.ok(program);
  assert.deepEqual(runtime(recipe), { path });
  const out = join(root, 'export');
  await mkdir(out);
  const binding = harnessBinding(structuredClone(recipe));
  assert.ok(binding);
  await exportHarnessReplay(
    binding,
    out,
    { root: 'resources', directory: out },
    program,
  );
  const yaml = await readFile(join(out, 'evaluator.yaml'), 'utf8');
  assert.match(yaml, /source: local/);
  assert.ok(!yaml.includes('jiuwenswarm-process'));
  assert.deepEqual((await readdir(out)).sort(), [
    'evaluator.yaml',
    'runtime-requirements.json',
  ]);
  const requirements = await readFile(
    join(out, 'runtime-requirements.json'),
    'utf8',
  );
  assert.match(requirements, /workswarm==0.2.11/);
  assert.ok(!requirements.includes(root));
  await writeFile(path, 'changed');
  await assert.rejects(
    lockHarnessRuntime(recipe, root, { recipe, runtimeLock: program }),
    /digest mismatch/,
  );
});

test('executable lock and export isolate the program from its parent and detect tampering', async (t) => {
  const { root, expand } = await setup(t);
  const solver = { name: 'custom', config: { runtime: { path: './solver' } } };
  await writeFile(join(root, 'solver'), 'version one', { mode: 0o755 });
  await writeFile(join(root, 'auth.json'), 'must not be copied');
  const recipe = await expand(solver);
  const program = await lockHarnessRuntime(recipe, root);
  assert.ok(program);
  assert.equal(string(runtime(recipe).path), object(program.config).path);
  await writeFile(join(root, 'solver'), 'version two');
  const dest = join(root, 'export');
  const file = await exportRuntime(recipe, program, dest);
  assert.deepEqual(await readdir(join(dest, 'runtime')), ['solver']);
  assert.equal(await readFile(join(dest, file), 'utf8'), 'version one');
  if (process.platform !== 'win32')
    assert.ok((await stat(join(dest, file))).mode & 0o111);
  await writeFile(string(object(program.config).path), 'changed');
  await assert.rejects(
    exportRuntime(recipe, program, join(root, 'other')),
    /digest/,
  );
  await assert.rejects(expand(solver, true), /directory/);
  await assert.rejects(expand({ name: 'custom' }), /runtime.path/);
  await assert.rejects(
    expand({
      name: 'codex',
      config: { runtime: { version: 'latest', path: './solver' } },
    }),
    /exactly one/,
  );
});
test('a project is immutable during skill search and editable only with explicit source patterns', async (t) => {
  const { root, expand } = await setup(t);
  await mkdir(join(root, 'project'));
  await writeFile(join(root, 'project', 'main.py'), 'print(1)');
  const solver = {
    name: 'custom',
    config: {
      runtime: {
        path: './project',
        entry: { executable: 'python3', args: ['main.py'] },
      },
    },
  };
  for (const edit of [false, true]) {
    const recipe = await expand(solver, edit);
    const application = object(object(recipe.application).config);
    assert.equal(application.root, 'project');
    assert.equal(application.editSource, edit);
    assert.equal((await lockHarnessRuntime(recipe, root))?.schemaVersion, 1);
    assert.deepEqual(runtime(recipe).entry, solver.config.runtime.entry);
  }
});

test('a full Recipe locks the default release and captures relative inputs without a Policy-specific path', async (t) => {
  const { root } = await setup(t);
  const previous = {
    application: {
      plugin: 'application.harness',
      config: { root: 'resources', harness: 'dsh' },
    },
    policy: { id: 'policy.wikiskill' },
    bindings: {
      evaluator: {
        plugin: 'evaluator.agentbench',
        config: {
          evaluation: {
            solver: {
              name: 'dsh',
              config: { runtime: { version: '0.2.2-rc.1' } },
            },
          },
        },
      },
    },
  };
  await writeFile(join(root, 'questions.csv'), 'original');
  const retry = {
    ...previous,
    bindings: {
      evaluator: {
        plugin: 'evaluator.agentbench',
        config: {
          benchmark: { name: 'gpqa', config: { localPath: 'questions.csv' } },
          evaluation: { solver: 'dsh' },
        },
      },
    },
  };
  await lockHarnessRuntime(
    retry,
    join(root, 'locked'),
    { recipe: previous },
    undefined,
    root,
  );
  assert.equal(runtime(retry).version, '0.2.2-rc.1');
  await writeFile(join(root, 'questions.csv'), 'changed');
  assert.equal(
    await readFile(
      retry.bindings.evaluator.config.benchmark.config.localPath,
      'utf8',
    ),
    'original',
  );
  const incompatible = {
    ...previous,
    application: { plugin: 'application.harness', config: { harness: 'pi' } },
  };
  await assert.rejects(
    lockHarnessRuntime(incompatible, root),
    /another Harness/,
  );
});

test('retry uses the saved program and rejects a new selector or changed benchmark', async (t) => {
  const { root, expand } = await setup(t);
  const source = join(root, 'solver');
  const dataset = join(root, 'questions.csv');
  await writeFile(source, 'one', { mode: 0o755 });
  await writeFile(dataset, 'a,b');
  const make = async () => {
    const recipe = await expand({
      name: 'custom',
      config: { runtime: { path: source } },
    });
    const config = object(object(object(recipe.bindings).evaluator).config);
    config.benchmark = {
      name: 'gpqa',
      config: { localPath: dataset, source: { kind: 'local', path: dataset } },
    };
    return recipe;
  };
  const recipe = await make();
  const program = await lockHarnessRuntime(recipe, join(root, 'first'));
  assert.ok(program);
  const retry = await make();
  assert.deepEqual(
    await lockHarnessRuntime(retry, join(root, 'second'), {
      recipe,
      runtimeLock: program,
    }),
    program,
  );
  assert.deepEqual(retry.bindings, recipe.bindings);
  await writeFile(source, 'two');
  assert.deepEqual(
    await lockHarnessRuntime(await make(), join(root, 'third'), {
      recipe,
      runtimeLock: program,
    }),
    program,
  );
  const other = join(root, 'replacement');
  await writeFile(other, 'one', { mode: 0o755 });
  const changed = await expand({
    name: 'custom',
    config: { runtime: { path: other } },
  });
  await assert.rejects(
    lockHarnessRuntime(changed, join(root, 'new'), {
      recipe,
      runtimeLock: program,
    }),
    /selection changed/,
  );
  await writeFile(dataset, 'c,d');
  await assert.rejects(
    lockHarnessRuntime(await make(), join(root, 'fourth'), {
      recipe,
      runtimeLock: program,
    }),
    /benchmark input changed/,
  );
});
test('Pi SDK entry locks its package and keeps sibling imports', async (t) => {
  const { root, expand } = await setup(t);
  const pkg = join(root, 'sdk');
  await mkdir(join(pkg, 'dist'), { recursive: true });
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({
      name: '@earendil-works/pi-coding-agent',
      version: '1.1.0',
      main: 'dist/index.js',
    }),
  );
  await writeFile(join(pkg, 'dist', 'index.js'), "import './sibling.js'");
  await writeFile(join(pkg, 'dist', 'sibling.js'), 'export {}');
  const recipe = await expand({
    name: 'pi',
    config: { runtime: { path: join(pkg, 'dist', 'index.js') } },
  });
  const app = object(object(recipe.application).config);
  assert.equal(app.root, undefined);
  assert.equal(app.baseline, undefined);
  const fixed = await lockHarnessRuntime(recipe, join(root, 'short'));
  assert.ok(fixed && object(fixed.identity).digest);
  // Full recipes keep the program outside the editable resource tree.
  object(recipe.application).config = { harness: 'pi', root: 'resources' };
  runtime(recipe).path = join(pkg, 'dist', 'index.js');
  const program = await lockHarnessRuntime(recipe, join(root, 'full'));
  assert.ok(program && object(program.identity).digest);
  const dest = join(root, 'export');
  const entry = await exportRuntime(recipe, program, dest);
  assert.equal(
    await readFile(join(dest, entry, 'dist', 'sibling.js'), 'utf8'),
    'export {}',
  );
  await writeFile(join(pkg, '.env'), 'sensitive');
  runtime(recipe).path = join(pkg, 'dist', 'index.js');
  await assert.rejects(
    lockHarnessRuntime(recipe, join(root, 'blocked')),
    /sensitive tracked file/,
  );
});

test('SimpleAgent captures effective settings without a fixed evaluation overlay', async (t) => {
  const { root, expand } = await setup(t);
  const settings = { defaultTools: ['read'] };
  const input = join(root, 'initial');
  await mkdir(input);
  await writeFile(join(input, 'settings.json'), '{}');
  const recipe = await expand({
    name: 'simpleagent',
    config: {
      resources: { path: input, settings },
      runtime: { version: '1.1.0' },
    },
  });
  const app = object(object(recipe.application).config);
  const config = object(object(object(recipe.bindings).evaluator).config);
  const solver = object(object(object(config.evaluation).solver).config);
  for (const full of [false, true]) {
    if (full) {
      app.baseline = { directory: input };
      solver.resources = { settings };
    }
    await lockHarnessRuntime(recipe, root);
    assert.equal(solver.resources, undefined);
    assert.deepEqual(
      JSON.parse(
        await readFile(
          join(string(object(app.baseline).directory), 'settings.json'),
          'utf8',
        ),
      ),
      settings,
    );
    assert.equal(await readFile(join(input, 'settings.json'), 'utf8'), '{}');
  }
});
test(
  'an explicit Git Skill is resolved once and only its locked files reach candidates',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { root, expand } = await setup(t);
    const bin = join(root, 'bin');
    await mkdir(bin);
    const old = process.env.PATH;
    t.after(() => {
      process.env.PATH = old;
    });
    // Simulate a checkout in the SDK's private working directory without network access.
    await writeFile(
      join(bin, 'git'),
      `#!/bin/sh
set -eu
case "$1" in
  init|remote) ;;
  fetch) test "$5" = origin || test "$4" = origin ;;
  rev-parse) echo 1234567890123456789012345678901234567890 ;;
  checkout) mkdir -p skills/demo; printf '%s\\n' --- 'name: demo' 'description: Test local files' --- 'Hello.' > skills/demo/SKILL.md ;;
  *) exit 2 ;;
esac
`,
      { mode: 0o755 },
    );
    process.env.PATH = bin + ':' + old;
    const resource = {
      git: 'https://example.invalid/demo.git',
      ref: 'v1',
      path: 'skills/demo',
    };
    const make = (item: JsonObject) =>
      expand({
        name: 'codex',
        config: {
          runtime: { version: '0.167.0' },
          resources: { skills: [item] },
        },
      });
    await assert.rejects(make({ ...resource, ref: '' }), /ref|version/);
    const recipe = await make(resource);
    const app = object(object(recipe.application).config);
    assert.deepEqual(Object.values(object(app.resourceCommits)), [
      '1234567890123456789012345678901234567890',
    ]);
    assert.doesNotMatch(JSON.stringify(recipe.bindings), /example\.invalid/);
    await writeFile(join(bin, 'git'), '#!/bin/sh\nexit 1\n');
    await lockHarnessRuntime(recipe, root);
    assert.match(
      await readFile(
        join(string(object(app.baseline).directory), 'skills/demo/SKILL.md'),
        'utf8',
      ),
      /Hello/,
    );
  },
);

test('a pre-lock failure can initialize again, then retries depend only on the locked executable', async (t) => {
  const { root } = await setup(t);
  const rt = await createRuntime({ rootDirectory: root, homeDirectory: false });
  t.after(() => rt.dispose());
  const id = 'owned';
  const path = join(root, 'solver');
  await writeFile(path, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const recipe = join(root, 'rsi.yaml');
  const dataset = join(root, 'questions.csv');
  const home = join(root, 'native');
  await mkdir(join(home, 'skills/verify'), { recursive: true });
  const file = join(home, 'skills/verify/SKILL.md');
  const content =
    '---\nname: verify\ndescription: Check the output\n---\nInitial';
  await writeFile(file, content);
  const evaluate = async (resume: boolean, signal?: AbortSignal) =>
    rt.manager.run(recipe, {
      id,
      resume,
      native: { home },
      ...(signal ? { signal } : {}),
    });
  await writeFile(
    recipe,
    JSON.stringify({
      algorithm: 'greedy',
      evaluation: 'evaluation.yaml',
      optimization: { editable: ['skill'] },
      watchdog: false,
    }),
  );
  await writeFile(
    join(root, 'evaluation.yaml'),
    JSON.stringify({
      services: {
        default: {
          model: 'fixture',
          base_url: 'http://127.0.0.1:1',
          api_key: '${RSI_MISSING_RECOVERY_TEST_VALUE}',
        },
      },
      environment: 'local',
      benchmark: { name: 'gpqa', config: { localPath: dataset } },
      evaluation: { solver: { name: 'custom', config: { runtime: { path } } } },
    }),
  );
  const resources = join(rt.manager.directory, 'experiments', id, 'resources');
  await mkdir(join(resources, 'program'), { recursive: true });
  await writeFile(join(resources, 'program', 'solver'), 'partial');
  await assert.rejects(evaluate(false), /questions.csv/);
  assert.equal((await rt.manager.get(id)).initializationPending, true);
  await writeFile(dataset, 'Question,Correct Answer');
  await assert.rejects(evaluate(true), /RSI_MISSING_RECOVERY_TEST_VALUE/);
  const readDefinition = () => rt.manager.facts.read('definitions', id);
  const first = await readDefinition();
  const saved = string(object(object(first.runtimeLock).config).path);
  assert.notEqual(saved, path);
  assert.equal(await readFile(saved, 'utf8'), '#!/bin/sh\nexit 1\n');
  await rm(path);
  await rm(home, { recursive: true });
  await rm(join(root, 'evaluation.yaml'));
  const baseline = (lock: JsonObject) =>
    string(
      object(object(object(object(lock.recipe).application).config).baseline)
        .directory,
    );
  assert.equal(
    await readFile(join(baseline(first), 'skills/verify/SKILL.md'), 'utf8'),
    content,
  );
  await rm(baseline(first), { recursive: true });
  const entries = await readdir(resources);
  await assert.rejects(
    evaluate(true, AbortSignal.abort(new Error('stop retry'))),
    /stop retry/,
  );
  assert.deepEqual(await readdir(resources), entries);
  assert.deepEqual(await readDefinition(), first);
  await assert.rejects(evaluate(true), /RSI_MISSING_RECOVERY_TEST_VALUE/);
  assert.deepEqual((await readDefinition()).runtimeLock, first.runtimeLock);
  assert.equal(baseline(await readDefinition()), baseline(first));
  await rm(recipe);
  await assert.rejects(
    rt.manager.run('', { id, resume: true }),
    /RSI_MISSING_RECOVERY_TEST_VALUE/,
  );
  assert.deepEqual((await readDefinition()).installation, first.installation);

  const { restoreDefinition } = await import(
    '../../src/runtime/manager/restore-definition.js'
  );
  const { runtimeLock: _saved, ...older } = first;
  older.program = {
    selector: digest({ name: 'custom', path, source: null }),
    path: saved,
    sha256: createHash('sha256')
      .update(await readFile(saved))
      .digest('hex'),
  };
  const migrated = await restoreDefinition(
    older,
    undefined,
    undefined,
    rt.registry,
    rt.manager.artifactsFor(id),
    rt.manager.directory,
    resources,
    { ref: 'retry-archived' },
    new AbortController().signal,
  );
  t.after(() => migrated.recipe.localRegistry?.dispose());
  assert.deepEqual(migrated.definition.runtimeLock, first.runtimeLock);
  assert.equal('program' in migrated.definition, false);
  await writeFile(saved, 'changed');
  await assert.rejects(evaluate(true), /digest mismatch/);
  // Memory inspects saved calls independently of the executable needed by a retry.
  await rm(saved);
  const { backfillMemory } = await import(
    '../../src/runtime/evolution/memory-backfill.js'
  );
  const current = await readDefinition();
  const preview = await backfillMemory(rt.manager, id, { dryRun: true });
  assert.equal(preview.origin, id);
  assert.deepEqual(await readDefinition(), current);
});

test('an archived executable survives migration and a second restore without the original path', async (t) => {
  const { root, expand } = await setup(t);
  const path = join(root, 'archived-agent');
  const cli = '#!/bin/sh\ncat\n';
  await writeFile(path, cli, { mode: 0o755 });
  const program = {
    selector: digest({
      name: 'custom',
      path: join(root, 'original'),
      source: null,
    }),
    path,
    sha256: createHash('sha256').update(cli).digest('hex'),
  };
  const solver = {
    name: 'custom',
    config: { runtime: { path: './original' } },
  };
  const selection: RuntimeSelection = { previous: program };
  const first = await expand(solver, false, selection);
  const runtimeLock = await lockHarnessRuntime(
    first,
    join(root, 'migrated'),
    { program },
    undefined,
    root,
    selection.requested,
  );
  assert.ok(runtimeLock);
  assert.equal(runtimeLock.schemaVersion, 1);
  assert.equal(runtime(first).path, path);
  const retry: RuntimeSelection = { previous: runtimeLock };
  const second = await expand(solver, false, retry);
  assert.deepEqual(
    await lockHarnessRuntime(
      second,
      join(root, 'retry'),
      { recipe: first, runtimeLock },
      undefined,
      root,
      retry.requested,
    ),
    runtimeLock,
  );
  const out = join(root, 'out');
  const file = await exportRuntime(second, runtimeLock, out);
  assert.equal(await readFile(join(out, file), 'utf8'), cli);
  await assert.rejects(
    expand(
      { name: 'custom', config: { runtime: { path: 'changed' } } },
      false,
      retry,
    ),
    /selection changed/,
  );
});

test('an older implicit JiuwenSwarm checkout is restored from its verified package', async (t) => {
  const { root, expand } = await setup(t);
  const path = join(root, 'archived');
  await localCheckout(t, join(root, 'environment'));
  const name = 'jiuwenswarm';
  const cli = join(path, 'jiuwenswarm/channels/process_cli');
  await mkdir(cli, { recursive: true });
  await writeFile(join(cli, 'main.py'), 'print(42)');
  await writeFile(
    join(path, 'pyproject.toml'),
    '[project]\nname = "workswarm"\nversion = "0.2.11"\n',
  );
  const program = {
    selector: digest({ name, path: null, source: 'local' }),
    path,
    package: true,
    sha256: await inputDigest(path),
  };
  const selection: RuntimeSelection = { previous: program };
  const recipe = await expand(name, false, selection);
  const runtimeLock = await lockHarnessRuntime(
    recipe,
    join(root, 'migration'),
    { program },
    undefined,
    root,
    selection.requested,
  );
  assert.ok(runtimeLock);
  assert.equal(runtime(recipe).path, path);
  const restored = await expand(name, false, { previous: runtimeLock });
  assert.equal(runtime(restored).path, path);
  const exported = join(root, 'export');
  const relative = await exportRuntime(restored, runtimeLock, exported);
  assert.equal(
    await readFile(
      join(exported, relative, 'jiuwenswarm/channels/process_cli/main.py'),
      'utf8',
    ),
    'print(42)',
  );
  await assert.rejects(
    expand({ name, config: { runtime: { version: 'latest' } } }, false, {
      previous: runtimeLock,
    }),
    /selection changed/,
  );
  await writeFile(join(cli, 'main.py'), 'changed');
  await assert.rejects(expand(name, false, selection), /digest mismatch/);
});

for (const name of ['custom', 'codex'])
  test(
    'a full Recipe can supply the ' +
      name +
      ' entry from its Application candidate',
    async (t) => {
      const { root } = await setup(t);
      const selection: RuntimeSelection = {};
      const recipe = await prepareHarnessRecipe(
        {
          application: {
            plugin: 'application.harness',
            config: {
              root: 'source',
              harness: name,
              baseline: { artifactRef: 'project' },
            },
          },
          bindings: {
            evaluator: {
              plugin: 'evaluator.agentbench',
              config: {
                environment: 'local',
                benchmark: { name: 'gpqa' },
                evaluation: {
                  solver: {
                    name,
                    config: {
                      runtime: {
                        entry: { executable: 'node', args: ['main.mjs'] },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        join(root, 'recipe.yaml'),
        selection,
      );
      const evaluator = object(object(recipe.bindings).evaluator);
      const merged = await inspectHarnessBinding(
        object(recipe.application),
        evaluator,
        root,
        selection,
      );
      assert.ok(merged);
      evaluator.config = merged;
      const lock = await lockHarnessRuntime(
        recipe,
        join(root, 'locked'),
        undefined,
        undefined,
        root,
        selection.requested,
      );
      assert.ok(lock);
      const source = join(root, 'candidate');
      await mkdir(source);
      await writeFile(join(source, 'README.md'), 'Candidate without an entry');
      const replay = async (dir: string) => {
        const binding = harnessBinding(structuredClone(recipe));
        assert.ok(binding);
        await mkdir(dir);
        await exportHarnessReplay(
          binding,
          dir,
          { root: 'source', directory: source },
          lock,
        );
      };
      await assert.rejects(
        replay(join(root, 'missing')),
        /entry|main\.mjs|ENOENT/i,
      );
      await writeFile(join(source, 'main.mjs'), 'console.log(42)');
      const dir = join(root, 'export');
      await replay(dir);
      assert.equal(
        await readFile(join(dir, 'source', 'main.mjs'), 'utf8'),
        'console.log(42)',
      );
      const config = await readYaml(join(dir, 'evaluator.yaml'));
      assert.equal(
        object(object(object(object(config.evaluation).solver).config).runtime)
          .path,
        './source',
      );
    },
  );

test('the SDK selects the profile environment and honors both platform forms', async (t) => {
  const { root } = await setup(t);
  const config = { runtime: { version: '1.1.0' } };
  const lock = (template: JsonObject) =>
    lockRuntime({
      ...runtimeRequest(template, 'pi', config, root),
      destination: root,
    });
  const docker = await lock({ environment: 'docker' });
  const local = await lock({ environment: 'local' });
  assert.notEqual(docker.selector, local.selector);
  assert.equal(
    (await lock({ benchmark: { name: 'terminalbench' } })).selector,
    docker.selector,
  );
  assert.equal((await lock({ benchmark: 'mmlu' })).selector, local.selector);
  const platform = 'linux/amd64';
  const specific = await lock({ environment: { name: 'docker', platform } });
  assert.notEqual(specific.selector, docker.selector);
  assert.deepEqual(
    await lock({ environment: { name: 'docker', config: { platform } } }),
    specific,
  );
});
