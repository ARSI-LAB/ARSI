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

import { createRuntime } from '../../src/runtime/context.js';
import { dockerAuthConsent } from '../../src/shared/docker-auth.js';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { parseFileTree, RuntimeContext } from '../../src/contracts/index.js';
import {
  checkSourceTree,
  projectBaseline,
  verifyProject,
} from '../../src/plugins/application-harness/project.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-private-source-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = join(root, 'store');
  const project = join(root, 'project');
  const directory = join(project, 'source');
  await mkdir(directory, { recursive: true });
  await mkdir(store);
  const context = new RuntimeContext().extend({
    signal: new AbortController().signal,
    artifacts: new FileArtifacts(store),
  });
  const capture = () =>
    projectBaseline(
      { target: { schema: {} }, baseline: { directory } },
      context,
    );
  return { root, store, project, directory, context, capture };
}

function isolateHome(t: TestContext, root: string) {
  const original = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.HOME = process.env.USERPROFILE = root;
}

test('reject nested credentials, private caches and authenticated dependencies before capture and on verification', async (t) => {
  const { directory, project, store, context, capture } = await fixture(t);
  const nested = join(directory, 'lib');
  await mkdir(nested);
  await writeFile(join(directory, 'index.js'), 'export {}');
  for (const [name, contents] of [
    ['.netrc', ''],
    ['_netrc', ''],
    ['.pypirc', ''],
    ['.git-credentials', ''],
    ['id_rsa', ''],
    ['id_ecdsa', ''],
    ['oauth.dpapi', ''],
    ['.credentials.json', ''],
    ['kimi-code.json', ''],
    ['id_ed25519.backup', ''],
    ['client.PEM', ''],
    ['tls.key', ''],
    ['private.p12', ''],
    ['signing.pfx', ''],
    ['credentials.yaml', ''],
    ['.env.local', ''],
    ['.env.example', 'API_KEY=fixture-credential'],
    ['.npmrc', '//example.org/:_authToken=fixture-credential'],
    ['pnpm-lock.yaml', 'url: https://fixture-credential@example.org/pkg'],
    ['package.json', '{"url":"https://example.org/?token=fixture-credential"}'],
    ['.cache'],
    ['.venv'],
    ['.hermes'],
  ]) {
    const path = join(nested, name);
    if (contents === undefined) await mkdir(path);
    else await writeFile(path, contents);
    const rejected = (error: unknown) =>
      error instanceof Error &&
      error.message.includes('private state') &&
      !error.message.includes('fixture-credential');
    await assert.rejects(capture(), rejected, name);
    await assert.rejects(
      verifyProject(project, context.signal),
      rejected,
      name,
    );
    assert.deepEqual(await readdir(store), []);
    await rm(path, { recursive: true });
  }
});

test('ordinary private modules and public build settings survive capture without ignored files', async (t) => {
  const { directory, capture, context } = await fixture(t);
  for (const folder of ['private', 'credentials', '.git', 'node_modules']) {
    await mkdir(join(directory, folder));
    await writeFile(join(directory, folder, 'index.js'), 'export {}');
  }
  await writeFile(join(directory, '.env.example'), 'PORT=8000');
  await writeFile(join(directory, '.npmrc'), 'registry=https://example.org/');
  await writeFile(join(directory, 'package.json'), '{"name":"@example/app"}');
  const { artifactRef } = await capture();
  const tree = parseFileTree(await context.artifacts.readJson(artifactRef));
  assert.deepEqual(tree.files.map((file) => file.path).sort(), [
    'source/.env.example',
    'source/.npmrc',
    'source/credentials/index.js',
    'source/package.json',
    'source/private/index.js',
  ]);
});

test('refuse a redirected source root or nested directory', async (t) => {
  const { root, directory, context, capture } = await fixture(t);
  const redirected = join(root, 'redirected');
  try {
    await symlink(directory, redirected, 'junction');
  } catch (error) {
    if (
      process.platform === 'win32' &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'EPERM'
    )
      return t.skip('Creating junctions is restricted on this Windows host');
    throw error;
  }
  await assert.rejects(checkSourceTree(redirected, context.signal), /ordinary/);
  await symlink(root, join(directory, 'loop'), 'junction');
  await assert.rejects(capture(), /ordinary/);
});

test('honor cancellation even on an empty source tree', async (t) => {
  const { directory } = await fixture(t);
  await assert.rejects(checkSourceTree(directory, AbortSignal.abort()), {
    name: 'AbortError',
  });
});

