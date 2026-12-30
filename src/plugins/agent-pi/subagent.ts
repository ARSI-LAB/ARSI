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

import { lstat, readFile, readdir } from 'node:fs/promises';
import { projectPath } from './project-tools.js';
import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { AgentOutput } from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { roleNamePattern } from '../shared/agent-editing/project.js';

export async function readProjectRole(
  cwd: string,
  role: string,
): Promise<{ path: string; content: string }> {
  if (!new RegExp(roleNamePattern).test(role))
    throw new Error('Invalid agent role');
  const path = projectPath(cwd, `roles/${role}.md`);
  if (!(await lstat(path)).isFile())
    throw new Error(`Invalid agent role file: ${role}`);
  return { path, content: await readFile(path, 'utf8') };
}

/** Native Pi delegation runs within the parent Agent invocation. */
export async function createProjectSubagentTool(
  cwd: string,
  invoke: (
    role: string,
    task: string,
    signal?: AbortSignal,
  ) => Promise<AgentOutput>,
): Promise<ToolDefinition | undefined> {
  const entries = await readdir(projectPath(cwd, 'roles'), {
    withFileTypes: true,
  }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return [];
    throw error;
  });
  const names = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => entry.name.slice(0, -3));
  if (!names.length) return undefined;
  const parameters = {
    type: 'object',
    properties: {
      agent: { enum: names },
      task: { type: 'string', minLength: 1 },
    },
    required: ['agent', 'task'],
    additionalProperties: false,
  };
  return {
    name: 'subagent',
    executionMode: 'sequential',
    label: 'Run a specialist',
    description: 'Run a configured specialist inside this task.',
    parameters,
    async execute(_id, input, signal) {
      signal?.throwIfAborted();
      validate(parameters, input, 'subagent input');
      const task = object(input);
      const result = await invoke(
        string(task.agent),
        string(task.task),
        signal,
      );
      signal?.throwIfAborted();
      return {
        content: [{ type: 'text', text: result.text }],
        details: {},
      };
    },
  };
}
