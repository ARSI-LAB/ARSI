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
import { createHash } from 'node:crypto';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { loadConfig } from 'arsi-evaluator';
import { object } from '../../src/shared/json.js';
import { readYaml } from '../../src/shared/yaml.js';
import { conditions } from '../../src/plugins/evaluator-agentbench/conditions.js';
import { prepareEvaluationConfig } from '../../src/plugins/shared/evaluator-adapter/harness-config.js';
import { readHarnessTemplate } from '../../src/plugins/shared/evaluator-adapter/harness-template.js';
import {
  stageBenchmark,
  writeReplay,
} from '../../src/plugins/shared/evaluator-adapter/harness-replay.js';

async function temporary(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'harness-replay-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function solverConfig(config: unknown) {
  return object(object(object(object(config).evaluation).solver).config);
}

test('parallel project calls survive workspace removal and preserve the complete selection', async (t) => {
  const root = await temporary(t);
  const input = join(root, 'input');
  const templateFile = join(input, 'evaluation.yaml');
  await mkdir(join(input, 'initial'), { recursive: true });
  await writeFile(join(input, 'initial', 'main.mjs'), 'export {};');
  const entry = {
    executable: 'node',
    args: ['main.mjs', '--api-path', '/v1/chat/completions'],
  };
  const invocation = { args: ['--api-path', '/v1/chat/completions'] };
  const build = [
    { executable: 'node', args: ['test.mjs', '--route', '/health'] },
  ];
  const template = {
    environment: 'local',
    benchmark: { name: 'gpqa', config: { localPath: 'questions.csv' } },
    evaluation: {
      solver: {
        name: 'custom',
        config: { runtime: { path: 'initial', entry, build }, invocation },
      },
    },
    run: { maxUnits: 2, offset: 1, timeoutSeconds: 120 },
    output: { directory: './original-runs' },
  };
  await writeFile(templateFile, JSON.stringify(template));
  await writeFile(join(input, 'questions.csv'), 'locked');
  const { template: config } = await readHarnessTemplate(
    'input/evaluation.yaml',
    join(root, 'rsi.yaml'),
  );
  await stageBenchmark(config, join(input, 'locked'), undefined, 'lock');
  await writeFile(join(input, 'questions.csv'), 'unrelated change');
  const before = structuredClone(config);
  const variants = ['baseline', 'selected'];
  await Promise.all(
    variants.map(async (name, index) => {
      const directory = join(input, name);
      const workspace = join(directory, 'lease');
      await mkdir(join(workspace, 'source'), { recursive: true });
      await writeFile(join(workspace, 'source', 'main.mjs'), name);
      await writeFile(join(workspace, 'source', 'test.mjs'), 'protected');
      for (const skill of ['edit', 'fixed']) {
        const path = join(workspace, 'resources', 'skills', skill);
        await mkdir(path, { recursive: true });
        await writeFile(
          join(path, 'SKILL.md'),
          '---\nname: ' +
            skill +
            '\ndescription: Test\n---\n' +
            (skill === 'edit' ? name : 'unchanged'),
        );
      }
      const execution = {
        directory: workspace,
        root: 'project',
        resourceDigest: 'resource-' + name,
        artifactDigest: 'tree-' + name,
      };
      const prepared = prepareEvaluationConfig(config, {
        directory,
        execution,
        taskIds: ['test:' + index],
      });
      await writeReplay(prepared, directory, {
        source: true,
        execution,
        candidateRef: name,
        signal: new AbortController().signal,
      });
      const target = join(root, name);
      await mkdir(target);
      for (const part of [
        'source',
        'resources',
        'dataset.csv',
        'evaluator.yaml',
        'candidate.json',
      ])
        await cp(join(directory, part), join(target, part), {
          recursive: true,
        });
    }),
  );
  assert.deepEqual(config, before);
  assert.deepEqual(await readYaml(templateFile), template);
  await rm(input, { recursive: true, force: true });
  for (const [index, name] of variants.entries()) {
    const target = join(root, name);
    const path = join(target, 'evaluator.yaml');
    const yaml = await readFile(path, 'utf8');
    const receipt = await readYaml(join(target, 'candidate.json'));
    assert.equal(receipt.candidateRef, name);
    assert.equal(receipt.artifactRef, 'tree-' + name);
    assert.equal(
      receipt.evaluatorSha256,
      createHash('sha256').update(yaml).digest('hex'),
    );
    const saved = await readYaml(path);
    assert.deepEqual(solverConfig(saved), {
      runtime: { path: './source', entry, build },
      invocation,
      resources: { path: './resources' },
    });
    assert.deepEqual(saved.run, {
      unitIds: ['test:' + index],
      timeoutSeconds: 120,
    });
    assert.equal(await readFile(join(target, 'dataset.csv'), 'utf8'), 'locked');
    assert.equal(
      await readFile(join(target, 'source', 'main.mjs'), 'utf8'),
      name,
    );
    assert.equal(
      await readFile(join(target, 'source', 'test.mjs'), 'utf8'),
      'protected',
    );
    for (const skill of ['edit', 'fixed']) {
      const text = await readFile(
        join(target, 'resources', 'skills', skill, 'SKILL.md'),
        'utf8',
      );
      assert.equal(
        text.split('\n').at(-1),
        skill === 'edit' ? name : 'unchanged',
      );
    }
    await rm(join(target, 'candidate.json'));
    const networkConfigPath = join(target, 'network.yaml');
    await writeFile(networkConfigPath, '{}');
    const loaded = await loadConfig(
      path,
      {},
      { EVALUATOR_CACHE_DIR: join(target, 'cache') },
      { networkConfigPath },
    );
    assert.equal(loaded.experiment.components.solver!.name, 'custom');
    assert.deepEqual(loaded.experiment.run.unitIds, ['test:' + index]);
    assert.equal(loaded.experiment.output.directory, join(target, 'runs'));
  }
});

