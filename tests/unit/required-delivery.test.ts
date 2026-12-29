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

for (const mode of [
  'win',
  'keep',
  'wrong candidate',
  'other split',
  'missing key',
  'partial',
  'omitted',
]) {
  test(
    'baseline delivery checks ' + mode + ' against saved measurements',
    async (t) => {
      const f = await managerFixture(async (ctx): Promise<JsonObject> => {
        const base = (await ctx.applicationMetadata()).initialCandidateRef;
        const candidateRef =
          mode === 'keep'
            ? base
            : await ctx.recordCandidate(
                await ctx.artifacts.putJson({ n: 2 }),
                null,
              );
        const sample = await measurementFixture(ctx);
        const measurementRef = await ctx.recordMeasurement({
          ...sample,
          candidateRef,
          comparisonKey: mode === 'missing key' ? null : 'holdout',
        });
        if (mode === 'omitted') return { candidateRef, measurementRef };
        const original =
          mode === 'keep'
            ? measurementRef
            : await ctx.recordMeasurement({
                ...sample,
                candidateRef: mode === 'wrong candidate' ? candidateRef : base,
                coverage: mode === 'partial' ? 'partial' : 'complete',
                comparisonKey:
                  mode === 'other split'
                    ? 'dev'
                    : mode === 'missing key'
                      ? null
                      : 'holdout',
              });
        return { candidateRef, measurementRef, references: { original } };
      });
      t.after(f.dispose);
      const file = join(f.manager.rootDirectory, 'recipe.yaml');
      const recipe = parse(await readFile(file, 'utf8'));
      recipe.delivery = {
        candidateRef: '/candidateRef',
        measurementRef: '/measurementRef',
        baselineMeasurementRef: '/references/original',
      };
      await writeFile(file, stringify(recipe));
      if (mode === 'win' || mode === 'keep') {
        const result = await f.run();
        assert.equal(result.finalMeasurement, 'verified');
        assert.equal(result.status, 'succeeded');
      } else {
        await assert.rejects(f.run(), /Required baseline measurement/);
        assert.equal((await f.manager.get('test')).finalMeasurement, 'unmet');
        delete recipe.delivery.baselineMeasurementRef;
        await writeFile(file, stringify(recipe));
        await assert.rejects(
          f.manager.run(file, { id: 'test', resume: true }),
          /locked Recipe delivery/,
        );
      }
    },
  );
}

test('a successful retry cannot certify a measurement from the failed attempt', async (t) => {
  let stale: string | undefined;
  const f = await managerFixture(async (ctx): Promise<JsonObject> => {
    const candidateRef = (await ctx.applicationMetadata()).initialCandidateRef;
    const measurementRef = await ctx.recordMeasurement({
      ...(await measurementFixture(ctx)),
      candidateRef,
      comparisonKey: 'reserved',
    });
    if (!stale) {
      stale = measurementRef;
      throw new Error('interrupted after recording');
    }
    return { candidateRef, measurementRef, baseline: stale };
  });
  t.after(f.dispose);
  const file = join(f.manager.rootDirectory, 'recipe.yaml');
  const recipe = parse(await readFile(file, 'utf8'));
  recipe.delivery = {
    candidateRef: '/candidateRef',
    measurementRef: '/measurementRef',
    baselineMeasurementRef: '/baseline',
  };
  await writeFile(file, stringify(recipe));
  await assert.rejects(f.run(), /interrupted after recording/);
  await assert.rejects(
    f.manager.run(file, { id: 'test', resume: true }),
    /Required baseline measurement/,
  );
});
