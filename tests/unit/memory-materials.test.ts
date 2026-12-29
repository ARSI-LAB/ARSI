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
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import type { MemorySelection } from '../../src/runtime/evolution/memory-history.js';
import { MemoryMaterials } from '../../src/runtime/evolution/memory-materials.js';
import type { MemoryConfig } from '../../src/runtime/evolution/schema.js';
import { projectEvidenceFiles } from '../../src/runtime/services/facts/evidence-files.js';
import { FileAgentRecorder } from '../../src/runtime/storage/agent-records.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { digest } from '../../src/shared/json.js';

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

test('Memory reads only trace metadata for execution and reports training payloads omitted by budget', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-material-trace-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const recorder = new FileAgentRecorder(root);
  recorder.record({
    runId: 'main',
    event: {
      type: 'tool.started',
      name: 'inspect',
      toolCallId: 'tool',
      input: { text: 'oversized'.repeat(2048) },
    },
  });
  await recorder.close();
  await rm(join(root, 'agent', 'payloads'), { recursive: true });
  const context = new RuntimeContext().extend({
    experimentId: origin,
    signal: t.signal,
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
            receipt: { callId, bindingId: 'agent', status: 'succeeded' },
            objects: [],
            trace: root,
          },
        ],
        callMeasurements: new Map(),
      },
    ],
  ]);
  for (const evidenceView of ['execution', 'training'] as const) {
    const { materials } = await new MemoryMaterials(
      context,
      {
        ...config,
        evidenceView,
        budget: evidenceView === 'training' ? { evidenceBytes: 1024 } : {},
      },
      selection,
    ).list(origin, callId);
    const trace = materials.find((item) => item.material.name === 'Agent trace')
      ?.material.text;
    assert.ok(trace);
    assert.match(trace, /inspect/);
    if (evidenceView === 'execution') {
      assert.doesNotMatch(trace, /payload|input/);
      assert.ok(
        !materials.some((item) => item.material.name === 'trace availability'),
      );
    } else {
      assert.match(trace, /payload/);
      assert.ok(
        materials.some(
          (item) =>
            item.material.name === 'trace availability' &&
            item.material.text.includes('truncated'),
        ),
      );
    }
  }
});

test('Memory shares the training feedback budget across measurements and preserves omission flags', async (t) => {
  const context = new RuntimeContext().extend({
    experimentId: origin,
    signal: t.signal,
    async readMeasurement(ref) {
      return {
        ...measurement,
        ref,
        metrics: {
          sample: { details: ref.repeat(ref === 'large' ? 2048 : 70) },
        },
      };
    },
  });
  const selection: MemorySelection = new Map([
    [
      callId,
      {
        ...selected.get(callId)!,
        callMeasurements: new Map(
          ['first', 'other', 'large'].map((ref) => [ref, callId]),
        ),
      },
    ],
  ]);
  const batch = new MemoryMaterials(
    context,
    {
      ...config,
      evidenceView: 'training-summary',
      budget: { evidenceBytes: 768 },
    },
    selection,
  );
  const { materials } = await batch.list(origin, callId);
  assert.match(materials[0].material.text, /firstfirst/);
  for (const [i, ref] of ['other', 'large'].entries()) {
    const text = materials[i + 1].material.text;
    const feedback = JSON.parse(text);
    assert.equal(feedback.metricsOmitted, true);
    assert.equal(feedback.measurementRef, ref);
    assert.ok(!text.includes(ref.repeat(2)));
  }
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
