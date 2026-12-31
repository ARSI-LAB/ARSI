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

import { isArtifactSelector, isSelector } from './selector-evidence.js';
import {
  trainingReceipts,
  type TrainingReceipts,
} from './training-receipts.js';
import { restrictDerivedObservations } from './provenance.js';
import type { JsonObject, JsonValue } from '../../contracts/index.js';
import type { EvidenceCall } from '../../contracts/models/summary-evidence.js';
import { matchesStepPath } from './trigger.js';
import { digest, string, strings } from '../../shared/json.js';
import type { EvidenceOptions, EvolutionEvidence } from './evidence.js';

export const asObject = (value: JsonValue | undefined): JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
const evidenceBinding = (record: JsonObject): string =>
  record.bindingId === '_memory' ? 'memory' : String(record.bindingId);
const terminal = (record: JsonObject): boolean =>
  ['succeeded', 'failed', 'cancelled', 'unknown'].includes(
    String(record.status),
  );
export const finished = (record: JsonObject): number =>
  Date.parse(String(record.finishedAt));

async function ownedFacts(
  options: EvidenceOptions,
  kind: string,
  project: (entry: JsonObject) => JsonObject = (entry) => entry,
): Promise<JsonObject[]> {
  const { facts, experimentId } = options.context;
  const entries = facts.scan ? facts.scan(kind) : await facts.list(kind);
  const owned: JsonObject[] = [];
  for await (const entry of entries) {
    options.context.signal?.throwIfAborted();
    if (entry.experimentId === experimentId) owned.push(project(entry));
  }
  return owned;
}
type EvidenceWindow =
  | { kind: 'saved'; evidence: EvolutionEvidence }
  | {
      kind: 'window';
      calls: EvidenceCall[];
      selected: EvidenceCall[];
      admitted: Map<string, JsonObject>;
      windowStart: number;
      cutoff: number;
      primaryIds: string[];
      policyScopeId: string;
      excludedMeasurements: Set<string>;
      excludedProducers: Set<string>;
      withheldSelections: Set<string>;
      summaryIds: Set<string>;
      restrictedWorkspaces: Set<string>;
      training: TrainingReceipts;
    };
