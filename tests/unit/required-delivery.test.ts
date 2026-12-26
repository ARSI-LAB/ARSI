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

import type { JsonObject } from '../../src/contracts/index.js';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';

for (const mode of ['complete', 'wrong', 'absent'])
  test(
    'final measurement requirement checks ' +
      mode +
      ' delivery against experiment facts',
    async (t) => {
      const f = await managerFixture(async (ctx): Promise<JsonObject> => {
        const candidateRef = await ctx.recordCandidate(
          await ctx.artifacts.putJson({ n: 1 }),
          null,
        );
        if (mode === 'absent') return { candidateRef, result: {} };
        const measurementRef = await ctx.recordMeasurement({
          ...(await measurementFixture(ctx)),
          candidateRef: mode === 'wrong' ? 'another' : candidateRef,
        });
        return { candidateRef, result: { measurementRef } };
      });
      t.after(f.dispose);
      const path = join(f.manager.rootDirectory, 'recipe.yaml');
      const original = await readFile(path, 'utf8');
      const recipe = parse(original);
      recipe.delivery = {
        candidateRef: '/candidateRef',
        measurementRef: '/result/measurementRef',
      };
      await writeFile(path, stringify(recipe));
      if (mode === 'complete') {
        const result = await f.run();
        assert.equal(result.finalMeasurement, 'verified');
        assert.equal(result.status, 'succeeded');
      } else {
        await assert.rejects(f.run(), /Required final measurement/);
        assert.equal((await f.manager.get('test')).finalMeasurement, 'unmet');
        await writeFile(path, original);
        await assert.rejects(
          f.manager.run(path, { id: 'test', resume: true }),
          /locked Recipe delivery/,
        );
      }
    },
  );
