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

import { FileFacts, FileArtifacts } from '../../src/runtime/storage/index.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../../src/entries/web/server.js';
import { createRuntime } from '../../src/runtime/context.js';

test('HTTP catalog exposes the registered kernel plugins and operator search Policy', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-entry-catalog-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = await createRuntime({ rootDirectory: root });
  const server = await createServer(runtime);
  try {
    const response = await server.inject({ url: '/api/catalog' });
    assert.equal(response.statusCode, 200);
    const catalog = response.json();
    assert.deepEqual(catalog.plugins.sort(), [
      'agent.claudecode',
      'agent.codex',
      'agent.dsh',
      'agent.opencode',
      'agent.pi',
      'agent.trae',
      'application.harness',
      'application.inference',
      'application.kernel',
      'board.shared',
      'evaluator.agentbench',
      'evaluator.gym',
      'evaluator.inferencebench',
      'evaluator.operatorbench',
      'memory.experience',
      'proposer.agent',
      'proposer.grid',
      'proposer.operator',
      'proposer.optuna',
      'proposer.pareto-evolution',
      'reflection.agent',
      'selector.artifact',
      'selector.inference',
      'selector.metric',
      'summarizer.operator',
      'team.roster',
      'verifier.harness',
    ]);
    assert.deepEqual(catalog.policies.sort(), [
      'policy.gepa',
      'policy.greedy',
      'policy.gym-rsi',
      'policy.harness2',
      'policy.memory.dreaming',
      'policy.operator-search',
      'policy.parameter-agent',
      'policy.parameter-grid',
      'policy.parameter-optuna',
      'policy.wikiskill',
    ]);
  } finally {
    await server.close();
    await runtime.dispose();
  }
});

test('The dashboard lists existing experiments and has no route to start or resume one', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-dashboard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
  });
  t.after(() => runtime.dispose());
  await runtime.manager.facts.write('experiments', 'existing', {
    id: 'existing',
    status: 'failed',
  });
  const server = await createServer(runtime);
  t.after(() => server.close());
  for (const payload of [
    { recipePath: 'recipe.yaml' },
    { recipePath: 'recipe.yaml', id: 'existing', resume: true },
  ]) {
    const response = await server.inject({
      method: 'POST',
      url: '/api/experiments',
      payload,
    });
    assert.equal(response.statusCode, 404);
  }
  const list = await server.inject({ url: '/api/experiments' });
  assert.equal(list.statusCode, 200);
  assert.deepEqual(
    list.json().map(({ id }: { id: string }) => id),
    ['existing'],
  );
  const detail = await server.inject({ url: '/api/experiments/existing' });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.json().status, 'failed');
});

test('HTTP exposes catalog and rejects cross-origin mutation before dispatch', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-entry-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let cancellations = 0;
  const server = await createServer({
    manager: {
      snapshots: (kind) => {
        throw new Error('Unexpected snapshot access for ' + kind);
      },
      facts: new FileFacts(join(directory, 'facts')),
      artifactsFor: () => new FileArtifacts(join(directory, 'artifacts')),
      list: async () => [],
      get: async (id) => ({ id, status: 'succeeded' }),
      cancel: async () => {
        cancellations++;
        throw new Error('Experiment is not running');
      },
    },
    registry: {
      catalog: () => ({ plugins: ['agent.pi'], policies: ['policy.harness2'] }),
    },
  });
  try {
    const catalog = await server.inject({ url: '/api/catalog' });
    assert.equal(catalog.statusCode, 200);
    assert.deepEqual(catalog.json().plugins, ['agent.pi']);
    const rejected = await server.inject({
      method: 'POST',
      url: '/api/experiments/stopped/cancel',
      headers: { origin: 'https://untrusted.example' },
    });
    assert.equal(rejected.statusCode, 403);
    assert.equal(cancellations, 0);
    const inactive = await server.inject({
      method: 'POST',
      url: '/api/experiments/stopped/cancel',
    });
    assert.equal(inactive.statusCode, 400);
    assert.deepEqual(inactive.json(), { error: 'Experiment is not running' });
    assert.equal(cancellations, 1);
  } finally {
    await server.close();
  }
});

test('public dashboard serves external reads and rejects every control before validation', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-public-dashboard-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = await createRuntime({ rootDirectory: root });
  t.after(() => runtime.dispose());
  const headers = {
    host: 'dashboard.example',
    origin: 'https://dashboard.example',
  };
  const local = await createServer(runtime);
  t.after(() => local.close());
  assert.equal(
    (await local.inject({ url: '/api/catalog', headers })).statusCode,
    403,
  );
  const server = await createServer(runtime, { publicReadOnly: true });
  t.after(() => server.close());
  for (const method of ['GET', 'HEAD'] as const) {
    assert.equal(
      (
        await server.inject({
          method,
          url: '/api/observation/experiments',
          headers,
        })
      ).statusCode,
      200,
    );
  }
  await runtime.manager.facts.write('experiments', 'demo', { id: 'demo' });
  await runtime.manager.facts.write('experiments', 'other', { id: 'other' });
  t.mock.method(runtime.manager, 'snapshots', () => {
    throw new Error('Public preview must not inspect local files');
  });
  for (const [kind, collection] of [
    ['revisions', 'revisions'],
    ['memories', 'memory-revisions'],
  ] as const) {
    await runtime.manager.facts.write(collection, 'version', {
      experimentId: 'demo',
    });
    const previewPath = (id: string) =>
      `/api/observation/experiments/${id}/${kind}/version/application?targetDir=export`;
    const preview = await server.inject({ url: previewPath('demo'), headers });
    assert.equal(preview.statusCode, 200);
    assert.equal(preview.json().applicationAllowed, false);
    assert.deepEqual(preview.json().changes, []);
    assert.equal(
      (await server.inject({ url: previewPath('other'), headers })).statusCode,
      404,
    );
  }
  for (const url of [
    '/api/experiments',
    '/api/experiments/demo/cancel',
    '/api/experiments/demo/revisions/version/apply',
    '/api/experiments/demo/memories/version/apply',
  ]) {
    const response = await server.inject({ method: 'POST', url, headers });
    assert.equal(response.statusCode, 405);
    assert.equal(response.headers.allow, 'GET, HEAD');
  }
  for (const method of ['PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const) {
    assert.equal(
      (await server.inject({ method, url: '/api/experiments' })).statusCode,
      405,
    );
  }
});