test('Manager rejects private source before locking files and scopes Docker consent to the direct run', async (t) => {
  const { root, store, directory } = await fixture(t);
  const marker = 'sensitive-fixture-12345678';
  await writeFile(join(directory, '.env'), marker);
  await writeFile(join(directory, 'main.py'), 'pass');
  await writeFile(
    join(root, 'evaluation.yaml'),
    JSON.stringify({
      benchmark: { name: 'gpqa' },
      evaluation: {
        solver: {
          name: 'custom',
          config: {
            runtime: {
              path: directory,
              entry: { executable: 'python3', args: ['main.py'] },
            },
          },
        },
      },
    }),
  );
  const recipe = join(root, 'rsi.yaml');
  const input = {
    algorithm: 'greedy',
    evaluation: 'evaluation.yaml',
    optimization: { editable: ['source'], source: { include: ['main.py'] } },
  };
  await writeFile(recipe, JSON.stringify({ ...input, watchdog: false }));
  const rt = await createRuntime({
    rootDirectory: store,
    homeDirectory: false,
  });
  t.after(() => rt.dispose());
  await Promise.all(
    [true, false].map(async (allow) => {
      const seen: (boolean | undefined)[] = [];
      await assert.rejects(
        rt.manager.run(recipe, {
          id: 'private-' + allow,
          allowNativeAuthInDocker: allow,
          onLogRedactor() {
            seen.push(dockerAuthConsent.getStore());
          },
        }),
        /private state/,
      );
      assert.ok(seen.length && seen.every((value) => value === allow));
    }),
  );
  assert.equal(dockerAuthConsent.getStore(), undefined);
  for (const file of await readdir(store, {
    withFileTypes: true,
    recursive: true,
  })) {
    if (!file.isFile()) continue;
    const data = await readFile(join(file.parentPath, file.name));
    assert.ok(
      !data.includes(marker) &&
        !data.includes(Buffer.from(marker).toString('base64')),
      file.name,
    );
  }
});

test('Manager rejects private resources before storing raw or encoded copies', async (t) => {
  const { root, store, directory } = await fixture(t);
  const marker = 'private-resource-fixture';
  await writeFile(join(directory, 'main.mjs'), 'console.log(1)');
  const resources = join(root, 'resources');
  await mkdir(join(resources, 'skills/review'), { recursive: true });
  await writeFile(
    join(resources, 'skills/review/SKILL.md'),
    '---\nname: review\ndescription: review\n---\nReview.',
  );
  await writeFile(join(resources, 'auth.json'), marker);
  const rt = await createRuntime({
    rootDirectory: store,
    homeDirectory: false,
  });
  t.after(() => rt.dispose());
  for (const project of [false, true]) {
    const config = {
      runtime: project
        ? { path: directory, entry: { executable: 'node', args: ['main.mjs'] } }
        : { version: '0.177.3' },
      resources: { path: resources },
    };
    await writeFile(
      join(root, 'evaluation.yaml'),
      JSON.stringify({
        benchmark: { name: 'gpqa' },
        evaluation: { solver: { name: project ? 'custom' : 'codex', config } },
      }),
    );
    const recipe = join(root, 'rsi.yaml');
    await writeFile(
      recipe,
      JSON.stringify({
        algorithm: 'greedy',
        evaluation: 'evaluation.yaml',
        watchdog: false,
        optimization: {
          editable: {
            ...(project ? { source: true } : {}),
            skills: [{ name: 'review', operations: ['modify'] }],
          },
          ...(project ? { source: { include: ['main.mjs'] } } : {}),
        },
      }),
    );
    await assert.rejects(
      rt.manager.run(recipe, { id: 'private-resources-' + project }),
      /private state/,
    );
  }
  for (const file of await readdir(store, {
    withFileTypes: true,
    recursive: true,
  })) {
    if (!file.isFile()) continue;
    const bytes = await readFile(join(file.parentPath, file.name));
    assert.ok(
      !bytes.includes(marker) &&
        !bytes.includes(Buffer.from(marker).toString('base64')),
      file.name,
    );
  }
});

