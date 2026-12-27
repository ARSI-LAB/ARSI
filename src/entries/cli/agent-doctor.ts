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

import type { Registry } from '../../runtime/registry/index.js';
import { findExecutable } from '../../plugins/shared/doctor/executable.js';
import { codexModelIds } from '../../plugins/agent-codex/doctor.js';
import type { CommandResult } from './commands.js';

interface AgentReport {
  id: string;
  status: 'found' | 'missing' | 'sdk' | 'unchecked';
  executable?: string;
  models?: string[];
  listed?: boolean;
}

export async function diagnoseAgents(
  registry: Registry,
  {
    name,
    executable,
    model,
    json,
    signal,
  }: {
    name?: string;
    executable?: string;
    model?: boolean | string;
    json: boolean;
    signal: AbortSignal;
  },
): Promise<CommandResult> {
  const ids = registry
    .catalog()
    .plugins.filter((id) => registry.get(id).contract.id === 'contract.agent');
  const selected = name && (ids.includes(name) ? name : `agent.${name}`);
  if (selected && !ids.includes(selected))
    throw new Error(`Unknown agent: ${name}. Run arsi doctor agents`);
  if (model !== undefined && selected !== 'agent.codex')
    throw new Error('--model currently supports agent.codex only');
  const reports: AgentReport[] = [];
  for (const id of selected ? [selected] : ids) {
    signal.throwIfAborted();
    const schema = registry.get(id).configSchema;
    const properties =
      typeof schema === 'object' ? schema.properties : undefined;
    const field =
      properties && typeof properties === 'object' && !Array.isArray(properties)
        ? properties.executable
        : undefined;
    const command =
      field && typeof field === 'object' && !Array.isArray(field)
        ? field.default
        : undefined;
    if (typeof command !== 'string') {
      if (executable) throw new Error(`${id} has no default CLI executable`);
      reports.push({ id, status: id === 'agent.pi' ? 'sdk' : 'unchecked' });
      continue;
    }
    const path = await findExecutable(executable ?? command, process.cwd());
    const report: AgentReport = {
      id,
      status: path ? 'found' : 'missing',
      executable: path ?? executable ?? command,
    };
    if (path && model !== undefined) {
      report.models = await codexModelIds(path, signal);
      if (typeof model === 'string')
        report.listed = report.models.includes(model);
    }
    reports.push(report);
  }
  const lines = reports.flatMap((r) => [
    [r.id, r.status, r.executable].filter(Boolean).join('  '),
    ...(r.models
      ? [`  Visible models: ${r.models.join(', ') || '(none)'}`]
      : []),
    ...(r.listed !== undefined
      ? [`  ${model}: ${r.listed ? 'listed' : 'not listed'}`]
      : []),
  ]);
  lines.push('Login, model access and quota were not tested.');
  return {
    exitCode:
      name && reports.some((r) => r.status === 'missing' || r.listed === false)
        ? 1
        : 0,
    stdout:
      (json
        ? JSON.stringify({ agents: reports, modelAccess: 'unchecked' }, null, 2)
        : lines.join('\n')) + '\n',
  };
}
