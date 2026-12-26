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

import { mkdir, writeFile } from 'node:fs/promises';
import { archiveItemExecution } from '../../src/plugins/shared/evaluator-adapter/measurement.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { object } from '../../src/shared/json.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '../../src/shared/schema.js';
import { operatorbenchConfigSchema as configSchema } from '../../src/plugins/evaluator-operatorbench/schema.js';
import { RuntimeContext } from '../../src/contracts/index.js';
import { createOperatorbench } from '../../src/plugins/evaluator-operatorbench/service.js';
import { operatorbenchDefinition } from '../../src/plugins/evaluator-operatorbench/index.js';
import { Registry } from '../../src/runtime/registry/index.js';

test('operatorbench requires its task directory and an SDK benchmark', async (t) => {
  const registry = new Registry();
  t.after(() => registry.dispose());
  registry.registerOperation(operatorbenchDefinition);
  const definition = registry.get(operatorbenchDefinition.id);
  await assert.rejects(
    definition.create({ benchmark: 'kernel' }, new RuntimeContext()),
    /required property 'task'/,
  );
  await assert.rejects(
    definition.create(
      { mode: 'sdk', task: { directory: '/unused' } },
      new RuntimeContext(),
    ),
    /required property 'benchmark'/,
  );
});

test('operatorbench rejects invalid bound configs before acquiring a candidate, writing inputs or charging', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-invalid-operator-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const context = new RuntimeContext().extend({
    directory,
    signal: new AbortController().signal,
    withInstance: async () =>
      assert.fail('Invalid config acquired a candidate'),
    charge: async () => assert.fail('Invalid config charged the budget'),
  });
  const task = {
    directory: fileURLToPath(
      new URL(
        '../../examples/artifacts/kernel/transpose-copy-triton/task/',
        import.meta.url,
      ),
    ),
  };
  for (const [overrides, error] of [
    [{ fixtures: 'unused' }, /unknown field fixtures/],
    [{ services: {} }, /services is owned by RSI/],
    [{ benchmark: 'agentx' }, /benchmark.name=kernel/],
    [
      { benchmark: { name: 'kernel', config: { manifest: 'external.json' } } },
      /manifest is owned by RSI/,
    ],
    [{ output: { directory: 'external' } }, /output.directory is owned by RSI/],
    [
      {
        services: {
          default: {
            model: 'fixture',
            base_url: 'unused',
            api_key: '${TEST_KEY}',
          },
        },
      },
      /services is owned by RSI/,
    ],
  ] as const) {
    const operation = await createOperatorbench(
      { task, benchmark: 'kernel', ...overrides },
      context,
    );
    try {
      await assert.rejects(
        operation.execute(
          { action: 'evaluate', candidateRef: 'candidate', caseIds: ['fixed'] },
          context,
        ),
        error,
      );
    } finally {
      await operation.dispose();
    }
  }
  assert.deepEqual(await readdir(directory), []);
});

test('operatorbench accepts native SDK configuration without redundant mode and timing settings', () => {
  validate(
    configSchema,
    {
      task: { directory: '/fixture/task' },
      benchmark: { name: 'kernel', config: { profiling: { roundNum: 0 } } },
    },
    'operatorbench config',
  );
});

test('operatorbench accepts configured timing counts and SDK resource controls above former ceilings', () => {
  validate(
    configSchema,
    {
      task: { directory: '/fixture/task' },
      benchmark: {
        name: 'kernel',
        config: {
          warmup: 10001,
          repeat: 4097,
          outputLimitBytes: 4 * 1024 * 1024,
          cleanupGraceMs: 500,
          cleanupTimeoutMs: 5000,
          profiling: { enabled: false, cacheMaxEntries: 1024, retryDelayMs: 0 },
        },
      },
      run: { timeoutSeconds: 60 },
    },
    'operatorbench config',
  );
});

test('operator evidence follows the selected SDK attempt and keeps logs and profiles private', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-kernel-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = { runId: 'run', unitId: 'case/a', attemptId: 'call' };
  const dir = join(root, 'kernels', 'case-1', 'attempts', 'call');
  for (const name of ['logs', 'outputs', 'profiling']) {
    await mkdir(join(dir, name), { recursive: true });
    await writeFile(join(dir, name, 'data'), 'evidence');
  }
  await writeFile(join(dir, 'result.json'), JSON.stringify({ key }));
  const context = new RuntimeContext().extend({
    artifacts: new FileArtifacts(join(root, 'artifacts')),
  });
  const run = {
    runId: 'run',
    protocol: { root: 'kernels' },
    units: [{ id: key.unitId, directory: 'case-1' }],
  };
  const archive = () =>
    archiveItemExecution(
      context,
      { runDirectory: root, snapshot: { run } },
      key.unitId,
      key.attemptId,
      null,
      null,
    );
  const result = await archive();
  assert.deepEqual(
    result.entries.map((v) => [object(v).id, object(v).access]),
    [
      ['case/a/call/logs', 'private'],
      ['case/a/call/outputs', 'delivery'],
      ['case/a/call/profiling', 'private'],
    ],
  );
  await writeFile(
    join(dir, 'result.json'),
    JSON.stringify({ key: { ...key, unitId: 'other' } }),
  );
  await assert.rejects(archive(), /identity mismatch/);
});
