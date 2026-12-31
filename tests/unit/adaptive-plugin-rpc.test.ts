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
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import { buildPlugin } from '../../src/runtime/services/plugin-execution/build.js';
import { pluginExecutor } from '../../src/runtime/services/plugin-execution/executor.js';
import { workerServices } from '../../src/runtime/manager/capabilities.js';
import { oncePerEffect } from '../../src/runtime/services/plugin-execution/rpc.js';
import { FileFacts } from '../../src/runtime/storage/index.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const signal = new AbortController().signal;
test('reclaims leases on cancellation and disposal, including nested local callback failures', async (t) => {
  const artifact = await buildPlugin(
    {
      files: {
        'index.ts': `import type {OperationDefinition} from 'arsi/contracts';
export default {id:'use',contract:{id:'use',input_schema:true,output_schema:true},configSchema:true,capabilities:{services:['withInstance'],bindings:{}},
async create(){return {async execute(input,c){return c.withInstance('candidate','probe',async execution=>{
if(input==='cancel')await new Promise(()=>{});
if(input==='fail')throw new Error('failure in callback');
if(input==='dispose')await new Promise(()=>{});
return execution.status;
})},async dispose(){}}}} satisfies OperationDefinition;`,
      },
    },
    signal,
  );
  const worker = await pluginExecutor.prepare(
    artifact,
    { binding: 'use', config: {}, experimentId: 'test', timeoutMs: 5000 },
    signal,
  );
  t.after(() => worker.dispose());
  let open = 0,
    released = 0;
  let acquired = () => {};
  const ctx = new RuntimeContext().extend({
    signal,
    async withInstance<T>(
      _ref: string,
      _cap: string,
      use: (data: JsonObject) => Promise<T>,
    ) {
      open++;
      acquired();
      try {
        return await use({ status: 'completed' });
      } finally {
        open--;
        released++;
      }
    },
  });
  const execute = (id: string, signal: AbortSignal) =>
    worker.execute({
      id,
      input: id,
      signal,
      service: workerServices(
        ctx,
        { candidateRef: 'candidate' },
        { services: ['withInstance'], invoke: [] },
        { services: ['withInstance'] },
      ),
    });
  assert.equal(await execute('normal', signal), 'completed');
  const other = await pluginExecutor.prepare(
    artifact,
    { binding: 'dispose', config: {}, experimentId: 'test', timeoutMs: 5000 },
    signal,
  );
  t.after(() => other.dispose());
  const ready = new Promise<void>((resolve) => {
    acquired = resolve;
  });
  const running = other.execute({
    id: 'closing',
    input: 'dispose',
    signal,
    service: workerServices(
      ctx,
      { candidateRef: 'candidate' },
      { services: ['withInstance'], invoke: [] },
      { services: ['withInstance'] },
    ),
  });
  const rejected = assert.rejects(running, /dispos|abort/i);
  await ready;
  await other.dispose();
  await rejected;
  assert.equal(open, 0);
  acquired = () => {};

  await assert.rejects(execute('fail', signal), /failure in callback/);
  const controller = new AbortController();
  acquired = () => controller.abort();
  await assert.rejects(execute('cancel', controller.signal), /aborted/i);
  assert.equal(open, 0);
  assert.equal(released, 4);
});
test('a confirmed service write is not replayed and an unknown one is blocked', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'effect-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ctx = new RuntimeContext().extend({
    facts: new FileFacts(dir),
    experimentId: 'test',
    idempotencyKey: 'attempt',
    callId: 'call',
    signal,
  });
  let n = 0;
  const write = () => oncePerEffect(ctx, 'write', [], async () => String(++n));
  assert.equal(await write(), '1');
  assert.equal(await write(), '1');
  const retry = ctx.extend({ idempotencyKey: 'repair-attempt' });
  assert.equal(
    await oncePerEffect(retry, 'write', [], async () => String(++n)),
    '1',
  );
  assert.equal(n, 1);
  await assert.rejects(
    oncePerEffect(ctx, 'submit', [], async () => {
      throw new Error('lost');
    }),
    /lost/,
  );
  await assert.rejects(
    oncePerEffect(retry, 'submit', [], async () => String(++n)),
    /unconfirmed/i,
  );
  assert.equal(n, 1);
});
test('C03 C05 grant checks deny privileged data before it can enter a derived value or another sink', async () => {
  const ctx = new RuntimeContext().extend({ signal });
  const service = workerServices(
    ctx,
    {},
    { services: [], invoke: [] },
    {
      services: [
        'invokeAgent',
        'proposeCandidate',
        'recordMeasurement',
        'readEvidence',
      ],
    },
  );
  for (const name of [
    'invokeAgent',
    'proposeCandidate',
    'readEvidence',
    'recordMeasurement',
  ])
    await assert.rejects(service(name, []), /denied/i);
});
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';
import { agentContract } from '../../src/contracts/index.js';
import { callScope } from '../../src/runtime/manager/capabilities.js';
import { string, object, json } from '../../src/shared/json.js';
import { restrictDerivedObservations } from '../../src/runtime/evolution/provenance.js';
test('C03 isolated grants reach only approved model, application and measurement operations', async (t) => {
  let models = 0,
    commits = 0,
    checks = 0;
  const f = await managerFixture(
    async (ctx) => {
      const parent = string(
        (await ctx.applicationMetadata()).initialCandidateRef,
      );
      const model = workerServices(
        ctx,
        {},
        { services: ['invokeAgent'], invoke: ['agent'] },
        { services: ['invokeAgent'], bindings: { agentRef: 'contract.agent' } },
        undefined,
        { agentRef: 'agent' },
      );
      await assert.rejects(
        model('invokeAgent', ['other', { message: 'hello' }]),
        /Denied/,
      );
      assert.deepEqual(
        await model('invokeAgent', ['agent', { message: 'hello' }]),
        { text: 'response' },
      );
      const proposer = callScope(ctx, 'driver', {
        services: ['proposeCandidate'],
        invoke: [],
      });
      await assert.rejects(
        proposer.readCandidate(parent),
        /Denied readCandidate/,
      );
      await assert.rejects(
        proposer.applicationMetadata(),
        /Denied applicationMetadata/,
      );
      const propose = workerServices(
        proposer,
        { parent },
        { services: ['proposeCandidate'], invoke: [] },
        { services: ['proposeCandidate'] },
      );
      const request = {
        action: 'proposeCandidate',
        parentCandidateRef: parent,
        tree: {
          kind: 'file-tree',
          files: [{ path: 'SKILL.md', mode: 420, base64: 'YQ==' }],
        },
      };
      const result = object(await propose('proposeCandidate', [request]));
      await assert.rejects(
        propose('applicationMetadata', []),
        /Denied plugin capability applicationMetadata/,
      );
      assert.deepEqual(await propose('proposeCandidate', [request]), result);
      const measure = workerServices(
        ctx,
        { candidateRef: parent },
        { services: ['recordMeasurement'], invoke: [] },
        { services: ['recordMeasurement'] },
      );
      const measurement = {
        ...(await measurementFixture(
          ctx.extend({
            artifacts: {
              async putJson(value) {
                json(value);
                return string(await measure('putArtifact', [value]));
              },
              readJson: ctx.artifacts.readJson.bind(ctx.artifacts),
              capture: ctx.artifacts.capture.bind(ctx.artifacts),
              materialize: ctx.artifacts.materialize.bind(ctx.artifacts),
            },
          }),
        )),
        candidateRef: parent,
      };
      const ref = await measure('recordMeasurement', [measurement]);
      assert.equal(ref, await measure('recordMeasurement', [measurement]));
      await assert.rejects(measure('invokeAgent', ['agent', {}]), /Denied/);
      return { ok: true };
    },
    {
      bindings: { agent: { plugin: 'mock.agent', config: {} } },
      plugins: [
        {
          id: 'mock.agent',
          contract: agentContract,
          configSchema: true,
          async create() {
            return {
              async execute() {
                models++;
                return { text: 'response' };
              },
              async dispose() {},
            };
          },
        },
      ],
      instanceActions: {
        async validate(input, ctx) {
          const baseline = await ctx.applicationMetadata();
          assert.equal(baseline.initialCandidateRef, input.parentCandidateRef);
          await ctx.readCandidate(input.parentCandidateRef);
          checks++;
          return { action: 'validate' };
        },
        async commit(input, ctx) {
          const baseline = await ctx.applicationMetadata();
          assert.equal(baseline.initialCandidateRef, input.parentCandidateRef);
          commits++;
          const edit = await ctx.workspaces.read(input.editRef);
          const tree = await ctx.artifacts.capture(edit.directory);
          return {
            action: 'commit',
            status: 'created',
            candidateRef: await ctx.recordCandidate(
              tree,
              input.parentCandidateRef,
            ),
            diffRef: tree,
          };
        },
      },
    },
  );
  t.after(f.dispose);
  await f.run();
  assert.equal(models, 1);
  assert.equal(checks, 1);
  assert.equal(commits, 1);
  assert.equal((await f.manager.facts.list('measurements')).length, 1);
});
test('C05 derived branch, state, memory and prompt observations stay excluded after reloading records', async () => {
  const calls = ['judge', 'branch', 'state', 'memory', 'prompt'].map(
    (path, index, all) => ({
      path,
      callId: path,
      parentCallId: 'root',
      bindingId: index === 0 ? '_official' : path,
      policySources: index ? [all[index - 1]!] : [],
    }),
  );
  for (const kind of ['reflection', 'memory'] as const) {
    const blocked = new Set<string>();
    await restrictDerivedObservations(
      {
        context: new RuntimeContext(),
        kind,
      },
      structuredClone(calls),
      blocked,
      () => true,
    );
    assert.equal(blocked.size, calls.length);
  }
});
test('C05 promotion calls stay restricted without a split configuration', async () => {
  const promotion = {
    path: 'steps/promotion',
    callId: 'promotion',
    parentCallId: 'root',
    bindingId: 'promotion',
    contractId: 'contract.gym',
    input: {
      action: 'promote',
      candidateRef: 'candidate-final',
      incumbentRef: 'candidate-initial',
    },
  };
  const excluded = new Set<string>();
  await restrictDerivedObservations(
    { context: new RuntimeContext(), kind: 'reflection' },
    [promotion],
    excluded,
    () => true,
  );
  assert.deepEqual([...excluded], ['promotion']);
});
test('C05 an auxiliary grader cannot relabel an unowned handle as execution evidence', async (t) => {
  const f = await managerFixture(async (ctx) => {
    const parent = string(
      (await ctx.applicationMetadata()).initialCandidateRef,
    );
    const service = workerServices(
      ctx,
      { candidateRef: parent },
      { services: ['recordMeasurement'], invoke: [] },
      { services: ['recordMeasurement'] },
    );
    const secret = await ctx.artifacts.putJson({ text: 'hidden-evidence' });
    await assert.rejects(
      service('putArtifact', [
        {
          entries: [
            { kind: 'final-text', access: 'execution', artifactRef: secret },
          ],
        },
      ]),
      /artifact handle/i,
    );
    const other = await measurementFixture(ctx);
    await assert.rejects(
      service('recordMeasurement', [{ ...other, candidateRef: parent }]),
      /artifact handle/i,
    );
    return { ok: true };
  });
  t.after(f.dispose);
  await f.run();
  assert.equal((await f.manager.facts.list('measurements')).length, 0);
});
