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

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createServer,
  type ServerRuntime,
} from '../../src/entries/web/server.js';
import { FileArtifacts, FileFacts } from '../../src/runtime/storage/index.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { StrategyHead } from '../../src/runtime/policy/strategy-head.js';
import {
  completedEvolution,
  parseEvolution,
} from '../../web/api/evolution-client.js';
import { parsePolicyStructure } from '../../web/api/observation-client.js';

const privateValue = 'snapshot-private-token';
const experimentId = 'policy-snapshot';
const endpoint = `/api/observation/experiments/${experimentId}/policy-structure`;

async function fixture(
  t: TestContext,
  registry: ServerRuntime['registry'] = {
    catalog: () => {
      throw new Error('A structure read must not load the current catalog');
    },
  },
): Promise<{
  directory: string;
  facts: FileFacts;
  artifacts: FileArtifacts;
  server: Awaited<ReturnType<typeof createServer>>;
}> {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-policy-structure-'));
  const facts = new FileFacts(join(directory, 'facts'));
  const artifacts = new FileArtifacts(join(directory, 'artifacts'));
  await facts.write('experiments', experimentId, {
    id: experimentId,
    recipeId: 'saved-recipe',
    status: 'interrupted',
  });
  const server = await createServer({
    manager: {
      facts,
      artifactsFor: () => artifacts,
      list: () => facts.list('experiments'),
      get: (id) => facts.read('experiments', id),
      snapshots: (kind) => {
        throw new Error('Unexpected snapshot access for ' + kind);
      },
      cancel: async () => {
        throw new Error('A structure read must not cancel an experiment');
      },
    },
    registry,
  });
  t.after(async () => {
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, facts, artifacts, server };
}

test('Strategy trace joins recorded Sessions and versions without loading source or exposing private state', async (t) => {
  const { server, facts } = await fixture(t);
  await facts.write('checkpoints', experimentId, {
    schemaVersion: 'rsi.strategy-head/v1',
    active: { revision: 'r2', state: { token: privateValue }, completed: 1 },
    pending: { id: 'change', revision: 'r3', sourceRef: privateValue },
    decision: { status: 'rejected', reason: 'Invalid return value' },
  });
  await facts.write('strategy-progress', experimentId, {
    experimentId,
    revision: 'r2',
    name: 'Trials',
    current: 2,
    total: 5,
  });
  await facts.write('strategy-attempts', 'attempt-b', {
    experimentId,
    id: 's1',
    attempt: 'attempt-b',
    name: 'search',
    status: 'completed',
    revision: 'r2',
  });
  await facts.write('evolution-runs', 'change', {
    experimentId,
    evolutionId: 'change',
    kind: 'reflection',
    parentRef: 'r2',
    revision: 'r3',
    status: 'submitted',
    changes: ['policy.ts'],
  });
  await facts.write('calls', 'outside', {
    experimentId: 'other-experiment',
    callId: 'other',
    bindingId: privateValue,
  });
  await facts.write('calls', 'measure', {
    experimentId,
    callId: 'measure',
    bindingId: 'evaluate',
    sessionId: 's1',
    sessionAttemptId: 'attempt-b',
    stepPath: ['search', 'measure'],
    policyRevisionRef: 'r2',
    status: 'failed',
    input: { apiKey: privateValue },
    error: 'Rejected key ' + privateValue,
  });
  const response = await server.inject(endpoint);
  assert.equal(response.statusCode, 200, response.body);
  assert.ok(!response.body.includes(privateValue));
  const model = parsePolicyStructure(response.json());
  assert.equal(model.active, 'r2');
  assert.equal(model.pending, 'r3');
  assert.equal(model.completed, 1);
  assert.equal(model.progress?.current, 2);
  assert.equal(model.decision?.reason, 'Invalid return value');
  assert.deepEqual(model.reviews[0]?.changes, ['policy.ts']);
  assert.equal(model.reviews[0]?.status, 'pending');
  const review = async () =>
    parseEvolution(
      (
        await server.inject(
          '/api/observation/experiments/' + experimentId + '/revisions',
        )
      ).json(),
    )[0]!;
  const pending = await review();
  assert.equal(pending.strategyVersion, 'r3');
  assert.equal(pending.inProgress, true);
  assert.equal(pending.strategyChanges[0]?.path, 'policy.ts');
  await facts.write('checkpoints', experimentId, {
    schemaVersion: 'rsi.strategy-head/v1',
    active: { revision: 'r2' },
    decision: {
      id: 'change',
      status: 'rejected',
      reason: 'Cannot migrate state',
    },
  });
  const rejected = await review();
  assert.equal(rejected.inProgress, false);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.reason, 'Cannot migrate state');
  assert.equal(model.calls.length, 1);
  assert.match(model.calls[0]!.error!, /Rejected key.*redacted/i);
  assert.deepEqual(model.calls[0]?.steps, ['search', 'measure']);
  assert.equal(model.calls[0]?.attempt, model.attempts[0]?.id);
  const filtered = parsePolicyStructure(
    (await server.inject(endpoint + '?revision=r3')).json(),
  );
  assert.equal(filtered.calls.length, 0);
  assert.equal(filtered.progress, null);
  assert.equal(filtered.reviews.length, 1);
  assert.throws(
    () =>
      parsePolicyStructure({
        ...model,
        calls: [{ ...model.calls[0], steps: [42] }],
      }),
    /Invalid text/,
  );
});

