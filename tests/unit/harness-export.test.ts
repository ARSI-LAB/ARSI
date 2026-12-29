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

import { mkdir, writeFile, realpath } from 'node:fs/promises';
import { applyHarness } from '../../src/runtime/manager/apply-harness.js';
import { prepareHarnessRecipe } from '../../src/runtime/loaders/harness-recipe.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspectHarnessResources } from 'arsi-evaluator';
import { object, string } from '../../src/shared/json.js';
import { readYaml } from '../../src/shared/yaml.js';
import { parseConfig } from '../../src/shared/schema.js';
import { configSchema } from '../../src/plugins/application-harness/schema.js';
import { configSchema as filesConfigSchema } from '../../src/plugins/application-files/schema.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { Manager } from '../../src/runtime/manager/index.js';
import {
  exportHarness,
  saveHarnessResult,
} from '../../src/runtime/manager/export-harness.js';
import { lockHarnessRuntime } from '../../src/plugins/shared/evaluator-adapter/harness-runtime.js';
import {
  CANDIDATE_TREE_FORMAT,
  canonicalCandidateTreeDigest,
} from '../../src/plugins/shared/candidate-tree.js';

for (const example of [
  'dsh-gepa',
  'dsh-harness2',
  'dsh-wikiskill',
  'dsh-gym-gaia',
]) {
  test(
    example + ' exports native DSH files through the same resource identity',
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'arsi-export-'));
      const registry = new Registry();
      const manager = new Manager({ registry, rootDirectory: root });
      t.after(async () => {
        await manager.dispose();
        await registry.dispose();
        await rm(root, { recursive: true, force: true });
      });
      const from = resolve('examples/harness', example);
      const recipe = await readYaml(join(from, 'recipe.yaml'));
      const application = object(recipe.application);
      const app = object(application.config);
      const tree = application.plugin === 'application.files';
      assert.equal(app.root, undefined);
      assert.equal(app.harness, undefined);
      assert.equal(app.resourceContract, undefined);
      parseConfig(tree ? filesConfigSchema : configSchema, app, 'example');
      assert.throws(() =>
        parseConfig(
          tree ? filesConfigSchema : configSchema,
          { ...app, root: 'plugins' },
          'old-root',
        ),
      );
      await lockHarnessRuntime(recipe, root, undefined, undefined, from);
      assert.equal(app.harness, tree ? undefined : 'dsh');
      const ref = 'candidate';
      const baseline = join(from, 'baseline');
      const artifactRef = await manager.artifactsFor(example).capture(baseline);
      await manager.facts.write('experiments', example, {
        id: example,
        application: { initialCandidateRef: ref },
        output:
          example === 'dsh-gepa'
            ? { bestCandidateRef: ref, selectionTaskIds: ['selection'] }
            : example === 'dsh-wikiskill'
              ? {
                  candidateRef: ref,
                  measurementRef: 'compare',
                  testMeasurementRef: 'held-out',
                }
              : { candidateRef: ref },
      });
      await manager.facts.write('definitions', example, { recipe });
      await manager
        .records(example)
        .write('candidates', ref, { ref, experimentId: example, artifactRef });
      const tasks = ['task/b', 'task/a'];
      if (example === 'dsh-wikiskill') {
        const artifactRef = await manager
          .artifactsFor(example)
          .putJson({ requestedTaskIds: tasks });
        await manager.records(example).write('measurements', 'compare', {
          ref: 'compare',
          experimentId: example,
          candidateRef: ref,
          profile: { schemaId: 'measurement.agentbench/v1', artifactRef },
        });
      }
      const out = join(root, 'export');
      const record = await manager.get(example);
      const saved = await saveHarnessResult(
        manager,
        example,
        example === 'dsh-harness2'
          ? {
              ...record,
              output: {
                deliveries: [{ candidateRef: ref }, { candidateRef: ref }],
              },
            }
          : record,
      );
      assert.ok(saved);
      const destination = string(saved.directory);
      if (example === 'dsh-harness2')
        assert.deepEqual((await readdir(destination)).sort(), [
          'candidate-1',
          'deliveries.json',
        ]);
      else {
        await writeFile(join(destination, 'candidate.json'), 'user copy');
        await assert.rejects(
          saveHarnessResult(manager, example, record),
          /EEXIST/,
        );
        assert.equal(
          await readFile(join(destination, 'candidate.json'), 'utf8'),
          'user copy',
        );
      }
      const receipt = await exportHarness(manager, example, out);
      assert.equal(
        tree ? receipt.candidateDigest : receipt.resourceDigest,
        tree
          ? await canonicalCandidateTreeDigest(baseline)
          : (await inspectHarnessResources(baseline, 'dsh')).digest,
      );
      assert.equal(
        object(receipt).candidateFormat,
        tree ? CANDIDATE_TREE_FORMAT : undefined,
      );
      assert.deepEqual(
        tree ? receipt.fileChanges : receipt.resourceChanges,
        [],
      );
      assert.deepEqual(
        await readdir(join(out, tree ? 'candidate' : 'resources')),
        ['plugins'],
      );
      assert.deepEqual(
        JSON.parse(await readFile(join(out, 'candidate.json'), 'utf8')),
        receipt,
      );
      if (example === 'dsh-gym-gaia') {
        assert.deepEqual((await readdir(out)).sort(), [
          'candidate',
          'candidate.json',
        ]);
        assert.equal(receipt.evaluatorSha256, undefined);
      } else {
        const replay = await readYaml(join(out, 'evaluator.yaml'));
        if (example === 'dsh-gepa')
          assert.deepEqual(object(replay.run).unitIds, ['selection']);
        if (example === 'dsh-wikiskill')
          assert.deepEqual(object(replay.run).unitIds, tasks);
        const solver = object(object(replay.evaluation).solver);
        const options = object(solver.config);
        assert.equal(string(object(options.runtime).version), '0.2.2-rc.1');
        assert.equal(object(options.resources).path, './resources');
        const config = object(object(object(recipe.bindings).evaluator).config);
        object(object(object(config.evaluation).solver).config).runtime = {
          version: 'latest',
        };
        await manager.facts.write('definitions', example, { recipe });
        const unsafe = join(root, 'unpinned');
        await assert.rejects(
          exportHarness(manager, example, unsafe),
          /pinned version/,
        );
        await assert.rejects(readdir(unsafe), { code: 'ENOENT' });
      }
    },
  );
}

