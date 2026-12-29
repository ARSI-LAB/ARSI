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

import type { WatchdogConfig } from '../../contracts/recipe.js';
import type { JsonObject, JsonValue } from '../../contracts/index.js';
import { digest, string } from '../../shared/json.js';

export interface RepairRequest {
  incident: string;
  mode: WatchdogConfig['mode'] | false;
  reflection: boolean;
  maxAttempts: number;
  call: JsonObject;
  calls: JsonObject[];
  effects?: JsonObject[];
  allowed: boolean;
  partial?: boolean;
  trust: string;
  head(): string | null;
  history(): Promise<JsonObject[]>;
  save(row: JsonObject): Promise<void>;
  prepare(id: string): Promise<string | null>;
  rollback(
    id: string,
    failedArtifacts: ReadonlySet<string>,
  ): Promise<string | null>;
  activate(revision: string): Promise<void>;
}
export type RepairOutcome = JsonObject & {
  status: 'repaired' | 'rolled-back' | 'blocked';
};
function hasUnknown(
  calls: JsonObject[],
  parent: string,
  effects: JsonObject[] = [],
): boolean {
  const related = new Set([parent]);
  for (const id of related)
    for (const call of calls) {
      if (call.parentCallId !== id) continue;
      if (['running', 'unknown'].includes(String(call.status))) return true;
      if (typeof call.callId === 'string') related.add(call.callId);
    }
  return effects.some(
    (row) => related.has(string(row.callId)) && row.status !== 'committed',
  );
}
export function matchesRepair(
  repair: JsonObject | undefined,
  prior: JsonObject,
  revision: string | null | undefined,
  input: JsonValue,
): boolean {
  return (
    !!repair &&
    ['repaired', 'rolled-back'].includes(String(repair.status)) &&
    prior.status === 'failed' &&
    repair.failedReceipt === digest(prior) &&
    repair.revision === revision &&
    repair.inputDigest === digest(input)
  );
}
/** Publish a decision before invoking Reflection and reconcile the activation before retrying the call. */
export async function repairPlugin(
  request: RepairRequest,
  signal: AbortSignal,
): Promise<RepairOutcome> {
  signal.throwIfAborted();
  const { call, trust, incident } = request;
  const blocked = (reason: string): RepairOutcome => ({
    status: 'blocked',
    reason,
  });
  if (
    request.mode !== 'repair' ||
    !request.reflection ||
    !request.allowed ||
    request.maxAttempts <= 0
  )
    return blocked('Plugin repair is disabled or unauthorized');
  if (
    call.parentCallId !== 'root' ||
    !String(call.path).startsWith('steps/') ||
    call.status !== 'failed' ||
    call.retryable === true ||
    !call.pluginArtifactDigest ||
    !call.policyRevisionRef ||
    hasUnknown(request.calls, string(call.callId), request.effects)
  )
    return blocked(
      'Unconfirmed or ineligible call. Reconcile external outcomes first',
    );
  if (request.partial)
    return blocked(
      'Cannot change implementation inside a partially completed parallel step',
    );
  const failedReceipt = digest(call);
  const id = 'repair-' + digest({ incident, failedReceipt, trust });
  const history = await request.history();
  const previous = history.find((row) => row.id === id);
  const count = history.filter(
    (row) =>
      row.experimentId === call.experimentId &&
      row.callId === call.callId &&
      !row.rollback &&
      row.id !== id,
  ).length;
  const rollback = count >= request.maxAttempts;
  const record: JsonObject = previous ?? {
    id,
    trust,
    incident,
    experimentId: call.experimentId!,
    callId: call.callId!,
    binding: call.bindingId!,
    path: call.path!,
    failedReceipt,
    failedArtifact: call.pluginArtifactDigest,
    failedAttempt: call.attemptId ?? null,
    attemptId: digest(call).slice(0, 24),
    inputDigest: digest(call.input),
    parent: call.policyRevisionRef,
    repairCount: count + (rollback ? 0 : 1),
    rollback,
    status: 'requested',
  };
  if (
    record.trust !== trust ||
    record.failedReceipt !== failedReceipt ||
    record.parent !== call.policyRevisionRef
  )
    return blocked('Repair identity changed');
  if (record.status === 'blocked') return blocked(string(record.reason));
  if (!previous) await request.save(record);
  signal.throwIfAborted();
  if (record.revision === undefined) {
    if (request.head() !== record.parent) return blocked('Stale repair parent');
    if (previous)
      return blocked('Unconfirmed repair dispatch. Reconcile before retry');
    const failedArtifacts = new Set([string(call.pluginArtifactDigest)]);
    for (const past of history)
      if (
        past.experimentId === call.experimentId &&
        past.callId === call.callId &&
        past.inputDigest === record.inputDigest &&
        typeof past.failedArtifact === 'string'
      )
        failedArtifacts.add(past.failedArtifact);
    const next = await (rollback
      ? request.rollback(id, failedArtifacts)
      : request.prepare(id));
    if (!next || next === record.parent) {
      const result = blocked('No compatible revision for this failed call');
      await request.save({ ...record, ...result });
      return result;
    }
    record.revision = next;
    record.status = 'prepared';
    await request.save(record);
  }
  const revision = string(record.revision);
  if (request.head() !== revision) {
    if (request.head() !== record.parent || record.status !== 'prepared')
      return blocked('Repair activation changed');
    signal.throwIfAborted();
    await request.activate(revision);
  }
  if (request.head() !== revision)
    return blocked('Unconfirmed repair activation');
  const result: RepairOutcome = {
    ...record,
    status: record.rollback ? 'rolled-back' : 'repaired',
  };
  if (record.status !== result.status) await request.save(result);
  return result;
}

