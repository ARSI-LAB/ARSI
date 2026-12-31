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
import { pluginEvidence } from '../../src/runtime/services/revision-observation.js';
test('C08 matching identifiers, echoed inputs and past consumers are insufficient evidence of use', () => {
  const snapshot = {
    experimentId: 'run',
    ref: 'revision',
    transition: {
      plugins: {
        analysis: {
          digest: 'code',
          plugin: 'analysis',
          contract: { id: 'diagnostic' },
          action: 'add',
        },
      },
    },
  };
  const loads = [{ experimentId: 'run', binding: 'analysis', digest: 'code' }];
  const ref = 'measurement-001';
  const finding = 'Use the account total as the denominator';
  const producer = {
    experimentId: 'run',
    policyRevisionRef: 'revision',
    pluginArtifactDigest: 'code',
    bindingId: 'analysis',
    callId: 'producer',
    status: 'succeeded',
    path: 'steps/diagnose',
    input: { ref },
    output: { ref, status: 'succeeded', finding },
    finishedAt: '2026-01-01T01:00:00Z',
  };
  const observed = (
    input: Record<string, string>,
    startedAt = '2026-01-01T01:00:01Z',
  ) =>
    pluginEvidence(
      snapshot,
      [
        producer,
        {
          experimentId: 'run',
          path: 'steps/apply',
          startedAt,
          policySources: [producer.path],
          callId: 'consumer',
          bindingId: 'propose',
          status: 'succeeded',
          input,
        },
      ],
      loads,
      [],
    )[0]?.observedUse;
  assert.equal(observed({ ref, status: 'succeeded' }), 'unknown');
  assert.equal(observed({ finding }, '2026-01-01T00:59:59Z'), 'unknown');
  assert.equal(observed({ finding }), 'confirmed');
});
