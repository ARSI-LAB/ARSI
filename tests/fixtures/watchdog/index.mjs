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

import { evaluatorProgress } from '../../../src/plugins/shared/evaluator-adapter/sdk.ts';
import { applicationContract } from '../../../src/contracts/index.ts';
import { createEmptyApplication } from '../../helpers/application.ts';
import assert from 'node:assert/strict';
import { appendFile, readFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { OperationRejectedError } from '../../../src/contracts/runtime/errors.ts';

async function evaluate(scenario, ctx, log) {
  if (scenario === 'handled' || scenario === 'operations') {
    await assert.rejects(
      ctx.invoke('step', { name: 'optional' }),
      OperationRejectedError,
    );
    if (scenario === 'operations')
      await ctx.invoke('step', { name: 'exceeds-budget' });
  }
  if (scenario === 'unknown')
    throw Object.assign(new Error('No submission ID'), { status: 'unknown' });
  if (scenario === 'cancel')
    await delay(30_000, undefined, { signal: ctx.signal });
  if (scenario === 'task-only' || scenario === 'task-retry') {
    if ((await readFile(log, 'utf8')).split('evaluate').length === 2) {
      evaluatorProgress(ctx)({
        unitId: 'unit-a',
        phase: 'unit',
        message: 'Finished: invalid; score=none; progress 1/1',
      });
      if (scenario === 'task-retry') throw new Error('Evaluator interrupted');
    }
    return;
  }
  if (scenario !== 'retry' && scenario !== 'crash') return;
  const attempts = (await readFile(log, 'utf8'))
    .split('\n')
    .filter((line) => line === 'evaluate');
  if (attempts.length !== 1) return;
  if (scenario === 'retry') throw new Error('Transient worker failure');
  // Simulate an expired lease left by a worker killed during the call.
  await utimes(
    join(ctx.dataDirectory, 'locks', ctx.experimentId + '.lock'),
    0,
    0,
  );
  process.kill(process.pid, 'SIGTERM');
  await delay(30_000);
}

export function register(registry) {
  registry.registerOperation({
    id: 'test.watchdog-app',
    configSchema: { type: 'object' },
    contract: applicationContract,
    create: createEmptyApplication,
  });
  registry.registerOperation({
    id: 'test.watchdog-step',
    contract: {
      id: 'contract.watchdog-step',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
    },
    configSchema: { type: 'object' },
    async create({ scenario }) {
      return {
        async execute({ name }, ctx) {
          const log = join(ctx.rootDirectory, 'business.log');
          await appendFile(log, name + '\n');
          if (name === 'reflect') throw new Error('Reflection unavailable');
          if (name === 'optional')
            throw new OperationRejectedError('Optional result unavailable');
          if (name === 'evaluate') await evaluate(scenario, ctx, log);
          return { name, pid: process.pid };
        },
        async dispose() {},
      };
    },
  });
  registry.registerOperation({
    id: 'test.watchdog-memory',
    contract: registry.get('memory.experience').contract,
    configSchema: { type: 'object' },
    async create({ failCall }) {
      return {
        async execute(input, ctx) {
          await appendFile(join(ctx.rootDirectory, 'business.log'), 'memory\n');
          if (failCall) throw new Error('Learning service unavailable');
          return {
            status: 'updated',
            processedRefs: [
              { origin: input.origin, callId: 'outside-this-batch' },
            ],
            reason: 'Incorrect completion claim',
          };
        },
        async dispose() {},
      };
    },
  });
  registry.registerOperation({
    id: 'test.watchdog-reflection',
    contract: registry.get('reflection.agent').contract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(input, ctx) {
          return ctx.invoke('step', { name: 'reflect' });
        },
        async dispose() {},
      };
    },
  });
  for (const [id, file] of [
    ['policy.watchdog-loop', 'loop.yaml'],
    ['policy.watchdog-test', 'policy.yaml'],
    ['policy.watchdog-live', 'live-policy.yaml'],
  ]) {
    registry.registerPolicy(id, fileURLToPath(new URL(file, import.meta.url)));
  }
}
