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
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JsonObject } from '../../src/contracts/index.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import {
  buildTrainingFeedback,
  aggregateTrainingMetrics,
} from '../../src/plugins/evaluator-agentbench/training-feedback.js';
import {
  projectEvidence,
  projectMeasurementTrainingFeedback,
} from '../../src/runtime/services/facts/evidence.js';
import { projectEvidenceFiles } from '../../src/runtime/services/facts/evidence-files.js';
import { object } from '../../src/shared/json.js';

test('native quality feedback maps WorkBuddy checks and Harbor rewards without inventing missing tests', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-training-'));
  const artifacts = new FileArtifacts(root);
  try {
    const workbuddy = await buildTrainingFeedback(artifacts, 'workbuddy/task', {
      key: { attemptId: 'attempt' },
      status: 'completed',
      scoreStatus: 'valid',
      verdict: {
        score: 0.8707,
        passed: false,
        details: {
          primary: 'reward',
          passThreshold: 1,
          rewards: { reward: 0.8707, tests_passed: 330, tests_total: 379 },
          evidence: {
            judges: [
              {
                metadata: {
                  stdout:
                    'test_verify.py::test_atomic_check[table_structure] FAILED [ 6%]\n',
                  private: 'HIDDEN_PLAN',
                },
                verdicts: [
                  {
                    item_id: 'rule',
                    status: 'fail',
                    score: 0.8707,
                    reason: 'Partial pass',
                  },
                ],
              },
            ],
            diagnostics: { plan: 'HIDDEN_PLAN' },
          },
        },
      },
      errors: [],
    });
    const feedback = (await artifacts.readJson(
      workbuddy.evaluation.artifactRef as string,
    )) as JsonObject;
    assert.equal(feedback.passed, false);
    assert.equal(feedback.primaryReward, 'reward');
    assert.match(JSON.stringify(feedback.checks), /table_structure/);
    assert.equal(feedback.checksComplete, null);
    assert.doesNotMatch(JSON.stringify(feedback), /HIDDEN_PLAN/);
    assert.deepEqual((workbuddy.metrics.score as JsonObject).value, {
      kind: 'scalar',
      value: 0.8707,
    });
    assert.deepEqual(
      (workbuddy.metrics['reward.tests_passed'] as JsonObject).value,
      { kind: 'scalar', value: 330 },
    );
    for (const id of ['swebench/task', 'terminal-bench/task']) {
      const item = await buildTrainingFeedback(artifacts, id, {
        key: { attemptId: id },
        status: 'completed',
        scoreStatus: 'valid',
        verdict: {
          score: 0,
          passed: false,
          details: {
            rewards: { reward: 0, custom: 2 },
            primary: 'reward',
            passThreshold: 1,
            evidence: { format: 'txt', exitCode: 1 },
          },
        },
      });
      const f = (await artifacts.readJson(
        item.evaluation.artifactRef as string,
      )) as JsonObject;
      assert.deepEqual(f.checks, []);
      assert.equal(f.checksComplete, null);
      assert.equal(f.passed, false);
      assert.deepEqual((item.metrics.score as JsonObject).value, {
        kind: 'scalar',
        value: 0,
      });
      assert.deepEqual((item.metrics['reward.custom'] as JsonObject).value, {
        kind: 'scalar',
        value: 2,
      });
    }
    const invalid = await buildTrainingFeedback(artifacts, 'task', {
      status: 'error',
      scoreStatus: 'invalid',
      verdict: { score: 1, passed: true, details: {} },
      errors: [{ phase: 'verify', code: 'BROKEN', message: 'Verifier failed' }],
    });
    assert.equal((invalid.metrics.score as JsonObject).status, 'unavailable');
    const missing = await buildTrainingFeedback(artifacts, 'missing', null);
    assert.equal((missing.metrics.score as JsonObject).status, 'unavailable');
    const aggregate = await aggregateTrainingMetrics(
      artifacts,
      [{ metrics: workbuddy.metrics }, { metrics: missing.metrics }],
      'artifact:items',
    );
    assert.equal((aggregate.score as JsonObject).status, 'unavailable');
    const complete = await aggregateTrainingMetrics(
      artifacts,
      [{ metrics: workbuddy.metrics }, { metrics: workbuddy.metrics }],
      'artifact:items',
    );
    assert.deepEqual((complete.score as JsonObject).value, {
      kind: 'scalar',
      value: 0.8707,
    });
    const verifierLogs = await artifacts.putJson({
      kind: 'file-tree',
      files: [
        {
          path: 'test-stdout.txt',
          mode: 0o644,
          base64: Buffer.from(
            'FAILED tests/test_task.py::test_result - AssertionError\n',
          ).toString('base64'),
        },
        {
          path: 'reference_answer.json',
          mode: 0o644,
          base64: Buffer.from('HIDDEN_REFERENCE').toString('base64'),
        },
      ],
    });
    const shell = await buildTrainingFeedback(
      artifacts,
      'terminal-bench/task',
      {
        status: 'completed',
        scoreStatus: 'valid',
        verdict: {
          passed: false,
          score: 0,
          details: { rewards: { 'custom/key': 0 } },
        },
      },
      verifierLogs,
    );
    const shellFeedback = await artifacts.readJson(
      shell.evaluation.artifactRef as string,
    );
    assert.match(JSON.stringify(shellFeedback), /test_result/);
    assert.doesNotMatch(JSON.stringify(shellFeedback), /HIDDEN_REFERENCE/);
    assert.equal(
      ((shell.metrics['reward.custom/key'] as JsonObject).source as JsonObject)
        .pointer,
      '/verdict/details/rewards/custom~1key',
    );

    const itemsRef = await artifacts.putJson({
      schemaVersion: 'rsi.measurement-items/v1',
      items: [
        {
          id: 'workbuddy/task',
          subject: { kind: 'task' },
          metrics: workbuddy.metrics,
          evaluation: workbuddy.evaluation,
        },
      ],
    });
    const trajectory = Array.from({ length: 30 }, (_, step) =>
      JSON.stringify({
        step,
        action: 'inspect-' + step,
        score: 'HIDDEN_TRACE_SCORE',
      }),
    ).join('\n');
    const index = await artifacts.putJson({
      entries: [
        {
          kind: 'trajectory',
          access: 'execution',
          artifactRef: await artifacts.putJson({ text: trajectory }),
        },
        {
          kind: 'trajectory',
          access: 'private',
          artifactRef: await artifacts.putJson('PRIVATE_VERIFIER_TRACE'),
        },
      ],
    });
    const measurement = {
      schemaVersion: 'rsi.measurement/v1',
      ref: 'measurement-test',
      status: 'succeeded',
      coverage: 'complete',
      metrics: workbuddy.metrics,
      evidenceIndexRef: index,
      itemsRef,
    };
    const training = await projectEvidence({
      measurements: [measurement],
      artifacts,
      view: 'training-summary',
      maxBytes: 24000,
    });
    const text = JSON.stringify(training);
    assert.match(text, /0\.8707/);
    assert.match(text, /table_structure/);
    assert.match(text, /passThreshold/);
    assert.match(text, /metricDefinitions/);
    const options = {
      measurements: [measurement],
      artifacts,
      view: 'training' as const,
    };
    const json = object(await projectEvidence({ ...options, maxBytes: 24000 }));
    const full = await projectEvidenceFiles(options);
    for (const output of [json, full]) {
      assert.equal(output.view, 'training');
      assert.ok(Array.isArray(output.measurements));
      const record = object(output.measurements[0]);
      assert.deepEqual(record.metrics, workbuddy.metrics);
      assert.ok(Array.isArray(record.items));
      const evaluation = object(object(record.items[0]).evaluation);
      assert.equal(evaluation.passed, false);
      assert.match(JSON.stringify(evaluation.checks), /table_structure/);
      assert.ok(Object.keys(object(record.metricDefinitions)).length > 0);
      assert.doesNotMatch(
        JSON.stringify(output),
        /PRIVATE_VERIFIER_TRACE|HIDDEN_TRACE_SCORE/,
      );
    }
    assert.match(JSON.stringify(object(full.files)), /inspect-15/);
    assert.doesNotMatch(JSON.stringify(json), /inspect-15/);
    assert.deepEqual(
      await projectEvidenceFiles({
        ...options,
        maxBytes: Buffer.byteLength(JSON.stringify(full)),
      }),
      full,
    );
    const executionFiles = await projectEvidenceFiles({
      measurements: [measurement],
      artifacts,
      view: 'execution',
    });
    const fileBudget = Buffer.byteLength(JSON.stringify(executionFiles)) + 400;
    const limitedFiles = await projectEvidenceFiles({
      ...options,
      maxBytes: fileBudget,
    });
    assert.ok(Buffer.byteLength(JSON.stringify(limitedFiles)) <= fileBudget);
    assert.deepEqual(limitedFiles.files, executionFiles.files);
    assert.ok(Array.isArray(limitedFiles.measurements));
    assert.equal(object(limitedFiles.measurements[0]).itemsTruncated, true);
    await assert.rejects(
      projectEvidenceFiles({ ...options, maxBytes: 64 }),
      /byte limit/,
    );
    for (const view of ['execution', 'delivery'] as const) {
      const projected = await projectEvidence({
        measurements: [measurement],
        artifacts,
        view,
        maxBytes: 24000,
      });
      assert.doesNotMatch(
        JSON.stringify(projected),
        /table_structure|passThreshold|0\.8707/,
      );
    }
    for (const view of ['training-summary', 'training'] as const) {
      const bounded = await projectEvidence({
        ...options,
        view,
        maxBytes: 700,
      });
      assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 700);
      assert.match(JSON.stringify(bounded), /truncated.*true/);
    }
    const invalidItems = await artifacts.putJson({
      items: [
        {
          evaluation: {
            artifactRef: await artifacts.putJson({
              privateReport: 'not normalized',
            }),
          },
        },
      ],
    });
    await assert.rejects(
      projectEvidenceFiles({
        ...options,
        measurements: [{ ...measurement, itemsRef: invalidItems }],
      }),
      /training evaluation feedback/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('bounded training summaries project failing items before passing prefixes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-training-priority-'));
  const artifacts = new FileArtifacts(root);
  try {
    const sourceRef = await artifacts.putJson({ note: 'source' });
    const source = (index: number) => ({
      artifactRef: sourceRef,
      pointer: `/checks/${index}`,
    });
    const passingChecks = Array.from({ length: 20 }, (_, index) => ({
      id: `ok-${index}`,
      status: 'passed',
      score: 1,
      reason: null,
      source: source(index),
    }));
    const failingChecks = [
      {
        id: 'strict_pass',
        status: 'recorded',
        score: 0,
        reason: null,
        source: source(0),
      },
    ];
    const feedback = async (itemId: string, passed: boolean) =>
      artifacts.putJson({
        schemaVersion: 'rsi.evaluation-feedback/v1',
        itemId,
        attemptId: null,
        executionStatus: 'completed',
        scoreStatus: 'valid',
        passed,
        primaryReward: 'reward',
        passThreshold: 1,
        checks: passed ? passingChecks : failingChecks,
        checksComplete: true,
        diagnostics: [],
        truncated: false,
        source: { artifactRef: sourceRef, pointer: '/outcome' },
      });
    const item = async (id: string, passed: boolean) => ({
      id,
      subject: { kind: 'task', id },
      metrics: {},
      evaluation: {
        artifactRef: await feedback(id, passed),
      },
    });
    const failItem = await item('fail', false);
    const fullItemsRef = await artifacts.putJson({
      schemaVersion: 'rsi.measurement-items/v1',
      items: [
        await item('pass-1', true),
        await item('pass-2', true),
        await item('fail', false),
      ],
    });
    const full = await projectMeasurementTrainingFeedback(
      { metrics: {}, itemsRef: fullItemsRef },
      artifacts,
      Number.POSITIVE_INFINITY,
      [],
    );
    assert.deepEqual(
      (full.items as JsonObject[]).map((value) => object(value).id),
      ['fail', 'pass-1', 'pass-2'],
    );

    const failItemsRef = await artifacts.putJson({
      schemaVersion: 'rsi.measurement-items/v1',
      items: [failItem],
    });
    const failOnly = await projectMeasurementTrainingFeedback(
      { metrics: {}, itemsRef: failItemsRef },
      artifacts,
      Number.POSITIVE_INFINITY,
      [],
    );
    const budget = Buffer.byteLength(JSON.stringify(failOnly)) + 64;
    const bounded = await projectMeasurementTrainingFeedback(
      { metrics: {}, itemsRef: fullItemsRef },
      artifacts,
      budget,
      [],
    );
    assert.deepEqual(
      (bounded.items as JsonObject[]).map((value) => object(value).id),
      ['fail'],
    );
    assert.equal(bounded.omittedItems, 2);
    assert.equal(bounded.itemsTruncated, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
