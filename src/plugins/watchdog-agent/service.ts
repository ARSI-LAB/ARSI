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

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AgentInput,
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import type { WatchdogConfig } from '../../contracts/recipe.js';
import { object, string } from '../../shared/json.js';
import { prepareAgentProject } from '../shared/agent-editing/project.js';
import { parseDecision } from './schema.js';

const instructions = `You are the ARSI Watchdog for this experiment incident. Return one bare JSON object.
Set "decision" to "continue", "retry", "request-repair" or "blocked" and give a nonempty "reason".
Use arrays of nonempty strings for "actions" and "evidence". List settings edits by field and external changes by resource in "actions", or use [] when nothing changed. Cite concrete observations in "evidence", with at least one entry for "retry". Use "request-repair" only for a confirmed reproducible generated plugin failure in repair mode. For that decision, cite its callId and evidence and leave all settings unchanged. Omit secrets from every field.`;

const authority: Record<WatchdogConfig['mode'], string> = {
  basic: 'Inspect only. Do not change files, settings or services.',
  repair:
    'You may edit only ./settings/recipe.yaml and ./settings/environment.json. Do not change the original workspace or external resources.',
  dangerous: `You may use available host tools and permissions to repair this experiment, including code, dependencies, configuration and runtime services. Determine what to change and how to verify it. External edits take effect directly and ARSI cannot roll them back. Preserve a recovery path, revert ineffective changes, and avoid disrupting unrelated workloads. Verify the effective change and how a fresh worker will load it. Report affected resources, rollback steps and verification evidence without secrets. Request retry after changes.`,
};

export async function diagnoseIncident(
  context: RuntimeContext,
  mode: WatchdogConfig['mode'] | 'inspect',
  files: JsonObject,
  invoke: (input: AgentInput) => Promise<JsonValue>,
): Promise<JsonObject> {
  const capture = mode === 'repair' || mode === 'dangerous';
  const project = await prepareAgentProject(
    context,
    mode === 'inspect'
      ? 'You are the ARSI Watchdog. This evaluation is already committed. Inspect only. Do not change files, settings or services. Return one bare JSON object with "decision" set to "continue" to reuse the result or "blocked" for operator intervention, a nonempty "reason", "actions" set to [] and "evidence" as an array of concrete observations. Omit secrets.'
      : instructions +
          '\n\nRecovery authority (' +
          mode +
          '): ' +
          authority[mode],
    files,
    [fileURLToPath(new URL('./skills/experiment-recovery/', import.meta.url))],
    [],
  );
  const result = object(
    await invoke({
      cwd: project,
      message:
        'Read ./AGENTS.md and ./.agents/skills/experiment-recovery/SKILL.md to diagnose ./incident.json. ' +
        `The original workspace is ${JSON.stringify(context.rootDirectory)}. ` +
        `The experiment record, if initialized, is ${JSON.stringify(join(context.dataDirectory, 'experiments', context.experimentId, 'head.json'))}. ` +
        `Check the receipt summaries in incident.json first. If accessible, correlate attemptId with the committed prefix of ${JSON.stringify(join(context.dataDirectory, 'experiments', context.experimentId, 'history.jsonl'))}.`,
      ...(capture && { capture: ['settings'] }),
    }),
  );
  const report = parseDecision(string(result.text));
  if (report.decision === 'request-repair' && mode !== 'repair')
    throw new Error('Plugin repair requires repair mode');
  if (report.decision !== 'blocked' && capture)
    report.snapshotRef = string(result.snapshotRef);
  if (
    mode === 'dangerous' &&
    report.decision === 'continue' &&
    Array.isArray(report.actions) &&
    report.actions.length
  )
    throw new Error('Watchdog must request a restart after external changes');
  return report;
}
