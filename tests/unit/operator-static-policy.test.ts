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

import { operatorProposerDefinition } from '../../src/plugins/proposer-operator/index.js';
import { operatorSummarizerDefinition } from '../../src/plugins/summarizer-operator/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { Policy } from '../../src/runtime/policy/index.js';
import { operatorbenchDefinition } from '../../src/plugins/evaluator-operatorbench/index.js';
import { piDefinition } from '../../src/plugins/agent-pi/index.js';
import { metricSelectorDefinition } from '../../src/plugins/selector-metrics/index.js';

test('static search compiles with the independent proposer and summarizer contracts and the declared indirect Agent capability', async () => {
  const registry = new Registry();
  registry.registerOperation(piDefinition);
  registry.registerOperation(operatorProposerDefinition);
  registry.registerOperation(operatorSummarizerDefinition);
  registry.registerOperation(operatorbenchDefinition);
  registry.registerOperation(metricSelectorDefinition);
  try {
    const policy = await Policy.load(
      resolve('src/policies/operator-search'),
      registry,
      { trust: 'strategy' },
    );
    assert.deepEqual(Object.keys(policy.requirements).sort(), [
      'agent',
      'deliverySelector',
      'evaluator',
      'proposer',
      'selector',
      'summarizer',
    ]);
    assert.equal(
      policy.requirements.proposer!.id,
      'contract.proposer-operator',
    );
    assert.equal(
      policy.requirements.summarizer!.id,
      'contract.summarizer-operator',
    );
  } finally {
    await registry.dispose();
  }
});
