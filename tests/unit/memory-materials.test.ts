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
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { managerFixture } from '../helpers/manager-fixture.js';
import {
  defineContract,
  RuntimeContext,
  type JsonObject,
} from '../../src/contracts/index.js';
import type { MemorySelection } from '../../src/runtime/evolution/memory-history.js';
import { MemoryMaterials } from '../../src/runtime/evolution/memory-materials.js';
import type { MemoryConfig } from '../../src/runtime/evolution/schema.js';
import { projectEvidenceFiles } from '../../src/runtime/services/facts/evidence-files.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { digest, string } from '../../src/shared/json.js';

const config: MemoryConfig = {
  plugin: 'memory.experience',
  config: {},
  observe: {},
  trigger: { on: 'loop', every: 1 },
  budget: {},
  consumers: [],
  library: 'test',
  maxMaterialBytes: 1024,
  evidenceView: 'training',
  digest: 'config',
};

const origin = 'experiment';
const callId = 'train';
const measurement = {
  experimentId: origin,
  schemaVersion: 'rsi.measurement/v1',
  ref: 'measurement-train',
  callId,
};
const selected: MemorySelection = new Map([
  [
    callId,
    {
      callId,
      summary: {},
      fingerprint: 'test',
      attempts: [],
      callMeasurements: new Map([[measurement.ref, callId]]),
    },
  ],
]);

test('an opted-in selector persists its evidence contract and exposes verified training materials', async (t) => {
  const pair = { candidateRef: 'new', measurementRef: 'measured' };
  const contract = defineContract({
    id: 'example.compare',
    input_schema: { type: 'object' },
    output_schema: { type: 'object' },
    selectionEvidence: 'artifact-decision',
  });
  assert.throws(
    () => defineContract({ ...contract, selectionEvidence: 'unknown' }),
    /selectionEvidence/,
  );
  const fixture = await managerFixture(async () => ({}), {
    plugins: [
      {
        id: 'example.choose',
        contract,
        configSchema: { type: 'object' },
        async create() {
          return {
            async execute(_input, ctx) {
              const decisionRef = await ctx.artifacts.putJson({
                kind: 'artifact-decision',
                candidates: [{ ...pair, originalIndex: 0 }],
                selectedIndex: 0,
                reason: 'Accepted the faster candidate',
              });
              return { ...pair, decisionRef };
            },
            async dispose() {},
          };
        },
      },
    ],
    bindings: { choose: { plugin: 'example.choose', config: {} } },
    policy: {
      steps: [
        {
          id: 'drive',
          type: 'invoke',
          use: 'choose',
          with: { candidates: [pair] },
        },
      ],
    },
  });
  t.after(() => fixture.dispose());
  await fixture.run();
  const receipts = await fixture.manager.facts.list('calls');
  const receipt = receipts.find((row) => row.bindingId === 'choose');
  assert.ok(receipt);
  assert.equal(receipt.selectionEvidence, 'artifact-decision');
  assert.ok(receipts.some((row) => !('selectionEvidence' in row)));
  const ctx = new RuntimeContext().extend({
    experimentId: 'test',
    signal: t.signal,
    artifacts: fixture.manager.artifactsFor('test'),
  });
  const id = string(receipt.callId);
  const list = (evidenceView: MemoryConfig['evidenceView'], record = receipt) =>
    new MemoryMaterials(
      ctx,
      { ...config, evidenceView },
      new Map([
        [
          id,
          {
            callId: id,
            summary: {},
            fingerprint: 'test',
            attempts: [
              { key: id, retryOf: null, receipt: record, objects: [] },
            ],
            callMeasurements: new Map(),
          },
        ],
      ]),
    ).list('test', id);
  const { materials } = await list('training');
  const selection = materials.find(
    (item) => item.material.name === 'selection',
  );
  assert.equal(
    JSON.parse(selection!.material.text).selectedCandidateRef,
    'new',
  );
  assert.match(
    materials.find((item) => item.material.name === 'decision')!.material.text,
    /Accepted the faster candidate/,
  );
  assert.doesNotMatch(
    JSON.stringify(await list('execution')),
    /Accepted the faster candidate/,
  );
  await assert.rejects(
    list('training', {
      ...receipt,
      input: { candidates: [{ ...pair, measurementRef: 'swapped' }] },
    }),
    /does not match the observed candidates/,
  );
});

