import { loadStrategy } from '../loaders/strategy.js';
import { mkdir, readFile, mkdtemp } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import type { WatchdogConfig } from '../../contracts/recipe.js';
import { parseEditSnapshotItems } from '../../contracts/models/agent-edit-snapshot.js';
import { object, string } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { writableAgentProject } from '../../shared/agent-delivery.js';
import {
  agentExecutionDeadline,
  agentExecutionTimeoutMs,
  timedAgentCall,
} from '../../shared/agent-deadline.js';
import { readAgentRecords } from '../storage/agent-records.js';
import { agentProcessLauncher } from '../services/agent-execution/process.js';
import type { Manager } from '../manager/index.js';
import { assertDefinitionLock } from '../manager/definition-lock.js';
import {
  defaultAgentBinding,
  selectAgentRef,
} from '../loaders/agent-binding.js';
import { Binding } from '../loaders/binding.js';
import { Policy } from '../policy/index.js';
import { parseYaml, readYaml } from '../loaders/yaml.js';
import { FileArtifacts, FileWorkspaces, safeId } from '../storage/index.js';

interface RecoveryRequest {
  id: string;
  recipePath: string;
  config: WatchdogConfig;
  incident: JsonObject;
  settings: string;
  instructions: string;
}

async function timeoutDetail(directory: string): Promise<string> {
  // Only inspect metadata on timeout. Never copy model output or tool arguments.
  const trace = await readAgentRecords(directory, 0, 1, true).catch(() => null);
  if (!trace) return 'Agent progress unavailable.';
  if (!trace.submitted) return 'No task submission was recorded.';
  if (trace.total === trace.submitted.sequence)
    return 'No activity recorded after task submission.';
  if (trace.finalResponses.some(({ runId }) => runId === 'main'))
    return 'Final reply recorded, delivery incomplete.';
  return 'Agent activity recorded, no final reply.';
}

// Record changed field names without copying settings or credentials into the Dashboard.
function changedFields(
  before: JsonObject,
  after: JsonObject,
  prefix: string,
): string[] {
  const nested = (value?: JsonValue): value is JsonObject =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  const fields: string[] = [];
  for (const key of [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].sort()) {
    const a = before[key],
      b = after[key],
      field = prefix + '.' + key;
    if (nested(a) && nested(b)) fields.push(...changedFields(a, b, field));
    else if (!isDeepStrictEqual(a, b)) fields.push(field);
  }
  return fields;
}

export async function loadEnvironment(
  directory: string,
): Promise<Record<string, string>> {
  const raw = object(
    JSON.parse(await readFile(join(directory, 'environment.json'), 'utf8')),
    'Watchdog environment',
  );
  return Object.fromEntries(
    Object.entries(raw).map(([k, v]) => {
      if (!k || /[=\0]/.test(k) || typeof v !== 'string' || v.includes('\0'))
        throw new Error('Invalid Watchdog environment override');
      return [k, v];
    }),
  );
}

