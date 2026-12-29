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

import { watchdogMemory } from '../evolution/memory-delivery.js';
import { loadStrategy } from '../loaders/strategy.js';
import { shorthandWorker } from '../../policies/greedy/preset.js';
import {
  credentialReferences,
  lockedCredentials,
  recipeCredentials,
} from '../loaders/recipe-credentials.js';
import { shorthandIdentity } from '../loaders/greedy-recipe.js';
import { mkdir, readFile, mkdtemp } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import type { WatchdogConfig } from '../../contracts/recipe.js';
import { parseEditSnapshotItems } from '../../contracts/models/agent-edit-snapshot.js';
import { redactConfiguration } from '../../shared/errors.js';
import { incidentReceipts } from './records.js';
import { object, string, strings } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { watchdogAccess } from '../../shared/agent-delivery.js';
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
import { parseYaml, readYaml } from '../../shared/yaml.js';
import { checkHarnessOverrides } from '../../plugins/shared/evaluator-adapter/harness-credentials.js';
import { FileArtifacts, FileWorkspaces, safeId } from '../storage/index.js';

interface RecoveryRequest {
  credentialVariables?: string[];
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
  context?: Pick<RecoveryRequest, 'recipePath' | 'credentialVariables'>,
): Promise<Record<string, string>> {
  const raw = object(
    JSON.parse(await readFile(join(directory, 'environment.json'), 'utf8')),
    'Watchdog environment',
  );
  if (context?.credentialVariables && Object.keys(raw).length) {
    const recipe = await readYaml(join(directory, 'recipe.yaml'));
    const current = await recipeCredentials(recipe, context.recipePath, true);
    checkHarnessOverrides(raw, [
      ...context.credentialVariables,
      ...(current ?? []),
    ]);
  }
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
  const names = request.credentialVariables && [
    ...request.credentialVariables,
    ...((await recipeCredentials(recipe, recipePath)) ?? []),
    ...((locked && lockedCredentials(locked)) ?? []),
  ];
  const short = shorthandIdentity(recipe);
  const selection: JsonObject = short
    ? { id: short.policy }
    : object(recipe.policy, 'recipe.policy');
  const imported =
    !locked && !selection.id
      ? await loadStrategy(selection, dirname(recipePath), manager.directory)
      : undefined;
  const policy = locked
    ? new Policy(locked.policy, {
        sourcePath: string(locked.policySourcePath),
        contracts: registry,
      })
    : imported && typeof object(imported.manifest.body).source === 'string'
      ? new Policy(
          { typescript: object(imported.manifest.body).source },
          { contracts: registry },
        )
      : await Policy.load(
          selection.file !== undefined
            ? resolve(dirname(recipePath), string(selection.file))
            : registry.policy(
                string(selection.id ?? imported?.manifest.policyId),
              ),
          registry,
        );
  const ref = selectAgentRef(policy, config.agentRef, 'watchdog.agentRef');
  // Do not resolve downloads or inspect the failed Solver again during startup diagnosis.
  const declaration = locked
    ? object(locked.recipe)
    : short
      ? { bindings: { agent: shorthandWorker(recipe) } }
      : recipe;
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
  const artifacts = new FileArtifacts(
    join(directory, 'artifacts'),
    names &&
      ((files) => {
        // Both the repair workspace and its selected settings are snapshotted.
        for (const prefix of ['settings/', '']) {
          const file = files.find(
            (item) => item.path === prefix + 'recipe.yaml',
          );
          const env = files.find(
            (item) => item.path === prefix + 'environment.json',
          );
          if (!file && !env) continue;
          const repaired = file
            ? parseYaml(
                Buffer.from(file.base64, 'base64').toString('utf8'),
                recipePath,
              )
            : recipe;
          const overrides = env
            ? JSON.parse(Buffer.from(env.base64, 'base64').toString('utf8'))
            : {};
          checkHarnessOverrides(overrides, [
            ...names,
            ...(credentialReferences(repaired) ?? []),
          ]);
        }
      }),
  );
  const facts = manager.records(id);
  const context = manager.context.extend({
    facts,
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
  const environment = await loadEnvironment(settings, request);
  const mode = incident.trigger === 'task-failed' ? 'inspect' : config.mode;
  const ids = strings(incident.interruptedCalls ?? []);
  const index = ids.length ? await facts.index?.() : undefined;
  const receipts = index
    ? await incidentReceipts(
        index,
        facts,
        id,
        ids,
        redactConfiguration({ recipe, env: environment }),
      )
    : undefined;
  const files = {
    'settings/recipe.yaml': source,
    'settings/environment.json': JSON.stringify(environment, null, 2),
    'incident.json': JSON.stringify(
      {
        experimentId: id,
        mode,
        incident,
        receipts,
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
        mode,
        files,
        async (input) => {
          // Own the deadline once, including delivery, without changing the shared binding.
          using deadline = agentExecutionDeadline(signal, timeoutMs);
          const scope = context.extend({
            signal: deadline.signal,
            [timedAgentCall]: context.callId,
            [watchdogAccess]: mode,
          });
          try {
            const attached = locked?.memory
              ? await watchdogMemory(scope, input, locked, incident)
              : undefined;
            const result = await op.execute(
              attached?.input ?? input,
              attached?.context ?? scope,
            );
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
    if (
      (report.decision === 'retry' || report.decision === 'request-repair') &&
      receipts?.some(
        (r) =>
          r.unavailable ||
          (r.release !== undefined &&
            (r.release === null || object(r.release).status !== 'succeeded')),
      )
    )
      return {
        ...report,
        decision: 'blocked',
        reason: 'Incomplete incident receipts prevent automatic replay.',
      };
    if (typeof snapshotRef === 'string') {
      const manifest = object(await artifacts.readJson(snapshotRef));
      const [item] = parseEditSnapshotItems(manifest.items);
      if (!item || !('artifactRef' in item))
        throw new Error('Watchdog did not deliver experiment settings');
      const target = await mkdtemp(join(directory, 'settings-'));
      await artifacts.materialize(item.artifactRef, target);
      const repaired = await readYaml(join(target, 'recipe.yaml'));
      if (
        short &&
        (!shorthandIdentity(repaired) ||
          !isDeepStrictEqual(repaired.evaluation, recipe.evaluation))
      )
        throw new Error(
          'Watchdog cannot replace the user-selected evaluation template',
        );
      if (
        object(repaired.watchdog ?? {}).mode !==
        object(recipe.watchdog ?? {}).mode
      )
        throw new Error('Watchdog cannot change its recovery mode');
      const changes = [
        ...changedFields(recipe, repaired, 'recipe'),
        ...changedFields(
          environment,
          await loadEnvironment(target, request),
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
