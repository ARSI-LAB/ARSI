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

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type {
  AgentInput,
  AgentOutput,
  RuntimeContext,
} from '../../src/contracts/index.js';
import { managedAgentOperation } from '../../src/runtime/services/agent-execution/task.js';
import { object, string } from '../../src/shared/json.js';

export async function runResourceEditor(
  context: RuntimeContext,
  request: AgentInput,
  edit: (cwd: string, message: string) => Promise<string>,
): Promise<AgentOutput> {
  assert.deepEqual(request.capture, ['candidate']);
  assert.equal(request.tools, undefined);
  const directory = await mkdtemp(join(context.directory, 'fixture-editor-'));
  const operation = managedAgentOperation({
    async execute(input) {
      return {
        text: await edit(
          string(object(input).cwd),
          string(object(input).message),
        ),
      };
    },
    async dispose() {},
  });
  try {
    const result = object(
      await operation.execute(
        request,
        context.extend({
          callId: basename(directory),
          dataDirectory: context.directory,
          directory,
        }),
      ),
    );
    assert(typeof result.text === 'string');
    return {
      text: result.text,
      snapshotRef: string(result.snapshotRef),
    };
  } finally {
    await operation.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}
