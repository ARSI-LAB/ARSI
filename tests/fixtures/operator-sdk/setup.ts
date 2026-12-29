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

import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { stringify } from 'yaml';
import { prepareNodeFixture } from './executable.js';

export async function prepareFixtureProfiler(
  directory: string,
): Promise<string> {
  const script = join(directory, 'msprof.mjs');
  await cp(new URL('./msprof.mjs', import.meta.url), script);
  return prepareNodeFixture(script);
}

export async function prepareOperatorFixture(): Promise<{
  root: string;
  recipePath: string;
  worker: string;
}> {
  const root = await mkdtemp(join(tmpdir(), 'rsi-operator-'));
  const example = join(root, 'example');
  await cp(
    new URL(
      '../../../examples/artifacts/kernel/transpose-copy-triton/',
      import.meta.url,
    ),
    example,
    { recursive: true },
  );
  const taskFile = join(example, 'task/task.json');
  const task = JSON.parse(await readFile(taskFile, 'utf8'));
  await writeFile(taskFile, JSON.stringify({ ...task, replay: 'replay.py' }));
  await writeFile(
    join(example, 'task/replay.py'),
    '# Test-only adapter for the synthetic device worker\n',
  );
  const worker = join(root, 'worker.mjs');
  await cp(new URL('./worker.mjs', import.meta.url), worker);
  const python = await prepareNodeFixture(worker);
  await cp(
    new URL('./measurement', import.meta.url),
    join(example, 'measurement'),
    { recursive: true },
  );
  const recipePath = join(example, 'recipe.sdk.fixture.yaml');
  await writeFile(
    recipePath,
    stringify({
      schemaVersion: 'rsi.recipe/v1',
      id: 'operator-evaluation-fixture',
      watchdog: false,
      memory: false,
      reflection: false,
      application: {
        plugin: 'application.kernel',
        config: {
          format: 'triton-ascend',
          entryFile: 'input.py',
          target: { schema: './target.yaml' },
          baseline: { directory: './baseline' },
        },
      },
      policyExecution: { trust: 'strategy' },
      policy: { path: './measurement', config: { caseIds: ['fixed'] } },
      bindings: {
        evaluator: {
          plugin: 'evaluator.operatorbench',
          config: {
            task: { directory: './task' },
            benchmark: {
              name: 'kernel',
              config: {
                warmup: 5,
                repeat: 20,
                rtol: 0,
                atol: 0,
                python,
                device: 0,
                timeoutSeconds: 15,
                profiling: { enabled: false, cacheEnabled: false },
              },
            },
            run: { onError: 'abort', timeoutSeconds: 45 },
          },
        },
        selector: {
          plugin: 'selector.metric',
          config: {
            metric: 'latencyMeanMs',
            direction: 'minimize',
            constraints: [
              { metric: 'candidateValid', min: 1, prerequisite: true },
            ],
          },
        },
      },
      budget: {
        operations: 30,
        evaluationRuns: 2,
        elapsedWallMs: 2400000,
        cleanupReserveMs: 60000,
      },
    }),
  );
  return { root, recipePath, worker };
}
