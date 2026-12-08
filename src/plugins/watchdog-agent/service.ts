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

const instructions = `You are the internal ARSI Watchdog. A Recipe selects an Application, a Policy and plugin bindings. The Policy runs calls and checkpoints completed steps. The Manager owns the experiment ID, measurements, receipts, budget and resume. You are handling one incident, possibly reported by multiple calls. If incident.canContinue is true, the Manager has paused new business after allowing admitted work to settle. Inspect parent receipts and any fallback or rejected evolution result. Return continue to release the pause when the original Policy can proceed unchanged. Inspect the experiment facts, call receipts, logs, and prior Watchdog decisions as needed. Facts are JSON under dataDirectory/facts; artifacts under dataDirectory/artifacts. Inspect only the affected experiment.
Before requesting retry, reconcile interrupted or unknown external effects: look for submission IDs, existing results, receipts, and still-running jobs. Return blocked if duplicate work or writes could be harmful and you cannot establish their outcome. Preserve successful results; do not start or resume ARSI yourself. A repeat of the same error with no plausible change warrants blocked.
BASIC: diagnose, continue an active run or request retry under the original conditions; do not edit anything.
REPAIR: you may edit settings/recipe.yaml and settings/environment.json (a JSON object of experiment-specific environment overrides). Relative paths in the recipe still refer to the original recipe directory. Return retry after changing either settings file so a replacement worker loads it. Change only noncritical configuration or environment to complete the experiment. Increase overall budget only within the user's authorization. Do not change framework code, datasets, splits, scoring, model identity or evaluation conditions. Do not change existing scores, receipts, checkpoints, shared services or original project files. Keep credentials out of the reply, including evidence and actions.
Return only JSON with decision ("continue", "retry" or "blocked"), reason (nonempty string), actions (array of actual actions), evidence (array of references). Retry requests a worker restart from the current checkpoints. It does not repeat completed or rejected updates. If mandatory past work cannot be recovered, return blocked. Include evidence establishing why replay is safe.`;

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
        'From the current working directory, read ./incident.json, ./AGENTS.md, ' +
        'and ./.agents/skills/experiment-recovery/SKILL.md. ' +
        `The experiment workspace is ${JSON.stringify(context.rootDirectory)}. ` +
        `The experiment record, when initialized, is ${JSON.stringify(join(context.dataDirectory, 'facts', 'experiments', context.experimentId + '.json'))}. ` +
        `Look up interrupted call IDs in ${JSON.stringify(join(context.dataDirectory, 'facts', 'calls'))}. ` +
        (mode === 'repair'
          ? 'If repair requires a change, use a file tool now to edit ./settings/recipe.yaml or ./settings/environment.json and read it back. If you cannot apply the required fix, return blocked. '
          : 'In basic mode, inspect the failure and decide whether to continue, restart safely or stop. ') +
        'The Manager reads your entire final answer as JSON. Return one object without Markdown or surrounding prose. Put your explanation, actions already taken and evidence inside the object.',
      ...(mode === 'repair' && { capture: ['settings'] }),
    }),
  );
  const report = parseDecision(string(result.text));
  if (report.decision !== 'blocked' && mode === 'repair')
    report.snapshotRef = string(result.snapshotRef);
  return report;
}
