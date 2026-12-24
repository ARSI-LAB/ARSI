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