test('fixed-source Skill preset can deliver the first Skill and rejects a changed program', async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'arsi-first-skill-')),
  );
  const registry = new Registry();
  const manager = new Manager({ registry, rootDirectory: root });
  t.after(async () => {
    await manager.dispose();
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const id = 'first-skill';
  const home = join(root, 'home');
  const project = join(root, 'project');
  const source = join(project, 'source');
  await mkdir(home);
  await mkdir(source, { recursive: true });
  await writeFile(join(source, 'cli.js'), '// fixed');
  await writeFile(
    join(root, 'evaluation.yaml'),
    JSON.stringify({
      benchmark: { name: 'gpqa' },
      evaluation: {
        solver: { name: 'qwencode', config: { runtime: { path: source } } },
      },
    }),
  );
  const recipe = await prepareHarnessRecipe(
    {
      algorithm: 'greedy',
      evaluation: 'evaluation.yaml',
      optimization: { editable: ['skill'] },
    },
    join(root, 'rsi.yaml'),
  );
  await manager.facts.write('experiments', id, {
    id,
    application: {
      initialCandidateRef: 'baseline',
      target: object(object(object(recipe.application).config).target).schema,
    },
    output: { candidateRef: 'candidate' },
  });
  await manager.facts.write('definitions', id, { recipe });
  const save = async (ref: string) =>
    manager.records(id).write('candidates', ref, {
      ref,
      experimentId: id,
      artifactRef: await manager.artifactsFor(id).capture(project),
    });
  await save('baseline');
  const skill = join(project, 'resources', 'skills', 'audit');
  await mkdir(skill, { recursive: true });
  const text = '---\nname: audit\ndescription: Review\n---\nInspect.\n';
  await writeFile(join(skill, 'SKILL.md'), text);
  await save('candidate');
  const target = { solver: 'qwencode', home };
  await applyHarness(manager, id, target, {
    only: ['skills/audit'],
    confirm: true,
  });
  assert.equal(
    await readFile(join(home, 'skills/audit/SKILL.md'), 'utf8'),
    text,
  );
  await writeFile(join(source, 'cli.js'), 'changed');
  await save('changed');
  await assert.rejects(
    applyHarness(manager, id, target, { candidate: 'changed', confirm: true }),
    /Fixed Harness source changed/,
  );
});
