import test from 'node:test';
import assert from 'node:assert/strict';
import { ResidentWorker } from '../../src/runtime/services/plugin-execution/worker-lifecycle.js';
import { buildPlugin } from '../../src/runtime/services/plugin-execution/build.js';
import { pluginExecutor } from '../../src/runtime/services/plugin-execution/executor.js';
import {
  Peer,
  apiVersion,
} from '../../src/runtime/services/plugin-execution/ipc.js';
import type { JsonValue } from '../../src/contracts/index.js';
const signal = new AbortController().signal;
const scope = {
  binding: 'plugin',
  experimentId: 'one',
  config: {},
  timeoutMs: 5000,
};
test('drains healthy siblings before starting a replacement', async (t) => {
  const artifact = await buildPlugin(
    {
      files: {
        'index.ts': `import type {OperationDefinition} from 'arsi/contracts';
 export default {id:'plugin',contract:{id:'helper',input_schema:true,output_schema:true},configSchema:true,capabilities:{services:['readEvidence'],bindings:{}},concurrency:{maxInFlight:4},
 async create(){return {async execute(input,ctx){
 // Keep A unresponsive even if cancellation interrupts its service request.
 try { await ctx.readEvidence([String(input)]); }
 finally { if(input==='A')await new Promise(()=>{}); }
 return process.pid;
 },async dispose(){}}}} satisfies OperationDefinition;`,
      },
    },
    signal,
  );
  const started: number[] = [];
  const worker = await ResidentWorker.start(
    artifact,
    scope,
    { services: ['readEvidence'], invoke: [], maxInFlight: 2 },
    signal,
    async (w) => {
      started.push(w.pid);
    },
  );
  t.after(() => worker.dispose());
  const events: string[] = [];
  let ready!: () => void;
  const bothRunning = new Promise<void>((r) => (ready = r));
  let unhold!: () => void;
  const wait = new Promise<void>((r) => (unhold = r));
  const run = (id: string, signal: AbortSignal) =>
    worker.execute({
      id,
      signal,
      input: id,
      service: async (_method, _args, _callback, callSignal) => {
        events.push(id);
        if (events.length === 2) ready();
        if (id === 'A') {
          assert.ok(callSignal);
          await new Promise<void>((r) =>
            callSignal.addEventListener('abort', () => r(), { once: true }),
          );
        }
        if (id === 'B') await wait;
        return null;
      },
    });
  const controller = new AbortController();
  const a = run('A', controller.signal);
  const b = run('B', signal);
  const c = run('C', signal);
  await Promise.race([bothRunning, a, b]);
  assert.deepEqual(events, ['A', 'B']);
  controller.abort();
  await assert.rejects(a, /abort/i);
  assert.deepEqual(events, ['A', 'B']);
  unhold();
  assert.equal(await b, started[0]);
  assert.notEqual(await c, started[0]);
  assert.deepEqual(events, ['A', 'B', 'C']);
  assert.equal(started.length, 2);
});
test('C07 rejects malformed frames and old callback identities', async () => {
  const received: JsonValue[] = [];
  const peer = new Peer(
    (msg) => received.push(msg),
    async () => null,
  );
  await assert.rejects(
    peer.receive({ kind: 'ok', id: 'forged', v: 'old', data: true }),
    /mismatch/,
  );
  await assert.rejects(
    peer.receive({ kind: 'spoof', id: '1', v: apiVersion, data: 'fake' }),
    /invalid/i,
  );
  assert.deepEqual(received, []);
});
test('I03 configuration loss blocks worker preparation', async () => {
  const { verifyBackend, cooperative } = await import(
    '../../src/runtime/services/plugin-execution/executor.js'
  );
  const prior = await pluginExecutor.probe(cooperative, signal);
  await assert.rejects(
    verifyBackend(cooperative, signal, prior, {
      ...pluginExecutor,
      async probe() {
        return { ...prior, configuration: 'changed' };
      },
    }),
    /changed/,
  );
});
import { protocol, judge } from '../helpers/official-evaluation.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { parse, stringify } from 'yaml';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { object, string } from '../../src/shared/json.js';
test('P11 concurrent submissions leave the strongest confirmed candidate in place', async (t) => {
  const calls: string[][] = [];
  let strong = '';
  const f = await managerFixture(
    async (ctx) => {
      const parent = string(
        (await ctx.applicationMetadata()).initialCandidateRef,
      );
      const submit = async (text: string) =>
        ctx.recordCandidate(await ctx.artifacts.putJson({ text }), parent);
      [strong] = await Promise.all([submit('high'), submit('lower')]);
      return { status: 'finished' };
    },
    {
      plugins: [
        judge(calls, (ref) => (ref === strong ? [1, 0.5] : [0.75, 0.5])),
      ],
    },
  );
  t.after(f.dispose);
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  await writeFile(
    path,
    stringify({
      ...parse(await readFile(path, 'utf8')),
      evaluationProtocol: protocol(),
    }),
  );
  const result = await f.run();
  assert.equal(object(result.official).incumbentRef, strong);
  assert.equal(calls.length, 4);
});
test('C06 distinct datasets get different workers even with identical task IDs', async (t) => {
  const artifact = await buildPlugin(
    {
      files: {
        'index.ts': `import type {OperationDefinition} from 'arsi/contracts';
 let earlier='empty';export default {id:'cache',contract:{id:'cache',input_schema:true,output_schema:true},capabilities:{services:[],bindings:{}},configSchema:true,async create(){return {async execute(input){const v=earlier;earlier=String(input);return v},async dispose(){}}}} satisfies OperationDefinition;`,
      },
    },
    signal,
  );
  for (const dataset of ['dataset-one', 'dataset-two']) {
    const worker = await ResidentWorker.start(
      artifact,
      { ...scope, experimentId: dataset },
      { services: [], invoke: [] },
      signal,
      async () => {},
    );
    t.after(() => worker.dispose());
    assert.equal(
      await worker.execute({ id: 'same-task', input: dataset, signal }),
      'empty',
    );
  }
});