export async function diagnose(
  manager: Manager,
  request: RecoveryRequest,
  signal: AbortSignal,
): Promise<JsonObject> {
  const { id, config, recipePath, incident, settings } = request;
  const directory = join(
    manager.directory,
    'experiments',
    safeId(id),
    'watchdog',
    safeId(string(incident.id)),
  );
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const source = await readFile(join(settings, 'recipe.yaml'), 'utf8');
  const recipe = parseYaml(source, recipePath);
  // A startup crash can precede the definition lock. Resolve only the Agent
  // from the source in that case, independently of other business bindings.
  const { registry } = manager.options;
  const locked = await optionalFact(manager.facts, 'definitions', id);
  if (locked) assertDefinitionLock(locked);
  const selection = object(recipe.policy);
  const imported =
    !locked && !selection.id
      ? await loadStrategy(selection, dirname(recipePath), manager.directory)
      : undefined;
  const policy = locked
    ? new Policy(locked.policy, {
        sourcePath: string(locked.policySourcePath),
        contracts: registry,
      })
    : await Policy.load(
        registry.policy(string(selection.id ?? imported?.manifest.policyId)),
        registry,
      );
  const ref = selectAgentRef(policy, config.agentRef, 'watchdog.agentRef');
  const declaration = locked ? object(locked.recipe) : recipe;
  const recipeDirectory = dirname(recipePath);
  const binding =
    ref === undefined
      ? defaultAgentBinding('_watchdog', registry, recipeDirectory)
      : Binding.fromPolicy(
          ref,
          policy,
          registry,
          object(declaration.bindings ?? {}),
          recipeDirectory,
        );

  // Diagnostic snapshots can contain private environment overrides. Keep them out of
  // the experiment's browsable candidate and artifact store.
  const artifacts = new FileArtifacts(join(directory, 'artifacts'));
  const context = manager.context.extend({
    facts: manager.records(id),
    artifacts,
    workspaces: new FileWorkspaces(join(directory, 'workspaces'), artifacts),
    experimentId: id,
    bindingId: '_watchdog',
    callId: string(incident.id),
    directory,
    signal,
    runAgentProcess(this: RuntimeContext, spec, onLine) {
      return agentProcessLauncher({
        project: this.agentProject ?? this.directory,
        signal: this.signal,
      })(spec, onLine);
    },
  });
  const environment = await loadEnvironment(settings);
  const files = {
    'settings/recipe.yaml': source,
    'settings/environment.json': JSON.stringify(environment, null, 2),
    'incident.json': JSON.stringify(
      {
        experimentId: id,
        mode: config.mode,
        incident,
        originalRecipe: recipePath,
        dataDirectory: manager.directory,
        workspace: manager.rootDirectory,
        userInstructions: request.instructions,
      },
      null,
      2,
    ),
  };
  const timeoutMs =
    config.timeoutMs ??
    Math.max(
      30 * 60_000,
      agentExecutionTimeoutMs(
        binding.definition.configSchema,
        binding.config,
      ) ?? 0,
    );
  const op = await binding.definition.create(binding.config, context);
  try {
    const { snapshotRef, ...report } =
      await manager.options.registry.context.rsiWatchdog(
        context,
        config.mode,
        files,
        async (input) => {
          // Own the deadline once, including delivery, without changing the shared binding.
          using deadline = agentExecutionDeadline(signal, timeoutMs);
          const scope = context.extend({
            signal: deadline.signal,
            [timedAgentCall]: context.callId,
            [writableAgentProject]: config.mode === 'repair',
          });
          try {
            const result = await op.execute(input, scope);
            scope.signal.throwIfAborted();
            return result;
          } catch (error) {
            signal.throwIfAborted();
            if (!scope.signal.aborted) throw error;
            throw new Error(
              `Watchdog diagnosis timed out after ${timeoutMs} ms (${binding.pluginId}). ` +
                (await timeoutDetail(directory)) +
                ' Set watchdog.timeoutMs to allow more time.',
            );
          }
        },
      );
    if (typeof snapshotRef === 'string') {
      const manifest = object(await artifacts.readJson(snapshotRef));
      const [item] = parseEditSnapshotItems(manifest.items);
      if (!item || !('artifactRef' in item))
        throw new Error('Watchdog did not deliver experiment settings');
      const target = await mkdtemp(join(directory, 'settings-'));
      await artifacts.materialize(item.artifactRef, target);
      const changes = [
        ...changedFields(
          recipe,
          await readYaml(join(target, 'recipe.yaml')),
          'recipe',
        ),
        ...changedFields(
          environment,
          await loadEnvironment(target),
          'environment',
        ),
      ];
      if (report.decision === 'request-repair' && changes.length)
        throw new Error('Plugin repair cannot change experiment settings');
      if (report.decision === 'continue' && changes.length)
        throw new Error(
          'Watchdog must request a restart to apply changed settings',
        );
      report.changedFields = changes;
      if (report.decision === 'retry') report.candidateSettings = target;
    }
    return report;
  } finally {
    await op.dispose();
  }
}
