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

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import {
  RuntimeContext,
  type AgentInput,
  type Operation,
} from '../../src/contracts/index.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { deliverAgentTask } from '../../src/runtime/services/agent-execution/delivery.js';
import { FileArtifacts, FileFacts } from '../../src/runtime/storage/index.js';

export async function agentFixture(t: TestContext): Promise<{
  context: RuntimeContext;
  directory: string;
  execute(
    operation: Operation,
    request: AgentInput,
    scope?: RuntimeContext,
  ): ReturnType<typeof deliverAgentTask>;
}> {
  const root = await mkdtemp(join(tmpdir(), 'rsi-agent-delivery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context = new RuntimeContext().extend({
    experimentId: 'agent-delivery',
    callId: 'agent',
    directory: join(root, 'agent'),
    dataDirectory: join(root, 'data'),
    signal: new AbortController().signal,
    artifacts: new FileArtifacts(join(root, 'artifacts')),
    facts: new FileFacts(join(root, 'facts')),
  });
  await mkdir(context.directory);
  const directory = await prepareAgentProject(
    context.extend({ directory: join(root, 'owner') }),
    'Read the input and edit the candidate only when requested.',
    { 'candidate/input.txt': 'original' },
    [],
    [],
  );
  return {
    context,
    directory,
    execute: (
      operation: Operation,
      request: AgentInput,
      scope: RuntimeContext = context,
    ) => deliverAgentTask(operation, request, scope),
  };
}
