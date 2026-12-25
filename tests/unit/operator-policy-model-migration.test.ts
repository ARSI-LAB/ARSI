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
import { resolve } from 'node:path';
import { Registry } from '../../src/runtime/registry/index.js';
import { Policy } from '../../src/runtime/policy/policy.js';
import {
  agentContract,
  operatorbenchContract,
  operatorProposerContract,
  operatorSummarizerContract,
  metricSelectorContract,
} from '../../src/contracts/index.js';

test('the operator Policy loads and round-trip through the unified model', async () => {
  const registry = new Registry();
  for (const contract of [
    agentContract,
    operatorbenchContract,
    operatorProposerContract,
    operatorSummarizerContract,
    metricSelectorContract,
  ])
    registry.registerContract(contract);
  try {
    for (const name of ['operator-search']) {
      const policy = await Policy.load(
        resolve(`src/policies/${name}/policy.yaml`),
        registry,
      );
      const declaration = policy.toJSON();
      assert.equal(declaration.init, undefined);
      assert.equal(declaration.loop, undefined);
      assert.equal(declaration.finish, undefined);
      assert.ok(policy.steps.length > 0);
      assert.equal(
        new Policy(declaration, { contracts: registry }).digest,
        policy.digest,
      );
      if (name === 'operator-search') {
        assert.equal(
          policy.stateInitial.bestCandidateRef,
          '${{ input.candidateRef }}',
        );
        assert.equal(policy.stateInitial.baselineMeasurement, null);
        assert.deepEqual(
          policy.steps
            .filter((step) => step.type === 'loop')
            .map((step) => step.id),
          ['static_search', 'metrics_loop'],
        );
      }
    }
  } finally {
    await registry.dispose();
  }
});