test('overlapping analyzers share one authorized read and own independent material lists', async (t) => {
  let reads = 0;
  const context = new RuntimeContext().extend({
    experimentId: origin,
    signal: t.signal,
    async readMeasurement() {
      reads++;
      return measurement;
    },
  });
  const batch = new MemoryMaterials(context, config, selected);
  const first = batch.list(origin, callId);
  const second = batch.list(origin, callId);
  await assert.rejects(batch.list('foreign', callId), /outside/);
  await assert.rejects(batch.list(origin, 'unassigned'), /outside/);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(reads, 1);
  assert.deepEqual(a, b);
  a.materials[0].material.text = 'changed';
  a.materials[0].ref = 'replaced';
  a.related.push('other');
  assert.notEqual(b.materials[0].material.text, 'changed');
  assert.notEqual(b.materials[0].ref, 'replaced');
  assert.deepEqual(b.related, []);
  assert.deepEqual(await batch.list(origin, callId), b);
  assert.equal(reads, 2);
});

test('failed reads are shared only while pending and never mask retries or cancellation', async () => {
  const controller = new AbortController();
  let reads = 0;
  const context = new RuntimeContext().extend({
    experimentId: origin,
    signal: controller.signal,
    async readMeasurement() {
      reads++;
      if (reads === 1) return { ...measurement, callId: 'foreign' };
      return measurement;
    },
  });
  const batch = new MemoryMaterials(context, config, selected);
  const list = () => batch.list(origin, callId);
  await Promise.all([
    assert.rejects(list(), /ownership/),
    assert.rejects(list(), /ownership/),
  ]);
  assert.equal(reads, 1);
  assert.ok((await list()).materials.length);
  const pending = [list(), list()];
  controller.abort(new Error('review cancelled'));
  await Promise.all(
    pending.map((request) => assert.rejects(request, /review cancelled/)),
  );
  await assert.rejects(list(), /review cancelled/);
  assert.equal(reads, 3);
});

test('cancelling during index lookup stops reads even for over-budget files', async () => {
  const controller = new AbortController();
  const artifacts = new FileArtifacts(tmpdir());
  const opened: string[] = [];
  artifacts.readJson = async (ref) => {
    opened.push(ref);
    if (ref !== 'index') return 'oversized';
    controller.abort(new Error('review cancelled'));
    return {
      entries: [
        { access: 'execution', kind: 'final-text', artifactRef: 'body' },
      ],
    };
  };
  const context = new RuntimeContext().extend({
    experimentId: origin,
    signal: controller.signal,
    artifacts,
    async readMeasurement() {
      return { ...measurement, evidenceIndexRef: 'index' };
    },
  });
  const batch = new MemoryMaterials(
    context,
    { ...config, budget: { evidenceBytes: 1 } },
    selected,
  );
  await assert.rejects(batch.list(origin, callId), /review cancelled/);
  assert.deepEqual(opened, ['index']);
});

test('summary reviews do not open receipt bodies or execution evidence', async (t) => {
  const context = new RuntimeContext().extend({
    experimentId: origin,
    signal: t.signal,
    async readMeasurement() {
      return { ...measurement, evidenceIndexRef: 'not-readable' };
    },
  });
  const selection: MemorySelection = new Map([
    [
      callId,
      {
        ...selected.get(callId)!,
        attempts: [
          {
            key: 'attempt',
            retryOf: null,
            receipt: { callId, inputRef: 'not-readable' },
            objects: [{ collection: 'measurements', ref: measurement.ref }],
          },
        ],
        callMeasurements: new Map(),
      },
    ],
  ]);
  const { materials } = await new MemoryMaterials(
    context,
    { ...config, evidenceView: 'training-summary' },
    selection,
  ).list(origin, callId);
  assert.deepEqual(
    materials.map((item) => item.material.name),
    ['measurement ' + measurement.ref],
  );
});

