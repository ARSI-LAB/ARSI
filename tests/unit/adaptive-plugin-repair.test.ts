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
import test from 'node:test';
import { parseDecision } from '../../src/plugins/watchdog-agent/schema.js';
import {
  repairPlugin,
  matchesRepair,
  type RepairRequest,
} from '../../src/runtime/evolution/plugin-repair.js';
import type { JsonObject } from '../../src/contracts/index.js';
import { digest } from '../../src/shared/json.js';
const signal = new AbortController().signal;
const failed = {
  status: 'failed',
  attemptId: 'original',
  experimentId: 'e',
  bindingId: 'proposer',
  pluginId: 'generated.p',
  callId: 'c',
  path: 'steps/propose',
  input: { parent: 'x' },
  parentCallId: 'root',
  contractId: 'propose',
  policyRevisionRef: 'v1',
  pluginArtifactDigest: 'source',
};
function scenario() {
  let head = 'v1',
    edits = 0,
    activations = 0;
  const rows = new Map<string, JsonObject>();
  const request: RepairRequest = {
    incident: 'fault',
    mode: 'repair',
    reflection: true,
    maxAttempts: 1,
    call: failed,
    calls: [failed],
    allowed: true,
    head: () => head,
    trust: 'trusted',
    history: async () => [...rows.values()],
    save: async (row) => {
      rows.set(String(row.id), structuredClone(row));
    },
    prepare: async () => {
      edits++;
      return 'v2';
    },
    rollback: async () => 'v3',
    activate: async (next) => {
      activations++;
      head = next;
    },
  };
  return { request, rows, stats: () => ({ head, edits, activations }) };
}
test('repairs one invocation without losing confirmed work or replaying unknown writes', async () => {
  const decision = JSON.stringify({
    decision: 'request-repair',
    callId: 'c',
    reason: 'reproducible defect',
    evidence: ['call c failed'],
    actions: [],
  });
  assert.equal(parseDecision(decision).callId, 'c');
  assert.throws(
    () => parseDecision(decision.replace('["call c failed"]', '[]')),
    /evidence/,
  );
  const { request, stats } = scenario();
  const repaired = await repairPlugin(request, signal);
  assert.equal(repaired.status, 'repaired');
  assert.notEqual(repaired.attemptId, failed.attemptId);
  assert.equal(repaired.inputDigest, digest(failed.input));
  assert.equal(matchesRepair(repaired, failed, 'v2', failed.input), true);
  assert.equal(matchesRepair(repaired, failed, 'v2', {}), false);
  assert.equal((await repairPlugin(request, signal)).repairCount, 1);
  assert.deepEqual(stats(), { head: 'v2', edits: 1, activations: 1 });
  for (const override of [
    { reflection: false },
    { mode: 'basic' as const },
    { mode: 'dangerous' as const },
    { allowed: false },
    { calls: [failed, { parentCallId: 'c', status: 'unknown' }] },
    { call: { ...failed, status: 'running' } },
    { partial: true },
    { effects: [{ callId: 'c', status: 'dispatched' }] },
  ]) {
    const trial = scenario();
    assert.equal(
      (await repairPlugin({ ...trial.request, ...override }, signal)).status,
      'blocked',
    );
    assert.equal(trial.stats().edits, 0);
  }
});
test('reconciles publication and never sends a second repair for a prepared revision', async () => {
  for (const published of [true, false]) {
    const trial = scenario();
    const { request } = trial;
    await assert.rejects(
      repairPlugin(
        {
          ...request,
          activate: async (ref) => {
            if (published) await request.activate(ref);
            throw new Error('crash');
          },
        },
        signal,
      ),
      /crash/,
    );
    assert.equal((await repairPlugin(request, signal)).status, 'repaired');
    assert.equal(trial.stats().edits, 1);
    assert.equal(trial.stats().activations, 1);
    const fallback = await repairPlugin(
      {
        ...request,
        incident: 'fault2',
        call: { ...failed, attemptId: 'second', policyRevisionRef: 'v2' },
      },
      signal,
    );
    assert.equal(fallback.status, 'rolled-back');
    assert.equal(trial.stats().edits, 1);
  }
});
test('T9 rollbacks cannot revisit failed artifacts of this logical input', async () => {
  const { request } = scenario();
  await repairPlugin(request, signal);
  const next = {
    ...failed,
    attemptId: 'next',
    policyRevisionRef: 'v2',
    pluginArtifactDigest: 'second',
  };
  const result = await repairPlugin(
    {
      ...request,
      call: next,
      incident: 'fault2',
      async rollback(_id, failedArtifacts: ReadonlySet<string>) {
        assert.deepEqual([...failedArtifacts].sort(), ['second', 'source']);
        return (
          ['source', 'second'].find((d) => !failedArtifacts.has(d)) ?? null
        );
      },
    },
    signal,
  );
  assert.equal(result.status, 'blocked');
});