import { parseFileTree } from '../../contracts/models/file-tree.js';
import { object } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import type { CoordinatorOptions } from './coordinator.js';
import { PluginDraft, type PluginChange } from './plugin-tools.js';
import { reflectionPermissions } from './reflection-permissions.js';
import { consumers } from './plugin-bindings.js';
import { pluginSnapshot } from './plugin-revision.js';
import { strategyRevisionRef } from './strategy.js';
import { persistFact } from '../storage/persistence-error.js';

export async function repairFailedCall(
  options: CoordinatorOptions,
  incident: JsonObject,
  call: JsonObject,
  trust: string,
  mode: RepairRequest['mode'],
): Promise<RepairOutcome> {
  const {
    activation,
    context,
    plugins,
    recipe: { reflection },
    installPlugins,
  } = options;
  const { facts, experimentId, artifacts, signal } = context;
  const binding = string(call.bindingId),
    callId = string(call.callId);
  const current = activation.bindings[binding];
  if (
    !plugins ||
    !reflection ||
    !installPlugins ||
    !current ||
    binding.startsWith('_') ||
    !trust ||
    call.experimentId !== experimentId ||
    incident.repairCallId !== callId
  )
    throw new Error('Invalid plugin repair scope');
  const parentRef = string(call.policyRevisionRef);
  const parent = await facts.read('revisions', parentRef);
  if (parent.ref !== parentRef || parent.experimentId !== experimentId)
    throw new Error('Invalid repair parent');
  const transition = object(parent.transition),
    previous = object(transition.plugins);
  const source = object(previous[binding]);
  if (source.digest !== call.pluginArtifactDigest)
    throw new Error('Failed plugin does not match revision');
  const added = source.action === 'add';
  const modes =
    added && plugins.grants.edits.create
      ? ['modify' as const]
      : (plugins.grants.edits.bindings?.[binding] ?? []);
  const path = string(call.path);
  const calls = (await facts.list('calls')).filter(
    (row) => row.experimentId === experimentId,
  );
  const parallel = path.match(/^(.*\/key-)[a-z0-9]+\//);
  const partial =
    !!parallel &&
    calls.some(
      (c) =>
        c.status === 'succeeded' &&
        c.parentCallId === 'root' &&
        String(c.path).startsWith(parallel[1]!),
    );
  async function revision(
    id: string,
    snapshot: JsonObject,
    from?: string,
  ): Promise<string> {
    const next = { ...transition, plugins: snapshot };
    const ref = strategyRevisionRef(
      parentRef,
      string(parent.resourceRef),
      id,
      next,
      object(object(parent.strategy).triggers),
    );
    await persistFact(facts, 'revisions', ref, {
      ...parent,
      ref,
      parentRef,
      repairId: id,
      evolutionId: id,
      transition: next,
      kind: 'generated',
      changedBindings: [binding],
      sourceRoots: [],
      configChanges: [],
      reason: from
        ? 'Rollback after plugin failure'
        : 'Repair failed plugin call',
      ...(from ? { restoredFrom: from } : {}),
    });
    return ref;
  }
  return repairPlugin(
    {
      incident: string(incident.id),
      mode,
      reflection: !!reflection,
      maxAttempts: plugins.runtime.maxRepairAttempts ?? 0,
      call,
      calls,
      effects: (await facts.list('plugin-effects')).filter(
        (e) => e.experimentId === experimentId,
      ),
      trust,
      partial,
      allowed:
        modes.length > 0 &&
        !plugins.grants.immutable.includes(binding) &&
        plugins.grants.canExecute,
      head: () => activation.reflectionRevisionRef,
      history: () => facts.list('plugin-repairs'),
      save: (row) => persistFact(facts, 'plugin-repairs', string(row.id), row),
      async prepare(id) {
        if (
          current.plugin !== call.pluginId ||
          digest(current.config) !== call.bindingConfigDigest
        )
          throw new Error('Stale failed binding');
        const draft = new PluginDraft({
          ...plugins,
          id,
          journal: context,
          bindings: activation.bindings,
          parentPlugins: previous,
          readSource: (ref) => artifacts.readJson(ref),
          grants: {
            ...plugins.grants,
            edits: { bindings: { [binding]: modes } },
          },
          runtime: added
            ? {
                ...plugins.runtime,
                bindings: {
                  ...plugins.runtime.bindings,
                  ...(plugins.runtime.added
                    ? { [binding]: plugins.runtime.added }
                    : {}),
                },
              }
            : plugins.runtime,
          contractFor: (key) =>
            options.getDefinition(activation.bindings[key]!.plugin).contract,
        });
        const timeout = reflection.budget.elapsedWallMs;
        const scope = {
          id,
          signal:
            timeout === undefined
              ? signal
              : AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
          limits: reflection.budget,
        };
        const parents = { [binding]: parentRef };
        async function capture(ref: string): Promise<PluginChange> {
          const tree = parseFileTree(await artifacts.readJson(ref));
          const changes = await draft.capture(tree, scope.signal);
          const [change] = changes;
          if (
            !change ||
            changes.length !== 1 ||
            change.binding !== binding ||
            change.action === 'add' ||
            tree.files.some(
              (f) =>
                f.path !== 'plugins/changes.json' &&
                !f.path.startsWith('plugins/' + change.plugin + '/'),
            )
          )
            throw new Error('Repair exceeds failed binding');
          if (
            digest(change.config) !== digest(current.config) ||
            digest(change.artifact.metadata.contract) !==
              digest(source.contract)
          )
            throw new Error('Repair changed configuration or contract');
          if (change.artifact.digest === source.digest)
            throw new Error('Repair did not change the failed plugin');
          await draft.graph(
            changes,
            'final',
            consumers(object(object(parent.strategy).body)),
          );
          const schema = options.bindingSchemas?.[binding];
          if (schema !== undefined)
            validate(
              schema,
              { plugin: change.plugin, config: change.config },
              'Repair binding',
            );
          return change;
        }
        const output = object(
          await options.invoke(
            '_reflection',
            {
              draftId: id,
              goal:
                'Repair the failed implementation for ' +
                binding +
                ' using plugin_scaffold, a regression test and plugin_bind. Keep the exact configuration, contract and invocation. ' +
                JSON.stringify({
                  plugin: source.plugin,
                  contract: call.contractId,
                  stepPath: path,
                  attempt: call.attemptId ?? null,
                  inputDigest: digest(call.input),
                  sourceLocation:
                    String(call.error ?? '').match(
                      /[\w.-]+\.ts:\d+:\d+/,
                    )?.[0] ?? null,
                  status: 'failed',
                  modes,
                }),
              parentRevisionRefs: parents,
              evidenceRefs: [],
              resourceRef: await artifacts.putJson({
                kind: 'file-tree',
                files: [],
              }),
              editConstraints: {
                allowedPaths: ['plugins/**/*'],
                evolutionPermissions: reflectionPermissions(
                  draft.permissions(),
                ),
              },
            },
            'evolution/' + id,
            scope,
            Object.assign(
              async (ref: string) => {
                await capture(ref);
              },
              { development: draft },
            ),
          ),
        );
        scope.signal.throwIfAborted();
        if (output.status !== 'proposed') return null;
        const proposal = object(output.proposal);
        if (
          proposal.draftId !== id ||
          digest(proposal.parentRevisionRefs) !== digest(parents)
        )
          throw new Error('Mismatched repair draft');
        const change = await capture(string(proposal.resourceRef));
        await artifacts.putJson(change.artifact);
        const snapshot = pluginSnapshot(parent, [change]);
        if (added) object(snapshot[binding]).action = 'add';
        return revision(id, snapshot);
      },
      async rollback(id, failedArtifacts) {
        let ref = parent.parentRef;
        const seen = new Set<string>();
        while (typeof ref === 'string' && !seen.has(ref)) {
          seen.add(ref);
          const ancestor = await facts.read('revisions', ref);
          if (ancestor.experimentId !== experimentId || ancestor.ref !== ref)
            throw new Error('Invalid repair ancestry');
          const entry = object(object(ancestor.transition ?? {}).plugins ?? {})[
            binding
          ];
          if (
            entry &&
            !failedArtifacts.has(string(object(entry).digest)) &&
            digest(object(entry).contract) === digest(source.contract) &&
            digest(object(entry).config) === digest(source.config)
          )
            return revision(id, { ...previous, [binding]: entry }, ref);
          const base = activation.original(binding);
          if (
            !entry &&
            base &&
            digest(options.getDefinition(base.plugin).contract) ===
              digest(source.contract)
          ) {
            const snapshot = { ...previous };
            delete snapshot[binding];
            return revision(id, snapshot, ref);
          }
          ref = ancestor.parentRef;
        }
        return null;
      },
      async activate(ref) {
        const saved = await facts.read('revisions', ref);
        if (
          saved.parentRef !== parentRef ||
          saved.experimentId !== experimentId ||
          saved.ref !== ref ||
          !saved.repairId
        )
          throw new Error('Invalid repair ownership');
        const snapshot = object(object(saved.transition).plugins);
        const replacement =
          (await installPlugins(snapshot))[binding] ??
          activation.original(binding);
        if (
          !replacement ||
          digest(options.getDefinition(replacement.plugin).contract) !==
            digest(source.contract)
        )
          throw new Error('No compatible plugin for repair');
        await activation.saveRevisions(
          { [binding]: replacement },
          { [binding]: ref },
          string(saved.repairId),
          ref,
          () => signal.throwIfAborted(),
        );
      },
    },
    signal,
  );
}