test('incremental execution files keep order, material identities, redaction and scope', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-materials-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new FileArtifacts(root);
  const text = 'line\n'.repeat(1024) + 'last line';
  const evidenceIndexRef = await artifacts.putJson({
    entries: [
      {
        access: 'execution',
        kind: 'trajectory',
        artifactRef: await artifacts.putJson({
          kind: 'file-tree',
          files: [
            {
              path: 'session.txt',
              mode: 384,
              base64: Buffer.from(text).toString('base64'),
            },
            { path: 'binary.bin', mode: 384, base64: 'AA==' },
          ],
        }),
      },
      { access: 'private', kind: 'delivery', artifactRef: 'invalid' },
      {
        access: 'delivery',
        kind: 'final-text',
        artifactRef: await artifacts.putJson({
          text: '{"status":"passed","private":"hidden"}',
        }),
      },
    ],
  });
  const record = { ...measurement, evidenceIndexRef };
  const options = {
    measurements: [record],
    artifacts,
    view: 'execution' as const,
  };
  const full = await projectEvidenceFiles(options);
  const files: JsonObject = {};
  const sources: JsonObject[] = [];
  const streamed = await projectEvidenceFiles({
    ...options,
    onFile(path, content, source) {
      files[path] = content;
      sources.push(source);
    },
  });
  assert.deepEqual(streamed.files, {});
  assert.deepEqual({ ...streamed, files }, full);
  assert.deepEqual(
    sources.map((s) => s.pointer),
    ['/files/0', ''],
  );
  assert.doesNotMatch(JSON.stringify(files), /hidden/);
  const context = new RuntimeContext().extend({
    experimentId: origin,
    signal: t.signal,
    artifacts,
    async readMeasurement() {
      return record;
    },
  });
  const list = (view: MemoryConfig['evidenceView']) =>
    new MemoryMaterials(
      context,
      { ...config, evidenceView: view },
      selected,
    ).list(origin, callId);
  const [training, execution] = await Promise.all([
    list('training'),
    list('execution'),
  ]);
  const file = training.materials.find((item) => item.material.text === text);
  assert.ok(file);
  assert.equal(
    file.ref,
    'temporary-' +
      digest({ origin, callId, attemptId: null, material: file.material }),
  );
  assert.match(
    training.materials[training.materials.indexOf(file) - 1].material.name,
    /execution evidence index/,
  );
  assert.ok(
    training.materials.some((item) => item.material.text.includes('passed')),
  );
  assert.ok(execution.materials.some((item) => item.ref === file.ref));
  assert.doesNotMatch(JSON.stringify(execution), /hidden|passed/);
});

test('concurrent Memory reads isolate byte budgets and preserve omission references', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-stream-budget-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new FileArtifacts(root);
  const oversized = await artifacts.putJson('oversized');
  const small = await artifacts.putJson('好');
  const evidenceIndexRef = await artifacts.putJson({
    entries: [oversized, small].map((artifactRef) => ({
      kind: 'final-text',
      access: 'execution',
      artifactRef,
    })),
  });
  const record = { ...measurement, evidenceIndexRef };
  const projectionBudget = { remaining: 4 };
  const streamed: string[] = [];
  const projected = await projectEvidenceFiles({
    artifacts,
    measurements: [record],
    view: 'execution',
    projectionBudget,
    onFile(_path, text) {
      streamed.push(text);
    },
  });
  assert.deepEqual(streamed, ['好']);
  assert.deepEqual(projected.files, {});
  assert.equal(projectionBudget.remaining, 1);
  let reads = 0;
  const context = new RuntimeContext().extend({
    experimentId: origin,
    signal: t.signal,
    artifacts,
    async readMeasurement() {
      reads++;
      return record;
    },
  });
  const bounded = { ...config, budget: { evidenceBytes: 4 } };
  const batch = new MemoryMaterials(context, bounded, selected);
  const scoped = new MemoryMaterials(
    context.extend({
      scope: { id: 'narrow', signal: t.signal, limits: { evidenceBytes: 2 } },
    }),
    bounded,
    selected,
  );
  const [a, b, limited] = await Promise.all([
    batch.list(origin, callId),
    batch.list(origin, callId),
    scoped.list(origin, callId),
  ]);
  assert.equal(reads, 2);
  assert.deepEqual(a, b);
  const position = a.materials.findIndex(({ material }) =>
    material.name.includes('files omitted by evidence budget'),
  );
  assert.ok(position >= 0);
  assert.ok(a.materials[position].material.text.includes(oversized));
  assert.equal(a.materials[position + 1].material.text, '好');
  assert.ok(!a.materials.some(({ material }) => material.text === 'oversized'));
  assert.ok(
    limited.materials.some(({ material }) => material.text.includes(small)),
  );
  assert.ok(!limited.materials.some(({ material }) => material.text === '好'));
});
