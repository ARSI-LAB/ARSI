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

import { dirname } from 'node:path';
import type {
  FactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { object, string, strings } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { ExperimentFiles } from '../storage/experiments.js';
import {
  candidateLinks,
  decisionPreview,
  selectionAccepted,
  type HistoryIndex,
} from '../storage/history.js';
import {
  SessionStore,
  callReference,
  factReference,
  type SessionRow,
  type Session,
} from '../storage/session-memory.js';
import { historyIndex, memoryInputRefs } from './memory-history.js';
import { asObject } from './evidence-window.js';
import { memoryProjection } from './memory-visibility.js';

export function sessionOf(record: JsonObject): string {
  return typeof record.sessionId === 'string' ? record.sessionId : 'default';
}
function refs(links: JsonObject): string[] {
  const result = new Set<string>();
  for (const value of Object.values(links))
    for (const ref of Array.isArray(value) ? value : [value])
      if (
        typeof ref === 'string' &&
        /^(?:measurement|candidate)-[a-z0-9_-]+$/i.test(ref)
      )
        result.add(ref);
  return [...result];
}
function preview(values: JsonValue[]): string {
  return values.filter((v) => typeof v === 'string' && v.trim()).join(' · ');
}

/** Diagnosis often starts before interruptedAttempts exists. Use the original reported calls then. */
export function incidentCalls(
  index: HistoryIndex,
  incident: JsonObject,
): JsonObject[] {
  const interrupted = asObject(incident.interruptedAttempts);
  const keys = new Set(Object.values(interrupted).map((k) => string(k)));
  const ids = new Set([
    ...strings(incident.interruptedCalls ?? []),
    ...Object.keys(interrupted),
  ]);
  if (Array.isArray(incident.recoveryHistory))
    for (const step of incident.recoveryHistory) {
      for (const key of Object.values(asObject(object(step).receipts)))
        keys.add(string(key));
    }
  const primary = incident.repairCallId ?? incident.callId;
  if (typeof primary === 'string') {
    ids.delete(primary);
    ids.add(primary);
  }
  const linked = decisionSession(index, [...ids]);
  return linked.flatMap((call) => {
    const attempts = index.attemptsByCall.get(string(call.callId)) ?? [];
    const exact = attempts
      .filter((key) => keys.has(key))
      .map((key) => index.attempts.get(key)!);
    return exact.length ? exact : [call];
  });
}

function decisionSession(index: HistoryIndex, ids: string[]): JsonObject[] {
  const records = ids
    .map((id) => index.calls.get(id))
    .filter((row): row is JsonObject => !!row);
  const last = records.at(-1);
  return last
    ? records.filter((record) => sessionOf(record) === sessionOf(last))
    : [];
}

/** Build from compact receipts, even when an interrupted worker cannot run its own hooks. */
export async function projectSessions(
  directory: string,
  experimentId: string,
  facts: FactStore,
  state?: string,
  index?: HistoryIndex,
  pinnedNotes?: Set<string>,
): Promise<Map<string, Session>> {
  const history = index ?? (await historyIndex(facts, experimentId));
  const groups = new Map<string, SessionRow[]>();
  function add(id: string, row: SessionRow): void {
    const rows = groups.get(id) ?? [];
    rows.push(row);
    groups.set(id, rows);
  }
  const outputs = new Map<string, string[]>();
  for (const kind of ['candidates', 'measurements'])
    for (const publication of history.objects.get(kind)?.values() ?? []) {
      const owner = publication.attemptId;
      if (typeof owner !== 'string') continue;
      const links = outputs.get(owner) ?? [];
      links.push(string(publication.ref));
      outputs.set(owner, links);
    }
  for (const [key, record] of history.attempts) {
    if (record.experimentId !== experimentId) continue;
    const input = refs(
      record.inputLinks
        ? object(record.inputLinks)
        : memoryInputRefs(record.input),
    );
    const output = new Set([
      ...refs(asObject(record.outputLinks ?? candidateLinks(record.output))),
      ...(outputs.get(key) ?? []),
    ]);
    const accepted =
      selectionAccepted(record.output) ?? record.selectionAccepted;
    const rationale =
      record.contractId !== 'contract.agent'
        ? (decisionPreview(record.output) ?? record.decisionPreview)
        : undefined;
    add(sessionOf(record), {
      ref: callReference(record),
      data: {
        bindingId: string(record.bindingId),
        contractId: record.contractId ?? '',
        path: record.path ?? '',
        callStatus: string(record.status),
        inputCount: input.length,
        ...(typeof rationale === 'string'
          ? { preview: memoryProjection(rationale, 'training') }
          : {}),
        ...(typeof accepted === 'boolean' ? { accepted } : {}),
        ...(record.parentCallId ? { parentCallId: record.parentCallId } : {}),
      },
      links: [...input, ...output].map(factReference),
    });
  }
  for (const run of history.runs.values()) {
    if (
      run.kind !== 'reflection' ||
      run.status !== 'activated' ||
      typeof run.reflectionRevisionRef !== 'string'
    )
      continue;
    const revision = await facts.read('revisions', run.reflectionRevisionRef);
    if (
      revision.kind !== 'generated' ||
      revision.experimentId !== experimentId ||
      revision.evolutionId !== run.evolutionId
    )
      continue;
    const linked = decisionSession(history, strings(run.callIds ?? []));
    const target =
      strings(revision.changedBindings ?? []).join(', ') || 'Policy';
    add(
      sessionOf(linked.at(-1) ?? history.calls.get(String(run.callId)) ?? {}),
      {
        ref: { type: 'revision', revisionRef: run.reflectionRevisionRef },
        data: object(
          memoryProjection(
            {
              source: 'ReflectionMemory',
              target,
              reason: revision.reason ?? null,
              parentRef: revision.parentRef ?? null,
              resourceRef: revision.resourceRef ?? null,
              changes: revision.configChanges ?? {},
              text: preview([
                target,
                revision.reason ?? null,
                revision.ref ?? null,
              ]),
            },
            'training',
          ),
        ),
        links: linked.map(callReference),
      },
    );
  }
  const watchdog =
    facts instanceof ExperimentFiles
      ? await facts.watchdogAt(history)
      : await optionalFact(facts, 'watchdog', experimentId);
  if (
    watchdog?.experimentId === experimentId &&
    Array.isArray(watchdog.incidents)
  )
    for (const raw of watchdog.incidents) {
      const incident = object(raw);
      const calls = incidentCalls(history, incident);
      const {
        detail = null,
        reason = null,
        decision = null,
        outcome = null,
        replayProgress = null,
        error = null,
      } = incident;
      add(sessionOf(calls.at(0) ?? {}), {
        ref: { type: 'incident', incidentId: string(incident.id) },
        data: object(
          memoryProjection(
            {
              source: 'WatchDogMemory',
              trigger: incident.trigger ?? null,
              detail,
              actions: incident.actions ?? [],
              evidence: incident.evidence ?? [],
              reason,
              decision,
              outcome,
              replayProgress,
              error,
              text: preview([
                decision,
                outcome,
                replayProgress,
                detail,
                reason,
              ]),
              updates: incident.recoveryHistory ?? [],
            },
            'training',
          ),
        ),
        links: calls.map(callReference),
      });
    }
  const status =
    state ??
    (history.experiment?.status === 'succeeded'
      ? 'closed'
      : history.experiment?.status === 'running'
        ? 'open'
        : 'incomplete');
  return new SessionStore(directory, experimentId).refresh(
    groups,
    status,
    pinnedNotes,
  );
}

export async function projectIncident(
  store: FactStore,
  id: string,
): Promise<void> {
  if (!(store instanceof ExperimentFiles)) return;
  const definition = await optionalFact(store, 'definitions', id);
  if (!definition?.memory) return;
  await projectSessions(dirname(dirname(store.directory)), id, store);
}
