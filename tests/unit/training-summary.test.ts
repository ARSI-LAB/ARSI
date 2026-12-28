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
import test, { type TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { JsonObject, JsonValue } from '../../src/contracts/index.js';
import { object } from '../../src/shared/json.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { projectEvidence } from '../../src/runtime/services/facts/evidence.js';

function rows(value: JsonValue | undefined): JsonObject[] {
  assert.ok(Array.isArray(value));
  return value.map((v) => object(v));
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'training-summary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new FileArtifacts(root);
  const evidenceIndexRef = await artifacts.putJson({ entries: [] });
  const items: JsonObject[] = [];
  const source = { artifactRef: 'artifact:diagnostic', pointer: '' };
  for (let i = 0; i < 20; i++) {
    const id = 'task-' + i;
    const score = i === 19 ? 0.1 : i === 18 ? 0.8 : 0.4;
    const check = i === 17 ? 'schema' : 'counts';
    const artifactRef = await artifacts.putJson({
      schemaVersion: 'rsi.evaluation-feedback/v1',
      itemId: id,
      attemptId: null,
      executionStatus: 'completed',
      scoreStatus: 'valid',
      passed: false,
      primaryReward: 'score',
      passThreshold: 1,
      checks: [
        { id: check, status: 'fail', score, reason: 'check ' + id, source },
      ],
      checksComplete: true,
      diagnostics: [
        {
          kind: 'log',
          code: null,
          message: '长'.repeat(12000),
          source,
          truncated: false,
        },
      ],
      truncated: false,
      source,
    });
    items.push({
      id,
      status: 'succeeded',
      comparisonKey: 'same',
      metrics: { score: { value: { kind: 'scalar', value: score } } },
      evaluation: { artifactRef },
    });
  }
  const measurement = {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'measurement-current',
    experimentId: 'fixture',
    comparisonKey: 'same',
    startedAt: '2026-01-02T00:00:00Z',
    status: 'succeeded',
    coverage: 'complete',
    evidenceIndexRef,
    itemsRef: await artifacts.putJson({ items }),
  };
  const read = async (
    m = measurement,
    maxBytes = 60000,
    itemIds?: string[],
  ) => {
    const view = object(
      await projectEvidence({
        measurements: [m],
        artifacts,
        view: 'training-summary',
        maxBytes,
        itemIds,
      }),
    );
    assert.ok(Buffer.byteLength(JSON.stringify(view)) <= maxBytes);
    return rows(view.measurements)[0];
  };
  return { artifacts, measurement, items, read };
}

test('training summary covers every task before allocating detail to representative failures', async (t) => {
  const { artifacts, measurement, items, read } = await fixture(t);
  const first = await read(measurement, 9500);
  const reversed = await read(
    {
      ...measurement,
      itemsRef: await artifacts.putJson({ items: [...items].reverse() }),
    },
    9500,
  );
  for (const row of [first, reversed]) {
    const summary = rows(row.itemSummaries);
    assert.equal(summary.length, 20);
    assert.equal(row.omittedSummaries, 0);
    assert.equal(summary.find((v) => v.id === 'task-19')?.score, 0.1);
    const details = rows(row.items);
    assert.equal(details[0].id, 'task-19');
    assert.ok(details.some((v) => v.id === 'task-17'));
    assert.equal(row.omittedItems, 20 - details.length);
    assert.equal(row.itemsTruncated, true);
    assert.equal(details[0].omittedDiagnostics, 1);
    assert.match(JSON.stringify(details[0]), /check task-19/);
  }
  assert.deepEqual(first.items, reversed.items);
  const tiny = await read(measurement, 1350);
  assert.equal(
    rows(tiny.itemSummaries).length + Number(tiny.omittedSummaries),
    20,
  );
  assert.ok(Number(tiny.omittedSummaries) > 0);
});

test('focused reads keep the summary and select details only within the authorized measurement', async (t) => {
  const { read, measurement } = await fixture(t);
  const detail = await read(measurement, 60000, ['task-14']);
  assert.deepEqual(
    rows(detail.items).map((v) => v.id),
    ['task-14'],
  );
  assert.equal(rows(detail.itemSummaries).length, 20);
  await assert.rejects(read(measurement, 60000, ['other']), /itemIds/);
  await assert.rejects(read(measurement, 60000, []), /itemIds/);
});

test('regressions require comparable authorized measurements and outrank routine failures', async (t) => {
  const { artifacts, measurement, items } = await fixture(t);
  const prior = {
    ...measurement,
    ref: 'measurement-prior',
    startedAt: '2026-01-01T00:00:00Z',
    itemsRef: await artifacts.putJson({
      items: items.map((v) =>
        v.id === 'task-18'
          ? {
              ...v,
              metrics: { score: { value: { kind: 'scalar', value: 1 } } },
            }
          : v,
      ),
    }),
  };
  for (const key of ['same', 'different', null]) {
    const data = object(
      await projectEvidence({
        measurements: [measurement, { ...prior, comparisonKey: key }],
        artifacts,
        view: 'training-summary',
        maxBytes: 20000,
      }),
    );
    const current = rows(data.measurements)[0];
    const r = rows(current.itemSummaries).find((v) => v.id === 'task-18');
    if (key === 'same') {
      assert.ok(Number(r?.scoreDelta) < -0.19);
      assert.ok(
        rows(current.items)
          .slice(0, 2)
          .some((v) => v.id === 'task-18'),
      );
    } else assert.equal(r?.scoreDelta, undefined);
  }
});