test('reject private inputs before SDK cache publication, including disabled Skill attachments', async (t) => {
  const { root, store, directory } = await fixture(t);
  const rt = await createRuntime({
    rootDirectory: store,
    homeDirectory: false,
  });
  t.after(() => rt.dispose());
  const skill = join(directory, 'skills/review');
  await mkdir(skill, { recursive: true });
  await writeFile(
    join(skill, 'SKILL.md'),
    '---\nname: review\ndescription: review\n---\nReview.',
  );
  const recipe = join(root, 'rsi.yaml');
  await writeFile(
    recipe,
    JSON.stringify({
      algorithm: 'greedy',
      watchdog: false,
      evaluation: 'evaluation.yaml',
      optimization: {
        editable: { skills: [{ name: 'review', operations: ['modify'] }] },
      },
    }),
  );
  isolateHome(t, root);
  for (const [i, path] of [
    join(directory, 'credentials.yaml'),
    join(skill, 'client.key'),
    join(skill, 'package.json'),
  ].entries()) {
    await writeFile(
      path,
      JSON.stringify({ url: 'https://example.org/?token=private-test-value' }),
    );
    const resources = {
      ...(i === 0 ? { path: directory } : { skills: [skill] }),
      activation: { 'skills/review': i === 0 },
    };
    await writeFile(
      join(root, 'evaluation.yaml'),
      JSON.stringify({
        benchmark: 'gpqa',
        evaluation: {
          solver: {
            name: 'qwencode',
            config: { runtime: { version: '0.28.0' }, resources },
          },
        },
      }),
    );
    await assert.rejects(
      rt.manager.run(recipe, { id: 'rejected-' + i }),
      /private state/,
    );
    await rm(path);
    await assert.rejects(
      readdir(join(root, '.cache/arsi-evaluator/resources')),
      { code: 'ENOENT' },
    );
  }
});

test('reject invalid active and inactive Skill contents before publishing the SDK inventory', async (t) => {
  const { root, store, directory } = await fixture(t);
  isolateHome(t, root);
  const rt = await createRuntime({
    rootDirectory: store,
    homeDirectory: false,
  });
  t.after(() => rt.dispose());
  const skill = join(directory, 'skills/review');
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), 'not a valid Skill');
  const pkg = join(directory, 'review');
  await mkdir(join(pkg, 'tools/audit'), { recursive: true });
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({ pi: { skills: ['./tools/audit'] } }),
  );
  await writeFile(join(pkg, 'tools/audit/SKILL.md'), 'not a valid Skill');
  const mixed = join(directory, 'mixed');
  await mkdir(join(mixed, 'tools/audit'), { recursive: true });
  await writeFile(
    join(mixed, 'package.json'),
    JSON.stringify({ pi: { skills: ['./tools'] } }),
  );
  await writeFile(
    join(mixed, 'tools/audit/SKILL.md'),
    '---\nname: audit\ndescription: Audit\n---\nInspect',
  );
  await writeFile(join(mixed, 'tools/direct.md'), 'not a valid Skill');
  const recipe = join(root, 'rsi.yaml');
  await writeFile(
    recipe,
    JSON.stringify({
      algorithm: 'greedy',
      watchdog: false,
      evaluation: 'evaluation.yaml',
      optimization: {
        editable: { skills: [{ name: 'review', operations: ['modify'] }] },
      },
    }),
  );
  for (const name of ['pi', 'simpleagent']) {
    for (const enabled of [true, false]) {
      for (const [index, resources] of [
        {
          skills: [skill],
          activation: { 'skills/review': enabled },
        },
        { plugins: [pkg], activation: { 'plugins/review': enabled } },
        { plugins: [mixed], activation: { 'plugins/mixed': enabled } },
      ].entries()) {
        await writeFile(
          join(root, 'evaluation.yaml'),
          JSON.stringify({
            benchmark: 'gpqa',
            evaluation: {
              solver: {
                name,
                config: { runtime: { version: '1.1.0' }, resources },
              },
            },
          }),
        );
        await assert.rejects(
          rt.manager.run(recipe, {
            id: 'invalid-' + name + '-' + enabled + '-' + index,
          }),
          /Skill frontmatter is missing/,
        );
        await assert.rejects(
          readdir(join(root, '.cache/arsi-evaluator/resources')),
          { code: 'ENOENT' },
        );
      }
    }
  }
});

