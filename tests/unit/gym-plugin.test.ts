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

import { diagnoseBinding } from '../../src/runtime/doctor/index.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import { validate } from '../../src/shared/schema.js';
import { gymDefinition } from '../../src/plugins/evaluator-gym/index.js';
import {
  gymPluginConfigSchema,
  type GymPluginConfig,
} from '../../src/plugins/evaluator-gym/schema.js';
import { createGymOperation } from '../../src/plugins/evaluator-gym/service.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { gymDoctor } from '../../src/plugins/evaluator-gym/evaluate/doctor.js';
import { gymPromotionDoctor } from '../../src/plugins/evaluator-gym/promotion/doctor.js';

const evaluateConfig: GymPluginConfig = {
  mode: 'evaluate',
  baseUrl: 'http://127.0.0.1:8411',
  requestDefaults: {
    adapter: 'dsh_candidate',
    benchmark: 'gaia_text_validation',
    split: 'train_full',
    tier: 'full',
    seed: 48,
  },
};

const promoteConfig: GymPluginConfig = {
  mode: 'promote',
  baseUrl: 'http://127.0.0.1:8411',
  promotionDefaults: {
    adapter: 'dsh_candidate',
    benchmark: 'gaia_text_validation',
    seed: 48,
  },
};

test('gym plugin rejects actions outside its binding mode before external calls', async () => {
  const context = new RuntimeContext().extend({
    signal: new AbortController().signal,
  });
  const evaluate = await createGymOperation(evaluateConfig, context);
  const promote = await createGymOperation(promoteConfig, context);

  await assert.rejects(
    evaluate.execute(
      {
        action: 'promote',
        candidateRef: 'candidate:final',
        incumbentRef: 'candidate:initial',
      },
      context,
    ),
    /evaluate-only; rejected action promote/,
  );
  await assert.rejects(
    promote.execute(
      {
        action: 'evaluate',
        candidateRef: 'candidate:final',
        taskIds: ['task/a'],
      },
      context,
    ),
    /promote-only; rejected action evaluate/,
  );
  await evaluate.dispose();
  await promote.dispose();
});

test('gym plugin configuration requires an explicit mode', () => {
  const invalid: JsonObject = {
    baseUrl: 'http://127.0.0.1:8411',
    requestDefaults: {
      adapter: 'dsh_candidate',
      benchmark: 'gaia_text_validation',
      split: 'train_full',
      tier: 'full',
      seed: 48,
    },
  };
  assert.throws(
    () => validate(gymPluginConfigSchema, invalid, 'gym plugin config'),
    /must have required property 'mode'/,
  );
  assert.equal(gymDefinition.id, 'evaluator.gym');
  assert.equal(gymDefinition.contract.id, 'contract.gym');
});

test('gym doctor identifies the field to fix when the service URL is invalid', async (t) => {
  const registry = new Registry();
  registry.registerOperation(gymDefinition);
  t.after(() => registry.dispose());
  const definition = registry.get(gymDefinition.id);
  for (const config of [evaluateConfig, promoteConfig]) {
    const binding = {
      name: 'gym',
      pluginId: definition.id,
      definition,
      config: { ...config, baseUrl: 'invalid-url' },
    };
    const context = {
      binding,
      recipe: {
        application: {
          ...binding,
          name: 'files',
          pluginId: 'application.files',
        },
        bindings: {},
        policyConfig: {},
      },
      registry,
      runtime: new RuntimeContext(),
      directory: process.cwd(),
      signal: new AbortController().signal,
    };
    const report = await diagnoseBinding(registry, context);
    assert.equal(report.checks[0].status, 'passed');
    assert.equal(report.checks[1].status, 'failed');
    assert.match(report.checks[1].reason ?? '', /baseUrl.*valid URL/);
    assert.equal(report.checks.length, 3);
    assert.equal(report.checks[2].status, 'unchecked');
    assert.match(report.checks[2].reason ?? '', /configuration failed/);
    const configured = await diagnoseBinding(registry, {
      ...context,
      binding: { ...binding, config },
    });
    assert.deepEqual(
      configured.checks.map(({ status }) => status),
      ['passed', 'passed', 'unchecked'],
    );
    assert.match(configured.checks[2].reason ?? '', /does not contact Gym/);
    const controller = new AbortController();
    controller.abort(new Error('stop synchronous doctor'));
    const cancelled = { ...context, signal: controller.signal };
    assert.throws(() => {
      if (config.mode === 'evaluate')
        gymDoctor({ ...cancelled, binding: { ...binding, config } });
      else
        gymPromotionDoctor({ ...cancelled, binding: { ...binding, config } });
    }, /stop synchronous doctor/);
  }
});
