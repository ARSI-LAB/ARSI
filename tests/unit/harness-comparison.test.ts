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

import { conditions } from '../../src/plugins/evaluator-agentbench/conditions.js';
import { candidateResourceDigest } from '../../src/plugins/application-harness/resources.js';
import { inspectHarnessResources } from 'arsi-evaluator';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { object } from '../../src/shared/json.js';
import { prepareEvaluationConfig } from '../../src/plugins/shared/evaluator-adapter/harness-config.js';
import { parseTarget } from '../../src/plugins/shared/file-application/target.js';
const config = {
  services: { default: { auth: 'native', model: 'fixture' } },
  benchmark: { name: 'gpqa' },
  environment: 'local',
  evaluation: {
    solver: { name: 'codex', config: { runtime: { version: '0.167.0' } } },
  },
  run: { maxUnits: 1 },
};

test('native baseline omits resources and preserves the target', () => {
  const original = structuredClone(config);
  const evaluate = (digest: string | null) =>
    prepareEvaluationConfig(config, {
      taskIds: ['test:0'],
      directory: 'output',
      execution: {
        directory: 'candidate',
        resourceDigest: digest,
        root: 'resources',
      },
    });
  assert.deepEqual(evaluate(null).evaluation, config.evaluation);
  assert.deepEqual(evaluate('digest').evaluation, {
    solver: {
      name: 'codex',
      config: {
        runtime: { version: '0.167.0' },
        resources: { path: 'candidate' },
      },
    },
  });
  assert.deepEqual(evaluate('digest').run?.unitIds, ['test:0']);
  assert.deepEqual(config, original);
});

test('native resource candidates use the same digest as the matching Solver', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-identity-'));
  try {
    await mkdir(join(root, 'skills', 'inspect'), { recursive: true });
    await writeFile(
      join(root, 'skills', 'inspect', 'SKILL.md'),
      '---\nname: inspect\ndescription: Check the task.\n---\nVerify.',
    );
    for (const name of ['pi', 'jiuwenswarm']) {
      assert.equal(
        await candidateResourceDigest(root, name),
        (await inspectHarnessResources(root, name)).digest,
      );
    }
    assert.notEqual(
      await candidateResourceDigest(root, 'pi'),
      await candidateResourceDigest(root, 'jiuwenswarm'),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('Pi compares Skill edits but keeps actual SDK, build recipe and dependency changes visible', () => {
  const prepared = prepareEvaluationConfig(config, {
    directory: '/result',
    taskIds: [],
    execution: {
      directory: '/candidate',
      root: 'resources',
      resourceDigest: null,
    },
  });
  const fixed = (artifact: string, override: Record<string, string> = {}) =>
    conditions(
      prepared,
      {
        run: {
          runtimeProvenance: {
            harness: 'pi',
            artifact,
            solverResourceContent: artifact,
            installation: artifact,
            runtimeContent: artifact,
            runtimeSourceContent: 'sdk',
            runtimeRecipeContent: 'runner',
            runtimeDependencyContent: 'lock',
            ...override,
          },
        },
      },
      { root: 'resources' },
    ).fixed;
  assert.deepEqual(fixed('base'), fixed('child'));
  for (const field of [
    'runtimeSourceContent',
    'runtimeRecipeContent',
    'runtimeDependencyContent',
  ])
    assert.notDeepEqual(
      fixed('base'),
      fixed('child', { [field]: 'different' }),
    );
});

test('native resource identity follows the declared tree for SimpleAgent', () => {
  const evaluate = (name: string, harness: string) =>
    prepareEvaluationConfig(
      {
        ...config,
        evaluation: {
          solver: { name, config: { runtime: { version: '1.1.0' } } },
        },
      },
      {
        taskIds: [],
        directory: 'job',
        execution: {
          directory: 'candidate',
          harness,
          root: 'resources',
          resourceDigest: 'digest',
        },
      },
    );
  assert.equal(
    object(evaluate('simpleagent', 'pi').evaluation!.solver).name,
    'simpleagent',
  );
  assert.throws(() => evaluate('simpleagent', 'dsh'), /another Harness/);
  assert.throws(() => evaluate('codex', 'pi'), /another Harness/);
});

test('portable output varies only for editable source, preserving the build and platform', () => {
  const prepared = prepareEvaluationConfig(config, {
    directory: '/result',
    taskIds: [],
    execution: {
      directory: '/candidate',
      root: 'resources',
      resourceDigest: null,
    },
  });
  const compare = (
    editSource: boolean,
    output: string,
    build = 'build',
    platform = 'linux/amd64',
  ) =>
    conditions(
      prepared,
      {
        run: {
          runtimeProvenance: {
            runtimeArtifactContent: output,
            runtimeBuildContent: build,
            runtimePlatform: platform,
          },
        },
      },
      { root: 'project', editSource },
    ).fixed;
  assert.deepEqual(compare(true, 'one'), compare(true, 'two'));
  assert.notDeepEqual(compare(false, 'one'), compare(false, 'two'));
  assert.notDeepEqual(compare(true, 'one'), compare(true, 'one', 'other'));
  assert.notDeepEqual(
    compare(true, 'one'),
    compare(true, 'one', 'build', 'linux/arm64'),
  );
});

test('project comparisons use the Target for both YAML forms and reject inconsistent declarations', async () => {
  const { editsSource } = await import(
    '../../src/plugins/application-harness/source-scope.js'
  );
  const entries = (path: string) =>
    parseTarget({
      schemaVersion: 'rsi.target/v1',
      id: 'test',
      entries: [
        { path, kind: 'file', description: 'selected', changes: ['modify'] },
      ],
    }).entries;
  for (const [path, expected] of [
    ['source/main.js', true],
    ['resources/skills/check/SKILL.md', false],
  ] as const) {
    const target = entries(path);
    assert.equal(editsSource(target), expected);
    assert.equal(editsSource(target, expected), expected);
    assert.throws(() => editsSource(target, !expected), /contradicts/);
    const fixed = (hash: string) =>
      conditions(
        prepareEvaluationConfig(config, {
          taskIds: [],
          directory: '/tmp/output',
          execution: { root: 'project', directory: '/tmp/project' },
        }),
        { run: { runtimeProvenance: { runtimeSourceContent: hash } } },
        { root: 'project', editSource: editsSource(target) },
      ).fixed;
    if (expected) assert.deepEqual(fixed('a'), fixed('b'));
    else assert.notDeepEqual(fixed('a'), fixed('b'));
  }
});
