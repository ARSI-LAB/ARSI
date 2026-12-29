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
import { basename, join, resolve } from 'node:path';
import {
  parseFileTree,
  type JsonObject,
  type JsonValue,
} from '../../src/contracts/index.js';
import { digest, object, string, strings } from '../../src/shared/json.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { ExperimentFiles } from '../../src/runtime/storage/experiments.js';
import { assertDefinitionLock } from '../../src/runtime/manager/definition-lock.js';
import { projectEvidence } from '../../src/runtime/services/facts/evidence.js';

function rows(value: JsonValue | undefined): JsonObject[] {
  assert.ok(Array.isArray(value));
  return value.map((v) => object(v));
}

// Read committed history and content-addressed snapshots only. No Manager, model or Evaluator.
test('replay the first three G3 Office training proposals against their sealed inputs', async (t) => {
  const directory = resolve(
    string(process.env.G3_REPLAY_EXPERIMENT, 'G3_REPLAY_EXPERIMENT'),
  );
  const exp = new ExperimentFiles(directory, basename(directory));
  const calls = [...(await exp.index()).calls.values()];
  const lock = await exp.read('definitions', exp.id);
  assertDefinitionLock(lock);
  const protocol = object(object(lock.recipe).evaluationProtocol);
  const splits = object(protocol.splits);
  const train = strings(splits.train);
  assert.equal(new Set(train).size, 20);
  const held = [...strings(splits.validation), ...strings(splits.test)];
  assert.ok(train.every((id) => !held.includes(id)));
  for (let n = 0; n < 3; n++) {
    const prefix = 'steps/search/iteration-' + n + '/';
    const step = (id: string) => {
      const matches = calls.filter(
        (c) =>
          c.status === 'succeeded' &&
          c.path === prefix + id &&
          c.parentCallId === 'root',
      );
      assert.equal(matches.length, 1);
      return matches[0]!;
    };
    const source = step('train'),
      proposal = step('propose');
    assert.equal(source.bindingId, 'evaluator');
    assert.equal(source.protocolDigest, digest(protocol));
    assert.deepEqual(
      strings(object(source.input).taskIds).sort(),
      [...train].sort(),
    );
    const ref = string(object(source.output).measurementRef);
    assert.deepEqual(object(proposal.input).evidenceRefs, [ref]);
    const measurement = await exp.read('measurements', ref);
    assert.equal(measurement.ref, ref);
    assert.equal(measurement.callId, source.callId);
    assert.equal(measurement.status, 'succeeded');
    assert.equal(measurement.experimentId, exp.id);
    assert.equal(measurement.candidateRef, object(proposal.input).parent);
    const agent = calls.find(
      (c) =>
        c.parentCallId === proposal.callId &&
        c.contractId === 'contract.agent' &&
        c.status === 'succeeded',
    );
    const project = parseFileTree(
      await exp.artifacts.readJson(string(agent?.agentProjectArtifactRef)),
    );
    const file = project.files.find(
      (f) => f.path === 'context/measurements.json',
    );
    assert.ok(file);
    const previous = object(
      JSON.parse(Buffer.from(file.base64, 'base64').toString('utf8')),
    );
    assert.equal(previous.view, 'training-summary');
    const old = rows(previous.measurements)[0];
    assert.equal(old.measurementRef, ref);
    const original = rows(
      object(await exp.artifacts.readJson(string(measurement.itemsRef))).items,
    );
    assert.deepEqual(original.map((r) => r.id).sort(), [...train].sort());
    const scores = new Map(
      original.map((r) => {
        const score = object(object(object(r.metrics).score).value).value;
        assert.ok(typeof score === 'number' && Number.isFinite(score));
        return [r.id, score];
      }),
    );
    const [lowest, min] = [...scores].sort((a, b) => a[1] - b[1])[0];
    const feedback = new Map<JsonValue, JsonObject>();
    for (const item of original)
      feedback.set(
        item.id!,
        object(
          await exp.artifacts.readJson(
            string(object(item.evaluation).artifactRef),
          ),
        ),
      );
    const run = async (artifacts = exp.artifacts, itemIds?: string[]) => {
      const result = object(
        await projectEvidence({
          artifacts,
          view: 'training-summary',
          measurements: [measurement],
          maxBytes: 60000,
          itemIds,
        }),
      );
      const bytes = Buffer.byteLength(JSON.stringify(result));
      assert.ok(bytes <= 60000);
      const view = rows(result.measurements)[0];
      const table = rows(view.itemSummaries);
      assert.equal(table.length, train.length);
      assert.deepEqual(new Map(table.map((v) => [v.id, v.score])), scores);
      for (const row of table) {
        const source = feedback.get(row.id!)!;
        assert.equal(
          row.status,
          original.find((item) => item.id === row.id)?.status,
        );
        assert.equal(row.passed, source.passed);
        assert.equal(row.reportedChecks, rows(source.checks).length);
        assert.equal(
          row.failedChecks,
          rows(source.checks).filter(
            (c) => c.status === 'fail' || c.status === 'failed',
          ).length,
        );
        assert.equal(row.checksComplete, source.checksComplete);
      }
      assert.equal(view.omittedSummaries, 0);
      const details = rows(view.items);
      assert.equal(view.omittedItems, train.length - details.length);
      assert.ok(details.every((v) => scores.has(v.id)));
      return { bytes, details };
    };
    const { bytes, details } = await run();
    assert.ok(
      rows(object(details.find((v) => v.id === lowest)?.evaluation).checks)
        .length > 0,
    );
    class ReverseOrder extends FileArtifacts {
      override async readJson(key: string, limit?: number): Promise<JsonValue> {
        const data = await super.readJson(key, limit);
        if (key === measurement.itemsRef)
          object(data).items = rows(object(data).items).reverse();
        return data;
      }
    }
    const reverse = await run(new ReverseOrder(join(directory, 'artifacts')));
    assert.deepEqual(reverse.details, details);
    const other = train.find((id) => !details.some((v) => v.id === id));
    assert.ok(other);
    assert.deepEqual(
      (await run(exp.artifacts, [other])).details.map((v) => v.id),
      [other],
    );
    await assert.rejects(run(exp.artifacts, [held[0]]), /itemIds/);
    const historical = rows(old.items);
    t.diagnostic(
      JSON.stringify({
        round: n + 1,
        previousTasks: historical.length,
        previousLowest: historical.some((r) => r.id === lowest),
        verifiedScores: scores.size,
        details: details.length,
        lowest: min,
        bytes,
      }),
    );
  }
});