test('a submission keeps its own decision through repeated contents, replacement and rollback', async (t) => {
  const { server, facts } = await fixture(t);
  const base = {
    revision: 'r0',
    state: {},
    bindings: {},
    delivered: [],
    completed: 0,
  };
  const head = await StrategyHead.open(facts, experimentId);
  await head.save(base);
  async function submit(id: string, revision: string) {
    const parent = head.active!.revision;
    await facts.write('evolution-runs', id, {
      experimentId,
      evolutionId: id,
      kind: 'reflection',
      parentRef: parent,
      // The agent final receipt may not have committed after submitStrategy.
      status: 'prepared',
    });
    await head.submit({
      id,
      revision,
      parent,
      sourceRef: privateValue,
      changes: ['policy.ts'],
    });
  }
  await submit('invalid', 'r1');
  await head.reject('invalid', 'Migration failed');
  for (let i = 1; i <= 3; i++) {
    await submit('p' + i, 'r' + i);
    await head.activate('p' + i, { ...base, revision: 'r' + i });
  }
  await submit('replaced', 'r4');
  await head.replace('r3', { ...base, revision: 'r4' });
  await head.rollback();
  const reopened = await StrategyHead.open(facts, experimentId);
  await assert.rejects(
    reopened.submit({
      id: 'replaced',
      parent: 'r3',
      revision: 'r4',
      sourceRef: privateValue,
    }),
    /settled/,
  );
  const expected = {
    invalid: 'rejected',
    p1: 'activated',
    p2: 'activated',
    p3: 'activated',
    replaced: 'superseded',
  };
  const response = await server.inject(endpoint);
  assert.equal(response.statusCode, 200, response.body);
  assert.ok(!response.body.includes(privateValue));
  const model = parsePolicyStructure(response.json());
  assert.equal(model.active, 'r3');
  assert.deepEqual(
    Object.fromEntries(model.reviews.map((r) => [r.id, r.status])),
    expected,
  );
  assert.equal(
    model.reviews.find((r) => r.id === 'invalid')?.reason,
    'Migration failed',
  );
  const filtered = parsePolicyStructure(
    (await server.inject(endpoint + '?revision=r1')).json(),
  );
  assert.deepEqual(filtered.reviews.map((r) => r.id).sort(), [
    'invalid',
    'p1',
    'p2',
  ]);
  const response2 = await server.inject(
    '/api/observation/experiments/' + experimentId + '/revisions',
  );
  assert.ok(!response2.body.includes(privateValue));
  const records = parseEvolution(response2.json());
  assert.deepEqual(
    Object.fromEntries(records.map((r) => [r.id, r.status])),
    expected,
  );
  assert.equal(records.filter(completedEvolution).length, 5);
  assert.equal(records.find((r) => r.id === 'p1')?.strategyVersion, 'r1');
});

test('historical calls are readable without inferring Sessions from the retired Policy syntax', async (t) => {
  const { server, facts } = await fixture(t);
  await facts.write('checkpoints', experimentId, { journal: { privateValue } });
  await facts.write('calls', 'old', {
    experimentId,
    callId: 'old',
    bindingId: 'proposal',
    path: 'steps/search/iteration-1/propose',
    status: 'failed',
  });
  const response = await server.inject(endpoint);
  assert.equal(response.statusCode, 200, response.body);
  const model = parsePolicyStructure(response.json());
  assert.match(model.notice ?? '', /Historical/);
  assert.equal(model.completed, null);
  assert.equal(model.calls[0]?.session, null);
  assert.deepEqual(model.calls[0]?.steps, []);
});

test('Manager Session and Step receipts are visible through both observation projections', async (t) => {
  const fixture = await managerFixture(async () => ({}), {
    policy: {
      body: `
   await ctx.session.run('search',async()=>{
     await ctx.step('probe',()=>ctx.step('measure',()=>ctx.invoke('driver',{})));
     ctx.reportProgress({name:'Trials',current:1,total:2});
   });
   return {};
 `,
    },
  });
  t.after(fixture.dispose);
  await fixture.run();
  const query = fixture.manager.observations;
  const model = await query.policyStructure('test');
  const call = model.calls.find((row) => row.binding === 'driver')!;
  assert.ok(model.active);
  assert.equal(call.revision, model.active);
  assert.equal(model.completed, 1);
  assert.equal(model.progress?.current, 1);
  assert.deepEqual(call.steps, ['probe', 'measure']);
  assert.equal(call.session, model.attempts[0]?.session);
  assert.equal(call.attempt, model.attempts[0]?.id);
  const projected = (await query.calls('test')).items.find(
    (row) => row.callId === call.id,
  )!;
  assert.equal(projected.sessionId, call.session);
  assert.equal(projected.sessionAttemptId, call.attempt);
  assert.deepEqual(projected.stepPath, call.steps);
});
