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

import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { parse, stringify } from 'yaml';
import type { JsonObject } from '../../src/contracts/index.js';
import { object } from '../../src/shared/json.js';
import { managerFixture } from './manager-fixture.js';

export function processRuntime(): JsonObject {
  return {
    maxAddedBindings: 1,
    workerTimeoutSeconds: 20,
    added: { services: [], invoke: [] },
    execution: { trust: 'cooperative', minimumIsolation: [] },
  };
}
export async function trustFixture(
  patch: JsonObject,
  start = () => {},
): Promise<Awaited<ReturnType<typeof managerFixture>>> {
  const f = await managerFixture(async () => ({ ok: true }), {
    initialize: async () => {
      start();
    },
  });
  const path = join(f.manager.rootDirectory, 'recipe.yaml');
  await writeFile(
    path,
    stringify({ ...object(parse(await readFile(path, 'utf8'))), ...patch }),
  );
  return f;
}

import { wikiFixture } from './adaptive-wikiskill.js';
import { judge, protocol } from './official-evaluation.js';
import { string } from '../../src/shared/json.js';
import type {
  RuntimeContext,
  EvaluationProtocol,
} from '../../src/contracts/index.js';
export const policies = ['policy.wikiskill', 'test.policy'] as const;
export async function policyFixture(
  t: { after(fn: () => Promise<void>): void },
  policy: (typeof policies)[number],
  options: {
    mutate?: Parameters<typeof judge>[2];
    protocol?: (p: EvaluationProtocol) => void;
    patch?: JsonObject;
    probe?: (ctx: RuntimeContext, p: EvaluationProtocol) => Promise<void>;
    scores?: number[];
    concurrent?: boolean;
    returnLaterTie?: boolean;
  } = {},
) {
  const calls: string[][] = [];
  const p = protocol();
  const wiki = policy === policies[0];
  p.dataset.id = wiki ? 'office-synthetic' : 'other-synthetic';
  if (!wiki)
    p.splits = {
      train: ['other-a'],
      validation: ['other-b', 'other-c'],
      test: ['other-d'],
    };
  options.protocol?.(p);
  const grade = judge(calls, options.scores, options.mutate);
  let entered = 0;
  const submit = async (ctx: RuntimeContext) => {
    entered++;
    await options.probe?.(ctx, p);
    const parent = string(
      (await ctx.applicationMetadata()).initialCandidateRef,
    );
    const create = async (code: string) =>
      ctx.recordCandidate(
        await ctx.artifacts.putJson({
          kind: 'file-tree',
          files: [
            {
              path: 'docs/SKILL.md',
              base64: Buffer.from(code).toString('base64'),
              mode: 420,
            },
          ],
        }),
        parent,
      );
    if (options.returnLaterTie) await create('earlier');
    const requests = [
      create('revised'),
      ...(options.concurrent ? [create('second')] : []),
    ];
    // Both proposals have identical scores. WikiSkill can present only one of
    // them to the selector. A tie retains the first committed submission.
    const [candidateRef] = await Promise.all([
      Promise.race(requests),
      Promise.all(requests),
    ]);
    return {
      status: 'created',
      candidateRef,
      diffRef: 'diff',
      rationale: 'internal score of 1 cannot decide adoption',
    };
  };
  const f = wiki
    ? await wikiFixture({
        plugins: [grade],
        propose: async (_, ctx) => submit(ctx),
      })
    : await managerFixture(
        async (ctx) => {
          await submit(ctx);
          return { score: 1, accepted: true };
        },
        { plugins: [grade] },
      );
  t.after(f.dispose);
  const file = join(f.manager.rootDirectory, 'recipe.yaml');
  const recipe = object(parse(await readFile(file, 'utf8')));
  const data = {
    ...recipe,
    pluginRuntime: processRuntime(),
    evaluationProtocol: p,
    ...options.patch,
  };
  await writeFile(file, stringify(data));
  return {
    ...f,
    file,
    calls,
    protocol: p,
    binding: wiki ? 'proposer' : 'driver',
    entered: () => entered,
  };
}