test('full recipes validate the initial inventory using the bound Solver when application.harness is omitted', async (t) => {
  for (const name of ['pi', 'qwencode']) {
    const { root, store, directory } = await fixture(t);
    const rt = await createRuntime({
      rootDirectory: store,
      homeDirectory: false,
    });
    t.after(() => rt.dispose());
    const marker = 'instruction-content-fixture';
    const path = name === 'pi' ? 'AGENTS.md' : 'instructions/CLAUDE.md';
    if (name === 'qwencode') await mkdir(join(directory, 'instructions'));
    await writeFile(join(directory, path), marker);
    const recipe = join(root, 'rsi.yaml');
    await writeFile(
      recipe,
      JSON.stringify({
        schemaVersion: 'rsi.recipe/v1',
        id: 'full-recipe',
        watchdog: false,
        memory: false,
        reflection: false,
        application: {
          plugin: 'application.harness',
          config: {
            root: 'resources',
            baseline: { directory },
            target: {
              schema: {
                schemaVersion: 'rsi.target/v1',
                id: 'instructions',
                entries: [
                  {
                    path,
                    kind: 'file',
                    description: 'improve',
                    changes: ['modify'],
                  },
                ],
              },
            },
          },
        },
        policy: {
          id: 'policy.greedy',
          config: { goal: 'improve', maxRounds: 1, unitIds: [] },
        },
        bindings: {
          agent: { plugin: 'agent.pi' },
          evaluator: {
            plugin: 'evaluator.agentbench',
            config: {
              benchmark: { name: 'gpqa' },
              evaluation: {
                solver: {
                  name,
                  config: {
                    runtime: { version: name === 'pi' ? '1.1.0' : '0.28.0' },
                  },
                },
              },
            },
          },
        },
      }),
    );
    const clean = await readFile(recipe, 'utf8');
    const unsafe = JSON.parse(clean);
    const secret = 'recipe-literal-credential-marker';
    unsafe.bindings.evaluator.config.services = {
      default: {
        model: 'fixture',
        base_url: 'http://127.0.0.1:1',
        api_key: secret,
      },
    };
    await writeFile(recipe, JSON.stringify(unsafe));
    await assert.rejects(
      rt.manager.run(recipe, { id: 'unsafe-' + name }),
      /environment reference/,
    );
    delete unsafe.watchdog;
    for (const [index, key] of [
      secret,
      695824061572,
      null,
      { bad: secret },
    ].entries()) {
      const id = 'default-' + name + '-' + index;
      unsafe.bindings.evaluator.config.services.default.api_key = key;
      await writeFile(recipe, JSON.stringify(unsafe));
      await assert.rejects(
        rt.manager.run(recipe, { id }),
        /environment reference/,
      );
      await assert.rejects(
        readdir(join(rt.manager.directory, 'experiments', id, 'watchdog')),
        { code: 'ENOENT' },
      );
    }
    unsafe.bindings.evaluator.config.services.default.api_key =
      '${SERVICE_KEY}';
    for (const watch of [false, undefined]) {
      unsafe.watchdog = watch;
      const config = unsafe.bindings.evaluator.config;
      for (const kind of ['hf', 'url']) {
        config.benchmark.config = kind === 'hf' ? { hfToken: secret } : {};
        config.services.default.base_url =
          'http://127.0.0.1:1/v1' +
          (kind === 'url' ? '?api_key=' + secret : '');
        await writeFile(recipe, JSON.stringify(unsafe));
        const id = 'private-' + kind + '-' + name + '-' + String(watch);
        await assert.rejects(
          rt.manager.run(recipe, { id }),
          kind === 'hf'
            ? /hfToken must be an environment reference/
            : /credential-free URL/,
        );
        await assert.rejects(
          readdir(join(rt.manager.directory, 'experiments', id, 'watchdog')),
          { code: 'ENOENT' },
        );
      }
    }
    await writeFile(recipe, clean);
    // Stop a valid Pi recipe at service validation, before any model request.
    await assert.rejects(
      rt.manager.run(recipe, { id: 'bound-' + name }),
      name === 'pi'
        ? /at least one service/
        : /Unsupported instructions for qwencode/,
    );
    let stored = false;
    for (const f of await readdir(store, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!f.isFile()) continue;
      const bytes = await readFile(join(f.parentPath, f.name));
      assert.ok(
        !bytes.includes(secret) &&
          !bytes.includes(Buffer.from(secret).toString('base64')),
        f.name,
      );
      stored ||=
        bytes.includes(marker) ||
        bytes.includes(Buffer.from(marker).toString('base64'));
    }
    assert.equal(stored, name === 'pi');
  }
});

test('private source state is rejected before it reaches candidate storage', async (t) => {
  const { directory, context } = await fixture(t);
  await writeFile(join(directory, 'auth.json'), '{}');
  await assert.rejects(
    checkSourceTree(directory, context.signal),
    /private state/,
  );
});