/** Select one durable observation window before expanding authorized references. */
export async function selectEvidenceWindow(
  options: EvidenceOptions,
  note: (code: string, callId?: JsonValue) => void,
): Promise<EvidenceWindow> {
  const { context } = options;
  context.signal?.throwIfAborted();
  const policyScopeId = options.policyScopeId ?? '';
  const kind = options.kind;
  if (options.priorRef) {
    const saved = await context.facts.read('evidence-views', options.priorRef);
    if (
      options.priorRef !== 'evidence-' + digest(saved) ||
      saved.experimentId !== context.experimentId ||
      saved.view !== 'evolution-observations/v1' ||
      saved.boundaryId !== options.identity ||
      saved.policyScopeId !== policyScopeId ||
      saved.moduleKind !== kind ||
      saved.configDigest !== (options.configDigest ?? null) ||
      saved.evidenceView !== (options.view ?? 'training') ||
      (saved.evidenceWindow ?? 'incremental') !==
        (options.window ?? 'incremental')
    )
      throw new Error('Runtime evolution evidence snapshot ownership mismatch');
    return {
      kind: 'saved',
      evidence: {
        ref: options.priorRef,
        callCount: Number(saved.callCount),
        callIds: strings(saved.callIds),
        includedCallIds: strings(saved.includedCallIds ?? saved.callIds),
      },
    };
  }
  const cutoff = Date.parse(options.capturedAt);
  if (!Number.isFinite(cutoff))
    throw new Error('Invalid evidence boundary time');
  // Older snapshots contribute only their window and call IDs. Keep the original
  // object for this boundary so recovery still verifies its complete digest.
  const snapshots = await ownedFacts(options, 'evidence-views', (entry) => {
    if (entry.boundaryId === options.identity) return entry;
    return {
      view: entry.view,
      policyScopeId: entry.policyScopeId,
      moduleKind: entry.moduleKind,
      configDigest: entry.configDigest,
      boundaryId: entry.boundaryId,
      capturedAt: entry.capturedAt,
      callIds: entry.callIds,
    };
  });
  const prepared = snapshots.filter(
    (record) =>
      record.view === 'evolution-observations/v1' &&
      record.policyScopeId === policyScopeId &&
      record.moduleKind === kind &&
      record.boundaryId === options.identity,
  );
  if (prepared.length) {
    const refs = new Set(
      prepared.map((record) => 'evidence-' + digest(record)),
    );
    if (
      refs.size !== 1 ||
      prepared[0]!.capturedAt !== options.capturedAt ||
      prepared[0]!.configDigest !== (options.configDigest ?? null) ||
      prepared[0]!.evidenceView !== (options.view ?? 'training') ||
      (prepared[0]!.evidenceWindow ?? 'incremental') !==
        (options.window ?? 'incremental')
    )
      throw new Error(
        'Runtime evolution invocation has inconsistent persisted evidence snapshots',
      );
    return {
      kind: 'saved',
      evidence: {
        ref: [...refs][0]!,
        callCount: Number(prepared[0]!.callCount),
        callIds: strings(prepared[0]!.callIds),
        includedCallIds: strings(
          prepared[0]!.includedCallIds ?? prepared[0]!.callIds,
        ),
      },
    };
  }
  const incremental = options.window !== 'cumulative';
  const runs = incremental ? await ownedFacts(options, 'evolution-runs') : [];
  // Evidence from a failed attempt is still available to this Policy step.
  const sameStepAttempts = new Set(
    runs
      .filter(
        (record) =>
          options.stepPath !== undefined &&
          record.policyScopeId === policyScopeId &&
          record.kind === kind &&
          record.stepPath === options.stepPath,
      )
      .map((record) => record.evolutionId),
  );
  const previous = snapshots.filter(
    (record) =>
      incremental &&
      record.view === 'evolution-observations/v1' &&
      record.policyScopeId === policyScopeId &&
      record.moduleKind === kind &&
      record.configDigest === (options.configDigest ?? null) &&
      record.boundaryId !== options.identity &&
      !sameStepAttempts.has(record.boundaryId) &&
      Date.parse(String(record.capturedAt)) <= cutoff,
  );
  const triggers = runs.filter(
    (record) =>
      record.policyScopeId === policyScopeId &&
      record.kind === kind &&
      (options.configDigest === undefined ||
        record.configDigest === options.configDigest) &&
      record.evolutionId !== options.identity &&
      asObject(record.result).evolutionId !== options.identity &&
      (options.stepPath === undefined ||
        record.stepPath !== options.stepPath) &&
      Number.isFinite(Date.parse(String(record.startedAt))) &&
      Date.parse(String(record.startedAt)) <= cutoff,
  );
  const previousTrigger = triggers.reduce(
    (latest, record) => Math.max(latest, Date.parse(String(record.startedAt))),
    -Infinity,
  );
  const windowStart = previous.reduce(
    (latest, record) => Math.max(latest, Date.parse(String(record.capturedAt))),
    previousTrigger,
  );
  const admitted = new Map<string, JsonObject>();
  for (const snapshot of previous)
    for (const id of strings(snapshot.callIds))
      admitted.set(id, {
        boundaryId: snapshot.boundaryId ?? null,
        capturedAt: snapshot.capturedAt ?? null,
      });
  const excludedMeasurements = new Set<string>();
  const calls: EvidenceCall[] = [];
  const allRecords = await ownedFacts(options, 'calls');
  const byId = new Map(
    allRecords.map((record) => [String(record.callId), record]),
  );
  const inScope = (record: JsonObject): boolean => {
    if (!policyScopeId || policyScopeId === 'root') return true;
    const visited = new Set<string>();
    let current: JsonObject | undefined = record;
    while (
      current &&
      typeof current.parentCallId === 'string' &&
      !visited.has(current.parentCallId)
    ) {
      if (current.parentCallId === policyScopeId) return true;
      visited.add(current.parentCallId);
      current = byId.get(current.parentCallId);
    }
    return false;
  };
  for (const record of allRecords) {
    context.signal?.throwIfAborted();
    if (!inScope(record)) continue;
    if (
      matchesPrimary(record, options) &&
      terminal(record) &&
      !Number.isFinite(finished(record))
    )
      note('terminal-call-completion-time-unavailable', record.callId);
    if (
      !terminal(record) ||
      !Number.isFinite(finished(record)) ||
      finished(record) > cutoff
    )
      continue;
    const path = typeof record.path === 'string' ? record.path : '';
    calls.push({
      record,
      input: asObject(record.input),
      output: asObject(record.output),
      frame: path.split('/').slice(0, -1).join('/'),
      parent:
        typeof record.parentCallId === 'string' ? record.parentCallId : '',
    });
  }
  calls.sort(
    (a, b) =>
      finished(a.record) - finished(b.record) ||
      String(a.record.callId).localeCompare(String(b.record.callId)),
  );
  const excludedIds = new Set(
    allRecords
      .filter(
        (record) =>
          matchesObservedStep(record, options.observe.excludeSteps) ||
          options.observe.excludeBindings?.includes(evidenceBinding(record)) ||
          (String(record.bindingId).startsWith('_') &&
            !(
              options.kind === 'reflection' && record.bindingId === '_memory'
            ) &&
            record.bindingId !== '_application'),
      )
      .map((record) => String(record.callId)),
  );
  const belongsTo = (id: string, ids: ReadonlySet<string>): boolean => {
    const visited = new Set<string>();
    while (!visited.has(id)) {
      if (ids.has(id)) return true;
      visited.add(id);
      const parent = byId.get(id)?.parentCallId;
      if (typeof parent !== 'string') break;
      id = parent;
    }
    return false;
  };
  // Reflection may observe a Memory update. Its nested generator calls are internal.
  const memoryCalls = new Set(
    allRecords
      .filter((r) => r.bindingId === '_memory')
      .map((r) => String(r.callId)),
  );
  for (const record of allRecords)
    if (
      typeof record.parentCallId === 'string' &&
      belongsTo(record.parentCallId, memoryCalls)
    )
      excludedIds.add(String(record.callId));
  const trainingCalls = await restrictDerivedObservations(
    options,
    allRecords,
    excludedIds,
    (record) => matchesPrimary(record, options),
  );
  const excludedProducers = new Set<string>();
  for (const record of allRecords) {
    if (
      belongsTo(String(record.callId), excludedIds) ||
      !inScope(record) ||
      ((options.observe.steps || options.observe.bindings) &&
        !matchesPrimary(record, options))
    ) {
      excludedProducers.add(String(record.callId));
      // Selectors can repeat an admitted evaluator's measurementRef.
      const ref = asObject(record.output).measurementRef;
      if (typeof ref === 'string' && !isSelector(record))
        excludedMeasurements.add(ref);
    }
  }
  // An artifact selector's Agent can quote any delivery it opened. Keep its
  // decision identity, while withholding derived text and child workspaces.
  const withheldSelections = new Set<string>();
  if (excludedMeasurements.size || excludedProducers.size) {
    for (const record of allRecords) {
      if (!isArtifactSelector(record) || !inScope(record)) continue;
      const candidates = asObject(record.input).candidates;
      if (!Array.isArray(candidates)) continue;
      for (const candidate of candidates) {
        const ref = asObject(candidate).measurementRef;
        if (typeof ref !== 'string') continue;
        if (!excludedMeasurements.has(ref)) {
          const measurement = await context.facts
            .read('measurements', ref)
            .catch((error: unknown) => {
              if (
                error instanceof Error &&
                'code' in error &&
                error.code === 'ENOENT'
              )
                return null;
              throw error;
            });
          if (
            measurement?.experimentId === context.experimentId &&
            !excludedProducers.has(String(measurement.callId))
          )
            continue;
        }
        withheldSelections.add(string(record.callId));
        break;
      }
    }
  }
  // A nested Agent can echo the parent's evidence in its own receipt, diagnostics
  // or project. Filter its entire subtree, even if the Agent is a primary binding.
  const restrictedWorkspaces = new Set(withheldSelections);
  const unsafeEvidence = new Map<string, boolean>();
  for (const call of calls) {
    const refs = [
      ...Object.entries(call.input)
        .filter(
          ([key]) => key === 'measurementRef' || key.endsWith('MeasurementRef'),
        )
        .map(([, ref]) => ref),
      call.output.measurementRef,
      ...(Array.isArray(call.input.measurementRefs)
        ? call.input.measurementRefs
        : []),
      ...(Array.isArray(call.input.evidenceRefs)
        ? call.input.evidenceRefs
        : []),
      ...(Array.isArray(call.input.candidates)
        ? call.input.candidates.map((value) => asObject(value).measurementRef)
        : []),
    ];
    if (
      refs.some(
        (ref) => typeof ref === 'string' && excludedMeasurements.has(ref),
      )
    )
      restrictedWorkspaces.add(string(call.record.callId));
    // A referenced evidence window grants access to each of its measurements.
    if (excludedMeasurements.size && Array.isArray(call.input.evidenceRefs)) {
      for (const ref of call.input.evidenceRefs) {
        if (typeof ref !== 'string' || !ref.startsWith('evidence-')) continue;
        if (!unsafeEvidence.has(ref)) {
          const snapshot = await context.facts
            .read('evidence-views', ref)
            .catch((error: unknown) => {
              if (
                error instanceof Error &&
                'code' in error &&
                error.code === 'ENOENT'
              )
                return null;
              throw error;
            });
          unsafeEvidence.set(
            ref,
            snapshot?.experimentId !== context.experimentId ||
              !Array.isArray(snapshot.measurementRefs) ||
              snapshot.measurementRefs.some(
                (ref) =>
                  typeof ref === 'string' && excludedMeasurements.has(ref),
              ),
          );
        }
        if (unsafeEvidence.get(ref))
          restrictedWorkspaces.add(string(call.record.callId));
      }
    }
  }
  // A summarizer and its Agent can repeat text from any of their sources.
  const rules = options.summaryEvidence;
  const summaryIds = new Set<string>();
  for (const record of allRecords) {
    // Without built-in rules, even an unfinished summarizer must not expose its children.
    if (
      rules?.matches(record) ??
      String(record.contractId).startsWith('contract.summarizer-')
    )
      summaryIds.add(string(record.callId));
  }
  if (summaryIds.size) {
    const sourcesAllowed = rules?.sourcesAllowed(
      calls.filter(
        (call) =>
          !excludedProducers.has(String(call.record.callId)) &&
          !belongsTo(String(call.record.callId), restrictedWorkspaces),
      ),
    );
    const unverified = new Set(summaryIds);
    for (const call of calls) {
      const id = String(call.record.callId);
      if (unverified.has(id) && sourcesAllowed?.(call)) unverified.delete(id);
    }
    for (const id of unverified) restrictedWorkspaces.add(id);
  }
  const allowed = calls.filter(
    (call) =>
      !belongsTo(String(call.record.callId), excludedIds) &&
      !belongsTo(call.parent, restrictedWorkspaces) &&
      !(
        restrictedWorkspaces.has(String(call.record.callId)) &&
        options.isAgentBinding?.(String(call.record.bindingId))
      ),
  );
  const visible = new Set(allowed);
  const training = await trainingReceipts(
    options,
    calls,
    visible,
    trainingCalls,
    (call) => matchesPrimary(call.record, options),
  );
  // Keep blocked sources blocked. Only the reduced receipt enters Reflection.
  const observations = training.projected.size
    ? calls.flatMap((call) => {
        const projected = training.projected.get(call);
        if (projected) return [projected];
        return visible.has(call) ? [call] : [];
      })
    : allowed;
  const selected = observations.filter(
    (call) =>
      matchesPrimary(call.record, options) &&
      (finished(call.record) > windowStart ||
        (finished(call.record) === windowStart &&
          !admitted.has(String(call.record.callId)) &&
          previous.length > 0)),
  );
  const primaryIds = selected.map((call) => string(call.record.callId));
  return {
    kind: 'window',
    calls: observations,
    training,
    selected,
    admitted,
    windowStart,
    cutoff,
    primaryIds,
    policyScopeId,
    excludedMeasurements,
    excludedProducers,
    withheldSelections,
    summaryIds,
    restrictedWorkspaces,
  };
}

export function matchesObservedStep(
  record: JsonObject,
  steps: readonly string[] | undefined,
): boolean {
  if (record.strategyCall === true)
    return (
      record.bindingId !== '_memory' &&
      Array.isArray(record.stepPath) &&
      !!steps?.includes(record.stepPath.join('/'))
    );
  return (
    record.bindingId !== '_memory' &&
    typeof record.path === 'string' &&
    !!steps?.some((location) => matchesStepPath(String(record.path), location))
  );
}
export function matchesPrimary(
  record: JsonObject,
  options: EvidenceOptions,
): boolean {
  const binding = evidenceBinding(record);
  if (
    options.observe.excludeBindings?.includes(binding) ||
    (options.observe.bindings && !options.observe.bindings.includes(binding))
  )
    return false;
  // The Runtime invokes Memory outside the Policy step tree.
  if (String(record.bindingId).startsWith('_'))
    return options.kind === 'reflection' && record.bindingId === '_memory';
  return (
    (!options.observe.steps ||
      matchesObservedStep(record, options.observe.steps)) &&
    !matchesObservedStep(record, options.observe.excludeSteps)
  );
}
