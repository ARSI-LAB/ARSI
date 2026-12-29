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
import { readOfficeRun } from '../helpers/adaptive-office-evidence.js';
import { digest, object } from '../../src/shared/json.js';
import { wikiFixture } from '../helpers/adaptive-wikiskill.js';
import { judge, protocol } from '../helpers/official-evaluation.js';

test('WikiSkill searches public tasks independently of enabled, disabled or failing held-out acceptance', async (t) => {
  for (const mode of ['disabled', 'enabled', 'failed']) {
    const grades: string[][] = [];
    const acceptance = protocol();
    acceptance.schedule = { every: 1 };
    const f = await wikiFixture({
      plugins: [
        judge(
          grades,
          undefined,
          mode === 'failed'
            ? (_m, items) => {
                items.splice(0);
              }
            : undefined,
        ),
      ],
      patch: mode === 'disabled' ? {} : { evaluationProtocol: acceptance },
    });
    t.after(f.dispose);
    const result = await f.run();
    assert.equal(result.status, 'succeeded');
    assert.deepEqual(f.calls, [
      'public-validation',
      't1',
      'propose',
      'public-test',
    ]);
    assert.deepEqual(grades, mode === 'disabled' ? [] : [['v1', 'v2'], ['h1']]);
    const output = object(result.output);
    assert.equal(
      output.candidateRef,
      object(result.application).initialCandidateRef,
    );
    for (const ref of [output.measurementRef, output.testMeasurementRef]) {
      const m = await f.manager.facts.read('measurements', String(ref));
      assert.equal(object(m.evaluator).pluginId, 'wiki.grader');
    }
    if (mode === 'enabled') {
      const receipt = await readOfficeRun(
        f.manager.directory,
        'test',
        'directed',
        { digest: digest(acceptance), ...acceptance.splits, metric: 'score' },
      );
      assert.equal(receipt.selected, output.candidateRef);
      assert.equal(receipt.validations.length, 1);
      assert.equal(receipt.training.length, 1);
      assert.equal(receipt.businessTaskCount, 3);
    }
    if (mode !== 'disabled')
      assert.equal(
        object(result.official).status,
        mode === 'failed' ? 'failed' : 'succeeded',
      );
  }
});
