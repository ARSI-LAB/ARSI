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
Use arrays of nonempty strings for "actions" and "evidence". List applied changes by field name in "actions", or use [] when nothing changed. Cite concrete observations in "evidence", with at least one entry for "retry". Only request-repair for a confirmed reproducible generated plugin failure in repair mode. Cite its callId and evidence. Leave all settings unchanged. Omit secrets from every field.`;

export async function diagnoseIncident(
  context: RuntimeContext,
  mode: WatchdogConfig['mode'],
  files: JsonObject,
  invoke: (input: AgentInput) => Promise<JsonValue>,
): Promise<JsonObject> {
  const project = await prepareAgentProject(
    context,
    instructions,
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
        `Find attempt events by callId and attemptId in the committed prefix of ${JSON.stringify(join(context.dataDirectory, 'experiments', context.experimentId, 'history.jsonl'))}.`,
      ...(mode === 'repair' && { capture: ['settings'] }),
    }),
  );
  const report = parseDecision(string(result.text));
  if (report.decision === 'request-repair' && mode !== 'repair')
    throw new Error('Plugin repair requires repair mode');
  if (report.decision !== 'blocked' && mode === 'repair')
    report.snapshotRef = string(result.snapshotRef);
  return report;
}
