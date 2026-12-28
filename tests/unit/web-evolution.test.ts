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
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseOverview } from '../../web/api/observation-client.js';
import {
  createServer,
  type ServerRuntime,
} from '../../src/entries/web/server.js';
import { seedEvolution } from '../fixtures/evolution/seed.js';
import {
  completedEvolution,
  parseEvolution,
  parseApplication,
  applySnapshot,
} from '../../web/api/evolution-client.js';

test('evolution HTTP projects owned records, previews changes and applies through the existing boundary', async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'rsi-web-evolution-')),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const f = await seedEvolution(root);
  await f.facts.write('evolution-runs', 'reflection-test', {
    experimentId: 'evolution-run',
    evolutionId: 'reflection-test',
    kind: 'reflection',
    triggerOn: 'before-step',
    triggerCount: 3,
    triggerEvery: 3,
    status: 'activated',
    triggerPath: 'loop/3/renamed',
    callId: 'reflection-call',
  });
  const revision = await f.facts.read('revisions', 'revision-next');
  await f.facts.write('revisions', 'revision-next', {
    ...revision,
    evolutionId: 'reflection-test',
  });
  await f.facts.write('calls', 'reflection-call', {
    experimentId: 'evolution-run',
    callId: 'reflection-call',
    parentCallId: 'root',
    pluginId: 'reflection.agent',
    bindingId: '_reflection',
    path: 'evolution/reflection-test',
    status: 'succeeded',
  });
  for (const [experimentId, callId, revisionRef, minute] of [
    ['other-run', 'unrelated', 'revision-next', 1],
    ['evolution-run', 'prior', 'revision-initial', 2],
    ['evolution-run', 'later', 'revision-next', 4],
    ['evolution-run', 'first', 'revision-next', 3],
  ] as const)
    await f.facts.write('calls', callId, {
      experimentId,
      callId,
      revisionRef,
      bindingId: 'proposer',
      pluginId: 'proposer.agent',
      path: 'steps/' + callId,
      startedAt: `2026-11-05T01:0${minute}:00.000Z`,
      status: 'succeeded',
    });
  const runtime: ServerRuntime = {
    manager: {
      ...f,
      artifactsFor: () => f.artifacts,
      snapshots: (kind) =>
        kind === 'memory' ? f.memoryApplication : f.application,
      list: () => f.facts.list('experiments'),
      get: (id) => f.facts.read('experiments', id),
      cancel: async () => {},
    },
    registry: { catalog: () => ({ plugins: [], policies: [] }) },
  };
  const server = await createServer(runtime);
  const readOnly = await createServer(runtime, { publicReadOnly: true });
  t.after(() => readOnly.close());
  t.after(() => server.close());
  const base = '/api/observation/experiments/evolution-run';
  assert.equal(
    parseOverview((await server.inject(base)).json()).reflectionEnabled,
    undefined,
  );
  for (const reflectionEnabled of [false, true]) {
    await f.facts.write('experiments', 'evolution-run', {
      ...(await f.facts.read('experiments', 'evolution-run')),
      reflectionEnabled,
    });
    assert.equal(
      parseOverview((await server.inject(base)).json()).reflectionEnabled,
      reflectionEnabled,
    );
  }
  const revisions = await server.inject(`${base}/revisions`);
  assert.equal(revisions.statusCode, 200);
  const chain = parseEvolution(revisions.json());
  assert.ok(chain.every((item) => !item.readOnly));
  for (const kind of ['revisions', 'memories']) {
    const rows = parseEvolution(
      (await readOnly.inject(base + '/' + kind)).json(),
    );
    assert.ok(rows.length && rows.every((item) => item.readOnly));
  }
  assert.deepEqual(
    chain.map((r) => [r.id, r.depth]),
    [
      ['revision-next', 1],
      ['revision-initial', 0],
    ],
  );
  assert.deepEqual(chain[0]?.changedBindings, ['proposer', 'summarizer']);
  assert.deepEqual(chain[1]?.bindings, ['proposer', 'summarizer']);
  assert.equal(chain[0]?.binding, null);
  assert.equal(chain[0]?.evolutionId, 'reflection-test');
  assert.equal(chain[0]?.triggerOn, 'before-step');
  assert.equal(chain[0]?.triggerCount, 3);
  assert.equal(chain[0]?.triggerEvery, 3);
  assert.deepEqual(chain[0]?.firstCalls, [
    { bindingId: 'proposer', callId: 'first', path: 'steps/first' },
  ]);
  await f.facts.write('revisions', 'legacy-revision', {
    experimentId: 'other-run',
    ref: 'legacy-revision',
    parentRef: null,
    kind: 'initial',
    binding: 'worker',
  });
  const legacy = parseEvolution(
    (
      await server.inject('/api/observation/experiments/other-run/revisions')
    ).json(),
  );
  assert.equal(legacy[0]?.binding, 'worker');
  assert.equal(
    parseEvolution(revisions.json()).find((r) => r.id === 'revision-next')
      ?.path,
    'loop/3/renamed',
  );
  assert.equal(
    parseEvolution(revisions.json()).find((r) => r.id === 'revision-initial')
      ?.path,
    null,
  );
  const calls = (await server.inject(`${base}/calls`)).json();
  assert.equal(
    calls.items.find((c: { callId: string }) => c.callId === 'reflection-call')
      .triggerPath,
    'loop/3/renamed',
  );
  assert.equal(
    (await server.inject(`${base}/calls/reflection-call`)).json().triggerPath,
    'loop/3/renamed',
  );
  assert.doesNotMatch(
    revisions.body,
    /evolution-secret-value|base64|sourceResources/,
  );
  assert.match(revisions.body, /REDACTED/);
  const experiment = await f.facts.read('experiments', 'evolution-run');
  await f.facts.write('experiments', 'evolution-run', {
    ...experiment,
    status: 'running',
    finishedAt: null,
  });
  const attemptStatuses = [
    ['started', true],
    ['evidence-prepared', true],
    ['prepared', true],
    ['validated', true],
    ['no-change', false],
    ['rejected', false],
    ['skipped', false],
  ] as const;
  for (const [status] of attemptStatuses)
    await f.facts.write('evolution-runs', status, {
      experimentId: 'evolution-run',
      evolutionId: status,
      kind: 'memory',
      status,
    });
  for (const [status] of attemptStatuses)
    await f.facts.write('evolution-runs', 'reflection-' + status, {
      experimentId: 'evolution-run',
      evolutionId: 'reflection-' + status,
      kind: 'reflection',
      status,
      reason: 'reason for ' + status + ' evolution-secret-value',
      resourceRef: 'uncommitted-preview',
      startedAt: '2026-11-05T01:20:00.000Z',
    });
  const response = await server.inject(`${base}/revisions`);
  assert.doesNotMatch(
    response.body,
    /evolution-secret-value|uncommitted-preview/,
  );
  const history = parseEvolution(response.json());
  assert.equal(history.length, attemptStatuses.length + 2);
  for (const [status, inProgress] of attemptStatuses) {
    const attempt = history.find((r) => r.id === 'reflection-' + status);
    assert.equal(attempt?.kind, 'attempt');
    assert.equal(attempt?.status, status);
    assert.equal(attempt?.inProgress, inProgress);
    assert.equal(attempt?.resourceRef, null);
    assert.match(attempt?.reason ?? '', /REDACTED/);
  }
  const memories = parseEvolution(
    (await server.inject(`${base}/memories`)).json(),
  );
  for (const [status, inProgress] of attemptStatuses)
    assert.equal(
      memories.find((record) => record.id === status)?.inProgress,
      inProgress,
      status,
    );
  const memory = memories.find((record) => record.id === 'memory-next');
  assert.equal(memory?.parentRef, 'memory-initial');
  assert.equal(memory?.parentArtifactRef, f.memoryBefore);
  assert.equal(memory?.callId, 'memory-update');
  for (const status of ['failed', 'cancelled', 'succeeded']) {
    await f.facts.write('experiments', 'evolution-run', {
      ...experiment,
      status,
    });
    for (const kind of ['memories', 'revisions']) {
      const rows = parseEvolution(
        (await server.inject(`${base}/${kind}`)).json(),
      );
      const interrupted = rows.find((row) => row.status === 'prepared');
      assert.equal(interrupted?.inProgress, false);
      assert.match(interrupted?.reason ?? '', /ended before/);
      assert.ok(interrupted && !completedEvolution(interrupted));
    }
  }
  const application = `${base}/memories/memory-next/application`;
  assert.match(
    (await server.inject(application)).body,
    /Choose a dedicated export directory/,
  );
  const to = join(root, 'export');
  assert.equal(
    parseApplication(
      (
        await server.inject(
          application + '?' + new URLSearchParams({ targetDir: to }),
        )
      ).json(),
    ).applicationAllowed,
    true,
  );
  assert.equal(
    (
      await server.inject({
        method: 'POST',
        url: '/api/experiments/other-run/memories/memory-next/apply',
        payload: { targetDir: to },
      })
    ).statusCode,
    404,
  );
  const applied = await server.inject({
    method: 'POST',
    url: '/api/experiments/evolution-run/memories/memory-next/apply',
    payload: { targetDir: to },
  });
  assert.equal(applied.statusCode, 200, applied.body);
  assert.equal(applied.json().status, 'applied');
  assert.match(
    await readFile(join(to, 'experience.md'), 'utf8'),
    /Check formula results/,
  );
  for (const ref of [f.before, f.after, f.memoryBefore, f.memoryAfter])
    assert.equal(
      (await server.inject(`${base}/artifacts/${ref}`)).statusCode,
      200,
    );
  assert.equal(
    (
      await server.inject(
        `/api/observation/experiments/other-run/artifacts/${f.after}`,
      )
    ).statusCode,
    404,
  );
  const previewUrl = `${base}/revisions/revision-next/application`;
  const preview = parseApplication((await server.inject(previewUrl)).json());
  assert.equal(preview.applicationAllowed, true);
  assert.equal(preview.changes[0]?.action, 'replace');
  assert.equal(
    await readFile(join(f.promptsDirectory, 'checks.md'), 'utf8'),
    'Validate the output.\n',
  );
  const applyUrl =
    '/api/experiments/evolution-run/revisions/revision-next/apply';
  const targetDir = join(root, 'exported-revision');
  const exportPreview = parseApplication(
    (
      await server.inject(previewUrl + '?' + new URLSearchParams({ targetDir }))
    ).json(),
  );
  assert.deepEqual(exportPreview.destinations, [targetDir]);
  assert.equal(exportPreview.applicationAllowed, true);
  assert.equal(
    (
      await server.inject({
        method: 'POST',
        url: applyUrl,
        payload: { targetDir },
      })
    ).json().status,
    'applied',
  );
  assert.match(
    await readFile(join(targetDir, 'checks.md'), 'utf8'),
    /verify formula results/,
  );
  assert.equal(
    await readFile(join(f.promptsDirectory, 'checks.md'), 'utf8'),
    'Validate the output.\n',
  );
  assert.equal(
    (
      await server.inject({
        method: 'POST',
        url: applyUrl,
        payload: { targetDir: f.directory },
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await server.inject({
        method: 'POST',
        url: applyUrl,
        headers: { origin: 'https://foreign.example' },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await server.inject({
        method: 'POST',
        url: applyUrl.replace('evolution-run', 'other-run'),
      })
    ).statusCode,
    404,
  );
  await f.facts.write('experiments', 'active', {
    id: 'active',
    status: 'running',
  });
  const blocked = parseApplication((await server.inject(previewUrl)).json());
  assert.equal(blocked.applicationAllowed, false);
  assert.ok(blocked.restrictions.length);
  assert.equal(
    (await server.inject({ method: 'POST', url: applyUrl })).statusCode,
    400,
  );
  await f.facts.write('experiments', 'active', {
    id: 'active',
    status: 'succeeded',
  });
  assert.equal(
    (await server.inject({ method: 'POST', url: applyUrl })).json().status,
    'applied',
  );
  assert.match(
    await readFile(join(f.promptsDirectory, 'checks.md'), 'utf8'),
    /verify formula results/,
  );
  assert.equal(
    (await server.inject({ method: 'POST', url: applyUrl })).json().status,
    'unchanged',
  );
  const initialPreview = parseApplication(
    (
      await server.inject(`${base}/revisions/revision-initial/application`)
    ).json(),
  );
  assert.equal(initialPreview.applicationAllowed, true);
  assert.deepEqual(initialPreview.destinations, [f.promptsDirectory]);
  assert.equal(initialPreview.changes[0]?.action, 'replace');
  assert.equal(
    (
      await server.inject({
        method: 'POST',
        url: '/api/experiments/evolution-run/revisions/revision-initial/apply',
      })
    ).json().status,
    'applied',
  );
  assert.equal(
    await readFile(join(f.promptsDirectory, 'checks.md'), 'utf8'),
    'Validate the output.\n',
  );
});

test('application client never retries a failed write and rejects invalid responses', async (t) => {
  let calls = 0;
  t.mock.method(
    globalThis,
    'fetch',
    async (_url: unknown, init: RequestInit) => {
      calls++;
      assert.equal(init.method, 'POST');
      throw new Error('Connection lost');
    },
  );
  await assert.rejects(
    applySnapshot('run', 'revisions', 'revision'),
    /Connection lost/,
  );
  assert.equal(calls, 1);
  assert.throws(() =>
    parseApplication({
      applicationAllowed: 'yes',
      restrictions: [],
      changes: [],
    }),
  );
  assert.throws(() => parseEvolution([{ id: 42 }]));
});

test('only known completed outcomes contribute to the dashboard application rate', () => {
  const history = [
    { kind: 'revision', status: 'activated', inProgress: false },
    { kind: 'unavailable', status: 'unknown', inProgress: false },
    { kind: 'attempt', status: 'prepared', inProgress: true },
    { kind: 'initial', status: 'activated', inProgress: false },
    { kind: 'attempt', status: 'skipped', inProgress: false },
  ];
  assert.deepEqual(history.filter(completedEvolution), [history[0]]);
  for (const status of ['updated', 'no-change', 'rejected'])
    assert.ok(
      completedEvolution({ kind: 'attempt', status, inProgress: false }),
    );
});
