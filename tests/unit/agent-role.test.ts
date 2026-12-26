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

import test from 'node:test';
import assert from 'node:assert/strict';
import { agentFixture } from '../fixtures/agent-execution.js';
import { createAgentCodex } from '../../src/plugins/agent-codex/service.js';
import { createAgentTrae } from '../../src/plugins/agent-trae/service.js';
import { createAgentClaudeCode } from '../../src/plugins/agent-claudecode/service.js';
import { createAgentDsh } from '../../src/plugins/agent-dsh/service.js';
import { createAgentOpenCode } from '../../src/plugins/agent-opencode/service.js';

for (const [name, create] of [
  ['Codex', createAgentCodex],
  ['TRAE', createAgentTrae],
  ['Claude Code', createAgentClaudeCode],
  ['DSH', createAgentDsh],
  ['OpenCode', createAgentOpenCode],
] as const) {
  test(`${name} rejects unsupported role dispatch before launching its native CLI`, async (t) => {
    const f = await agentFixture(async () => assert.fail('must not launch'));
    t.after(() => f.close());
    const agent = await create({ executable: process.execPath }, f.context);
    await assert.rejects(
      f.execute(agent, { ...f.request, role: 'scout' }),
      /native.*(delegation|subagents|Agent|spawn_agent)|native/i,
    );
  });
}
