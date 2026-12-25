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

import { agentContract, parseFileTree } from '../../src/contracts/index.js';
import type { TestContext } from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AgentInput,
  AgentLineHandler,
  AgentProcessSpec,
  RuntimeContext,
  Operation,
  JsonObject,
} from '../../src/contracts/index.js';
import { object, string } from '../../src/shared/json.js';
import { Manager } from '../../src/runtime/manager/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';

export const agentTaskMessage =
  '  Return the requested answer.\r\nUse the evidence.  ';

export function mockAgentEnvironment(
  t: TestContext,
  variables: NodeJS.ProcessEnv,
): void {
  for (const [name, value] of Object.entries(variables)) {
    const previous = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
}

export async function agentFixture(
  onLaunch?: (
    spec: AgentProcessSpec,
    onLine: AgentLineHandler,
    context: RuntimeContext,
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'rsi-agent-execution-'));
  const registry = new Registry();
  const manager = new Manager({
    registry,
    rootDirectory: root,
    directory: join(root, 'data'),
  });
  const owner = manager.experimentContext('fixture').extend({
    callId: 'owner',
    directory: join(root, 'owner'),
    signal: new AbortController().signal,
  });
  const directory = await prepareAgentProject(
    owner,
    'Read context and edit candidate only when authorized.',
    { 'candidate/input.txt': 'original' },
    [],
    [],
  );
  const charges: { metric: string; amount: number }[] = [];
  const context = owner.extend({
    callId: 'agent',
    directory: join(root, 'agent-call'),
    async charge(metric: string, amount: number) {
      charges.push({ metric, amount });
    },
    async runAgentProcess(
      this: RuntimeContext,
      spec: AgentProcessSpec,
      onLine: AgentLineHandler,
    ) {
      if (onLaunch) await onLaunch(spec, onLine, this);
      else throw new Error('Unexpected CLI launch');
    },
  });
  await mkdir(context.directory, { recursive: true });
  const request: AgentInput = {
    cwd: directory,
    message: agentTaskMessage,
  };
  let serial = 0;
  return {
    async execute(
      operation: Operation,
      input = request,
      scope: RuntimeContext = context,
      config: JsonObject = {},
    ) {
      const id = `agent.fixture-${serial++}`;
      registry.registerOperation({
        id,
        contract: agentContract,
        configSchema: { type: 'object' },
        async create() {
          return operation;
        },
      });
      const managed = await registry.createManagedOperation(id, config, scope);
      try {
        return object(await managed.execute(input, scope));
      } finally {
        await managed.dispose();
      }
    },
    root,
    manager,
    owner,
    context,
    directory,
    request,
    charges,
    async close() {
      await manager.dispose();
      await registry.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

export function claudeAgentFixture(
  onLaunch: NonNullable<Parameters<typeof agentFixture>[0]>,
  version = '2.1.248 (Claude Code)',
): ReturnType<typeof agentFixture> {
  return agentFixture(async (spec, consume, context) => {
    if (spec.args.at(-1) === '--version') {
      await consume(version, () => {});
      return;
    }
    await onLaunch(spec, consume, context);
  });
}

export async function capturedFile(
  context: RuntimeContext,
  result: unknown,
  path: string,
): Promise<string> {
  const snapshot = object(
    await context.artifacts.readJson(string(object(result).snapshotRef)),
  );
  if (!Array.isArray(snapshot.items)) throw new Error('Missing captured items');
  const ref = string(object(snapshot.items[0]).artifactRef);
  const file = parseFileTree(await context.artifacts.readJson(ref)).files.find(
    (file) => file.path === path,
  );
  if (!file) throw new Error('Missing captured file ' + path);
  return Buffer.from(file.base64, 'base64').toString('utf8');
}
