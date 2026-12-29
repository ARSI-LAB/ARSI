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

import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function register(registry) {
  registry.registerOperation({
    id: 'test.watchdog-budget-agent',
    contract: registry.get('agent.pi').contract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute({ cwd }, ctx) {
          const { incident, userInstructions, receipts } = JSON.parse(
            await readFile(join(cwd, 'incident.json'), 'utf8'),
          );
          if (incident.budgetMetric === 'operations')
            await writeFile(
              join(ctx.rootDirectory, 'diagnostic-receipts.json'),
              JSON.stringify(receipts),
            );
          if (incident.canContinue) {
            await writeFile(
              join(ctx.rootDirectory, 'live-diagnosis-started'),
              JSON.stringify({ incidentId: incident.id, pid: process.pid }),
            );
            ctx.signal.throwIfAborted();
            await once(ctx.signal, 'abort');
            ctx.signal.throwIfAborted();
          }
          const report = {
            decision: 'blocked',
            reason: 'Budget exhausted',
            actions: [],
            evidence: [],
          };
          if (
            incident.budgetMetric !== 'elapsedWallMs' ||
            userInstructions !== 'Allow five minutes.'
          )
            return { text: JSON.stringify(report) };
          const settings = join(cwd, 'settings');
          const path = join(settings, 'recipe.yaml');
          const recipe = JSON.parse(await readFile(path, 'utf8'));
          recipe.budget.elapsedWallMs = 300_000;
          await writeFile(path, JSON.stringify(recipe));
          const artifactRef = await ctx.artifacts.capture(settings);
          const snapshotRef = await ctx.artifacts.putJson({
            items: [{ artifactRef, reason: 'Allowed wall budget' }],
          });
          return {
            text: JSON.stringify({
              decision: 'retry',
              reason:
                'The authorized wall budget covers the remaining local step',
              actions: ['Raised the private wall budget to five minutes'],
              evidence: [
                'incident.json records elapsedWallMs after the handled step completed',
              ],
            }),
            snapshotRef,
          };
        },
        async dispose() {},
      };
    },
  });
}