test('explicit MCP settings survive the public YAML and remain comparison conditions', async (t) => {
  const root = await temporary(t);
  const file = join(root, 'template.yaml');
  const server = {
    name: 'calc',
    transport: 'http',
    url: 'https://example.invalid/mcp',
  };
  async function read(mcpServers: unknown[], disabled = false) {
    const config = {
      runtime: { version: '0.2.2-rc.1' },
      resources: { mcpServers },
      ...(disabled ? { capabilities: { mcp: 'disabled' } } : {}),
    };
    await writeFile(
      file,
      JSON.stringify({
        benchmark: 'gpqa',
        evaluation: { solver: { name: 'dsh', config } },
      }),
    );
    return readHarnessTemplate('template.yaml', join(root, 'rsi.yaml'));
  }
  const options = {
    directory: root,
    execution: { directory: root, root: 'resources' },
    taskIds: [],
  };
  const { template } = await read([server]);
  const prepared = prepareEvaluationConfig(template, options);
  await writeReplay(prepared, root, { source: false });
  const restored = await readYaml(join(root, 'evaluator.yaml'));
  const config = solverConfig(restored);
  assert.deepEqual(config.resources, { mcpServers: [server] });
  assert.equal(config.agentMcpServers, undefined);
  const other = await read([{ ...server, url: 'https://another.invalid/mcp' }]);
  assert.notDeepEqual(
    conditions(prepared, null, options.execution).fixed,
    conditions(
      prepareEvaluationConfig(other.template, options),
      null,
      options.execution,
    ).fixed,
  );
  await assert.rejects(read([server, server]), /duplicate/iu);
  await assert.rejects(read([server], true), /disabled/iu);
});

test('fixed programs replay without adjacent files or stale resources and keep credentials as references', async (t) => {
  const root = await temporary(t);
  const path = join(root, 'agent');
  await writeFile(path, 'first', { mode: 0o755 });
  await writeFile(join(root, 'auth.json'), 'private');
  const config = { runtime: { path }, resources: { skills: ['./stale'] } };
  const services = {
    default: {
      model: 'model',
      base_url: 'https://example.invalid',
      api_key: '${MODEL_API_KEY}',
    },
  };
  const template = {
    services,
    benchmark: 'gpqa',
    evaluation: { solver: { name: 'custom', config } },
  };
  const directory = join(root, 'replay');
  const options = {
    directory,
    execution: { directory: root, resourceDigest: null },
    taskIds: [],
  };
  assert.throws(
    () => prepareEvaluationConfig(template, options),
    /Unresolved Harness resource selector: skills/,
  );
  const prepared = prepareEvaluationConfig(
    {
      ...template,
      evaluation: {
        solver: {
          name: 'custom',
          config: { runtime: { path }, resources: { path: './stale' } },
        },
      },
    },
    options,
  );
  const sha256 = await writeReplay(prepared, directory, { source: false });
  const bytes = await readFile(join(directory, 'evaluator.yaml'));
  assert.equal(sha256, createHash('sha256').update(bytes).digest('hex'));
  await writeFile(path, 'changed');
  const saved = await readYaml(join(directory, 'evaluator.yaml'));
  assert.deepEqual(solverConfig(saved), {
    runtime: { path: './runtime/agent' },
  });
  assert.deepEqual(await readdir(join(directory, 'runtime')), ['agent']);
  assert.equal(
    await readFile(join(directory, 'runtime', 'agent'), 'utf8'),
    'first',
  );
  assert.deepEqual(saved.services, services);
  const rejected = await temporary(t);
  await assert.rejects(
    writeReplay(
      {
        ...prepared,
        services: { default: { ...services.default, api_key: 'literal' } },
      },
      rejected,
      { source: false },
    ),
    /environment reference/,
  );
  await assert.rejects(readFile(join(rejected, 'evaluator.yaml')), {
    code: 'ENOENT',
  });
  for (const invalid of [
    { api_key: 'literal' },
    { base_url: 'https://user:secret@example.invalid' },
  ]) {
    const value = {
      ...template,
      services: { default: { ...services.default, ...invalid } },
    };
    assert.throws(
      () => prepareEvaluationConfig(value, options),
      /environment reference|credential-free/,
    );
  }
});

test('reject hidden private data and links before publishing a replay', async (t) => {
  const root = await temporary(t);
  const path = join(root, 'tasks');
  await mkdir(path);
  await writeFile(join(path, '.env.production'), 'private');
  const options = {
    directory: root,
    execution: { directory: root },
    taskIds: [],
  };
  const template = {
    benchmark: { name: 'harbor', config: { source: { kind: 'local', path } } },
    evaluation: {
      solver: { name: 'codex', config: { runtime: { version: '0.167.0' } } },
    },
  };
  const prepared = prepareEvaluationConfig(template, options);
  const dest = join(root, 'output');
  await assert.rejects(
    writeReplay(prepared, dest, { source: false }),
    /private state/iu,
  );
  await assert.rejects(readFile(join(dest, 'evaluator.yaml')), {
    code: 'ENOENT',
  });
  if (process.platform !== 'win32') {
    const link = join(root, 'outside');
    await symlink(path, link);
    const config = { benchmark: { config: { localPath: link } } };
    await assert.rejects(
      stageBenchmark(config, join(root, 'other')),
      /ordinary/,
    );
    assert.equal(config.benchmark.config.localPath, link);
  }
});
