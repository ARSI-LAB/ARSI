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

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { stringify } from 'yaml';
import type { JsonObject, RuntimeContext } from '../../src/contracts/index.js';
import { ExperienceLibrary } from '../../src/runtime/storage/experience-library.js';
import { managerFixture } from './manager-fixture.js';
import {
  scriptedAgent,
  registerMemory,
  type AgentHandler,
} from './memory-agent.js';

export async function memoryFixture(
  t: TestContext,
  execute: (ctx: RuntimeContext) => Promise<JsonObject>,
  handler: AgentHandler,
  config: JsonObject = {},
  rounds = 2,
  steps?: JsonObject[],
  agentBindings: Record<string, { plugin: string; config: JsonObject }> = {},
): Promise<
  Awaited<ReturnType<typeof managerFixture>> & { lib: ExperienceLibrary }
> {
  const fixture = await managerFixture(execute, {
    register: registerMemory,
    plugins: [scriptedAgent(handler)],
    bindings: {
      backend: { plugin: 'test.backend', config: { model: 'original' } },
      ...agentBindings,
    },
    budget: { operations: 100 },
    policy: {
      defaults: { memory: { configFile: './memory.yaml' } },
      steps: steps ?? [
        {
          id: 'looping',
          type: 'loop',
          maxIterations: rounds,
          steps: [{ id: 'work', type: 'invoke', use: 'driver' }],
        },
      ],
      output: {},
    },
  });
  t.after(() => fixture.dispose());
  await writeFile(
    join(fixture.manager.rootDirectory, 'memory.yaml'),
    stringify(config),
  );
  const lib = new ExperienceLibrary(fixture.manager.directory, 'default');
  return { ...fixture, lib };
}
