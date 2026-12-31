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

import type {
  JsonObject,
  JsonValue,
  MemoryMaterial,
} from '../../contracts/index.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { attemptKey, type HistoryIndex } from '../storage/history.js';
import {
  callReference,
  renderIndex,
  type Entry,
  type Session,
} from '../storage/session-memory.js';
import {
  projectMeasurementTrainingFeedback,
  evidenceReadLimit,
} from '../services/facts/evidence.js';
import { secretValues } from '../../shared/secrets.js';
import { candidatePatch } from './candidate-evidence.js';
import {
  MemoryHistory,
  type MemorySelection,
  type MemoryAttempt,
} from './memory-history.js';
import { expand, MemoryMaterials } from './memory-materials.js';
import { memoryProjection } from './memory-visibility.js';
import { projectSessions, sessionOf } from './session-history.js';

export type ReadScope = {
  caller?: string;
  includeInterrupted?: boolean;
  path?: string;
  sources?: string[];
  branches?: string[];
  callIds?: string[];
  pin?: JsonObject;
  sessions?: string[];
  current?: string;
};

/** A common input prefix is visible to siblings. A sibling result becomes visible only after delivery to the Policy. */
function ancestors(
  index: HistoryIndex,
  scope: ReadScope,
): Set<string> | undefined {
  if (scope.callIds) return new Set(scope.callIds);
  if (!scope.caller && !scope.path) return;
  let owner = scope.caller ? index.calls.get(scope.caller) : undefined;
  while (
    owner &&
    typeof owner.parentCallId === 'string' &&
    owner.parentCallId !== 'root'
  )
    owner = index.calls.get(owner.parentCallId);
  const byPath = new Map(
    [...index.calls.values()]
      .filter((r) => r.parentCallId === 'root')
      .map((r) => [r.path, r]),
  );
  const visible = new Set<string>();
  if (scope.includeInterrupted && owner) visible.add(string(owner.callId));
  const branches =
    scope.branches ?? (owner?.memoryBranches && strings(owner.memoryBranches));
  // In YAML independent steps are sequential even when they do not consume each
  // other's outputs. A foreach child can see its own prefix and earlier groups.
  if (branches) {
    for (const [path, record] of byPath) {
      if (path === scope.path || record === owner) break;
      if (
        typeof path !== 'string' ||
        branches.some((branch) => {
          const group = branch.slice(0, branch.lastIndexOf('/') + 1);
          return path.startsWith(group) && !path.startsWith(branch + '/');
        })
      )
        continue;
      visible.add(string(record.callId));
    }
    return visible;
  }
  const queue = new Set<JsonObject>();
  if (owner) queue.add(owner);
  for (const path of scope.sources ?? []) {
    const record = byPath.get(path);
    if (record) {
      visible.add(string(record.callId));
      queue.add(record);
    }
  }
  for (const record of queue) {
    const base = byPath.get(record.policySourceBase);
    if (base) queue.add(base);
    for (const path of strings(record.policySources ?? [])) {
      const dependency = byPath.get(path);
      if (dependency) {
        visible.add(string(dependency.callId));
        queue.add(dependency);
      }
    }
  }
  return visible;
}
function row(entry: Entry): JsonObject {
  const {
    inputCount: _count,
    contractId: _contract,
    parentCallId: _parent,
    owner: _owner,
    refs: _refs,
    policySources: _sources,
    ...values
  } = entry.data;
  return { id: entry.id, ...values, links: entry.links };
}
export function page<T>(
  items: T[],
  input: JsonObject,
  size = 8,
): { items: T[]; nextPage: number | null } {
  const number = Number(input.page ?? 1);
  return {
    items: items.slice((number - 1) * size, number * size),
    nextPage: items.length > number * size ? number + 1 : null,
  };
}
export function excerpt(text: string, input: JsonObject): JsonObject {
  const offset = Number(input.offset ?? 0);
  const end = offset + 3500;
  return {
    text: text.slice(offset, end),
    nextOffset: end < text.length ? end : null,
  };
}
function allowedEntry(entry: Entry, allowed: Set<string>): boolean {
  switch (entry.ref.type) {
    case 'call':
      return allowed.has(attemptKey(entry.ref));
    case 'candidate':
      return allowed.has(string(entry.ref.candidateRef));
    case 'measurement':
      return allowed.has(string(entry.ref.measurementRef));
    default:
      return false;
  }
}

export class SessionReader {
  readonly sessions = new Map<string, Session>();
  readonly attempts = new Map<
    string,
    { attempt: MemoryAttempt; owner: string }
  >();
  readonly materials: MemoryMaterials;
  readonly snapshots: Record<string, string> = {};
  readonly current: string;
  readonly sourceSnapshot: string;
  private readonly through: number;

  private constructor(
    readonly history: MemoryHistory,
    readonly selection: MemorySelection,
    groups: Map<string, Session>,
    private readonly historyIndex: HistoryIndex,
    scope: ReadScope,
  ) {
    const { context, config } = history;
    const index = this.historyIndex;
    this.through = index.events.length;
    this.current =
      scope.current ?? sessionOf(index.calls.get(scope.caller ?? '') ?? {});
    this.materials = new MemoryMaterials(context, config, selection);
    const allowed = new Set<string>();
    const visiblePaths = new Set<string>();
    const fingerprints = new Map<string, string>();
    const candidateAllowed = config.evidenceView !== 'training-summary';
    for (const [owner, source] of selection) {
      for (const attempt of source.attempts) {
        const { key, receipt } = attempt;
        if (
          receipt.experimentId !== context.experimentId ||
          receipt.status === 'running'
        )
          continue;
        this.attempts.set(key, { attempt, owner });
        if (receipt.parentCallId === 'root')
          visiblePaths.add(string(receipt.path));
        allowed.add(key);
        fingerprints.set(key, source.fingerprint);
        for (const item of attempt.objects)
          if (candidateAllowed || item.collection === 'measurements')
            allowed.add(string(item.ref));
      }
      for (const ref of source.callMeasurements.keys()) allowed.add(ref);
    }
    if (candidateAllowed && index.initialization)
      for (const item of index.objects.get('candidates')?.values() ?? [])
        if (item.attemptId === index.initialization)
          allowed.add(string(item.ref));
    for (const [id, session] of groups) {
      if (scope.sessions && !scope.sessions.includes(id)) continue;
      const entries = new Map<string, Entry>();
      const linked = new Set<string>();
      for (const entry of session.entries.values()) {
        if (entry.ref.type !== 'call' || !allowedEntry(entry, allowed))
          continue;
        const n = Number(entry.data.inputCount);
        const allowedLink = (key: string) =>
          allowedEntry(session.entries.get(key)!, allowed);
        const inputs = entry.links.slice(0, n).filter(allowedLink);
        const outputs = entry.links.slice(n).filter(allowedLink);
        const links = [...inputs, ...outputs];
        for (const key of links) linked.add(key);
        const data: JsonObject = { ...entry.data, inputCount: inputs.length };
        if (config.evidenceView !== 'training') {
          delete data.accepted;
          delete data.preview;
        }
        entries.set(entry.id, { ...entry, data, links });
      }
      for (const entry of session.entries.values()) {
        if (!entry.data.source) continue;
        // A Policy can paraphrase any delivered result without citing a ref.
        // Check that full boundary even when the text links only a public fact.
        const { policySources, ...data } = entry.data;
        if (
          entry.data.source === 'PolicyMemory' &&
          !Array.isArray(policySources)
        )
          continue;
        if (
          policySources !== undefined &&
          strings(policySources).some((path) => !visiblePaths.has(path))
        )
          continue;
        const related = entry.links.map((k) => session.entries.get(k)!);
        if (related.some((e) => !allowedEntry(e, allowed))) continue;
        // Free text can reveal scores even when it contains no score-like keywords.
        if (config.evidenceView !== 'training') continue;
        if (entry.data.owner && !allowed.has(string(entry.data.owner)))
          continue;
        if (scope.callIds && !entry.links.length) continue;
        if (
          !entry.links.length &&
          !entries.size &&
          id !== this.current &&
          scope.caller
        )
          continue;
        for (const key of entry.links) linked.add(key);
        entries.set(entry.id, {
          ...entry,
          data: {
            ...object(memoryProjection(data, config.evidenceView)),
            ...(policySources === undefined ? {} : { policySources }),
          },
        });
      }
      for (const key of linked)
        if (!entries.has(key)) entries.set(key, session.entries.get(key)!);
      if (!entries.size) continue;
      this.sessions.set(id, { ...session, entries });
      this.snapshots[id] = digest(
        [...entries.values()].map((e) => [
          e.ref,
          e.data,
          e.links,
          e.ref.type === 'call'
            ? (fingerprints.get(attemptKey(e.ref)) ?? null)
            : null,
        ]),
      );
    }
    this.sourceSnapshot = digest(this.snapshots);
  }

  /** The journal identifies calls and versions. Notes are immutable files outside the journal. */
  pin(): JsonObject {
    const notes: string[] = [];
    for (const [id, session] of this.sessions) {
      for (const { ref } of session.entries.values()) {
        if (ref.type === 'note')
          notes.push(id + '/' + digest([ref.source, ref.noteId]) + '.json');
      }
    }
    return { through: this.through, snapshot: this.sourceSnapshot, notes };
  }
  restrict(ids: string[]): SessionReader {
    const view = new SessionReader(
      this.history,
      this.selection,
      this.sessions,
      this.historyIndex,
      { sessions: ids, current: ids[0] },
    );
    return view;
  }
  static async open(
    history: MemoryHistory,
    scope: ReadScope = {},
  ): Promise<SessionReader> {
    const { index, excluded } = await history.index(
      scope.pin ? Number(scope.pin.through) : undefined,
    );
    const selection = history.sources(index, excluded, ancestors(index, scope));
    const { context } = history;
    const groups = await projectSessions(
      context.dataDirectory,
      context.experimentId,
      context.facts,
      undefined,
      index,
      scope.pin ? new Set(strings(scope.pin.notes)) : undefined,
    );
    const reader = new SessionReader(history, selection, groups, index, scope);
    if (scope.pin && scope.pin.snapshot !== reader.sourceSnapshot)
      throw new Error('Historical snapshot unavailable');
    return reader;
  }
  overview(previous: JsonObject = {}): JsonObject[] {
    return [...this.sessions].flatMap(([sessionId, session]) => {
      if (previous[sessionId] === this.snapshots[sessionId]) return [];
      const values = [...session.entries.values()];
      const count = (type: string) =>
        values.filter((e) => e.ref.type === type).length;
      const outcomes = values.filter(
        (e) => typeof e.data.accepted === 'boolean',
      );
      const candidates = new Set(
        values.flatMap((e) =>
          e.ref.type === 'call'
            ? e.links
                .slice(Number(e.data.inputCount))
                .filter((k) => k.startsWith('C'))
            : [],
        ),
      );
      return [
        {
          sessionId,
          calls: new Set(
            values
              .filter((e) => e.ref.type === 'call')
              .map((e) => e.ref.callId),
          ).size,
          ...(candidates.size ? { candidates: candidates.size } : {}),
          ...(outcomes.length
            ? { accepted: outcomes.filter((e) => e.data.accepted).length }
            : {}),
          incidents: count('incident'),
          revisions: count('revision'),
        },
      ];
    });
  }

  entry(sessionId: string, id: string): Entry {
    const entry = this.sessions.get(sessionId)?.entries.get(id);
    if (!entry) throw new Error('Session reference unavailable');
    return entry;
  }
  index(input: JsonObject): JsonObject {
    if (input.list === true) return page(this.overview(), input, 20);
    const id = string(input.sessionId ?? this.current);
    const entries = [...(this.sessions.get(id)?.entries.values() ?? [])].filter(
      (e) => e.ref.type === 'call' || e.data.source,
    );
    const result = page(entries, input, 20);
    return {
      sessionId: id,
      index: renderIndex(this.history.context.experimentId, id, result.items),
      nextPage: result.nextPage,
    };
  }
  search(input: JsonObject): JsonObject {
    const results: JsonObject[] = [];
    const keyword = String(input.keyword ?? '').toLowerCase();
    for (const [sessionId, session] of this.sessions) {
      if (input.sessionId !== undefined && sessionId !== input.sessionId)
        continue;
      for (const entry of session.entries.values()) {
        if (entry.ref.type !== 'call' && !entry.data.source) continue;
        const data = row(entry);
        if (
          (input.binding !== undefined && data.bindingId !== input.binding) ||
          (input.status !== undefined && data.callStatus !== input.status) ||
          (input.source !== undefined && data.source !== input.source) ||
          (input.outcome !== undefined &&
            data.accepted !== (input.outcome === 'accepted'))
        )
          continue;
        if (typeof data.text === 'string') data.text = data.text.slice(0, 340);
        const preview: JsonObject = { sessionId, ...data };
        if (entry.data.source) {
          for (const key of Object.keys(preview))
            if (!['id', 'sessionId', 'source', 'text', 'links'].includes(key))
              delete preview[key];
        }
        if (keyword && !JSON.stringify(preview).toLowerCase().includes(keyword))
          continue;
        results.push(preview);
      }
    }
    return page(results, input);
  }
  private async contents(entry: Entry, input: JsonObject): Promise<JsonValue> {
    const { context, config } = this.history;
    const { ref } = entry;
    const budget = {
      remaining: Math.min(
        evidenceReadLimit,
        config.budget.evidenceBytes ?? Infinity,
        context.scope?.limits.evidenceBytes ?? Infinity,
      ),
    };
    if (input.view === 'diff') {
      const session = string(input.sessionId);
      const ids =
        ref.type === 'candidate'
          ? [entry.id]
          : entry.links
              .slice(Number(entry.data.inputCount))
              .filter((k) => k.startsWith('C'));
      if (!ids.length || config.evidenceView === 'training-summary')
        throw new Error('No visible candidate diff');
      const diffs: JsonValue[] = [];
      for (const id of ids) {
        const files: string[] = [];
        const diff = await candidatePatch(
          context,
          string(this.entry(session, id).ref.candidateRef),
          budget,
          files,
        );
        diffs.push({
          id,
          fileCount: files.length,
          files: files.slice(0, 64),
          diff: diff ?? null,
        });
      }
      return diffs;
    }
    if (ref.type === 'candidate') {
      const value = await context.readCandidate(string(ref.candidateRef));
      if (
        value.experimentId !== context.experimentId ||
        value.ref !== ref.candidateRef
      )
        throw new Error('Candidate ownership mismatch');
      return { ...value };
    }
    if (ref.type === 'measurement') {
      const value = await context.readMeasurement(string(ref.measurementRef));
      if (
        value.experimentId !== context.experimentId ||
        value.ref !== ref.measurementRef ||
        ![...this.attempts.values()].some(
          ({ attempt }) => attempt.receipt.callId === value.callId,
        )
      )
        throw new Error('Measurement ownership mismatch');
      const info = {
        ref: value.ref,
        callId: value.callId,
        status: value.status ?? null,
      };
      if (config.evidenceView === 'execution') return info;
      return {
        ...info,
        candidateRef: value.candidateRef ?? null,
        ...(await projectMeasurementTrainingFeedback(
          value,
          context.artifacts,
          budget.remaining,
          secretValues(),
        )),
      };
    }
    if (ref.type !== 'call') return row(entry);
    const key = attemptKey(ref);
    const source = this.attempts.get(key);
    if (!source) throw new Error('Call unavailable');
    if (input.view === 'materials' || input.material !== undefined) {
      const list = await this.materials.list(
        context.experimentId,
        source.owner,
      );
      const visible = list.materials.filter(
        (item) =>
          item.attemptId === key ||
          (item.attemptId === null && source.owner === ref.callId),
      );
      if (input.material === undefined)
        return page(
          visible.map((item) => ({
            material: item.ref,
            name: item.material.name,
          })),
          input,
        );
      const item = visible.find((item) => item.ref === input.material);
      if (!item) throw new Error('Material unavailable');
      return item.material.text;
    }
    const receipt = await expand(context, source.attempt.receipt);
    const summary: JsonObject = {
      ...row(entry),
      revisionRef: receipt.revisionRef ?? null,
      policyRevisionRef: receipt.policyRevisionRef ?? null,
      recoveredFrom: receipt.recoveredFrom ?? null,
    };
    if (
      config.evidenceView === 'training' &&
      receipt.contractId !== 'contract.agent'
    ) {
      summary.input = receipt.input ?? null;
      summary.output = receipt.output ?? null;
      summary.error = receipt.error ?? null;
    }
    return summary;
  }
  /** Record the exact publishers and artifact identities, independent of the local short IDs. */
  private async lineage(refs: JsonObject[]): Promise<JsonObject> {
    const { context, config } = this.history;
    if (config.evidenceView !== 'training') return {};
    const candidates = new Set<string>();
    const evaluations: JsonObject[] = [];
    for (const ref of refs) {
      if (ref.type === 'candidate') candidates.add(string(ref.candidateRef));
      if (ref.type !== 'measurement') continue;
      const key = string(ref.measurementRef);
      const publication = this.historyIndex.objects
        .get('measurements')
        ?.get(key);
      const owner = publication?.attemptId;
      const attempt =
        typeof owner === 'string'
          ? this.attempts.get(owner)?.attempt
          : undefined;
      const measurement = await context.readMeasurement(key);
      if (
        !attempt ||
        measurement.ref !== key ||
        measurement.experimentId !== context.experimentId ||
        measurement.callId !== attempt.receipt.callId ||
        (publication?.candidateRef &&
          publication.candidateRef !== measurement.candidateRef)
      )
        throw new Error('Measurement source cannot be verified');
      candidates.add(string(measurement.candidateRef));
      evaluations.push({
        measurementRef: key,
        candidateRef: measurement.candidateRef,
        evaluation: callReference(attempt.receipt),
      });
    }
    const versions: JsonObject[] = [];
    for (const candidateRef of candidates) {
      const candidate = await context.readCandidate(candidateRef);
      if (
        candidate.ref !== candidateRef ||
        candidate.experimentId !== context.experimentId
      )
        throw new Error('Candidate ownership mismatch');
      const owner = this.historyIndex.objects
        .get('candidates')
        ?.get(candidateRef)?.attemptId;
      const proposal =
        typeof owner === 'string'
          ? this.attempts.get(owner)?.attempt.receipt
          : undefined;
      versions.push({
        candidateRef,
        parentRef: candidate.parentRef,
        artifactRef: candidate.artifactRef,
        ...(proposal ? { proposal: callReference(proposal) } : {}),
      });
    }
    if (!versions.length) return {};
    // The evidence horizon moves only when visible measurements change. Stage checkpoints never advance it.
    let measuredThrough = 0;
    for (const session of this.sessions.values())
      for (const { ref } of session.entries.values()) {
        if (ref.type !== 'measurement') continue;
        const publication = this.historyIndex.objects
          .get('measurements')
          ?.get(string(ref.measurementRef));
        if (typeof publication?.seq === 'number')
          measuredThrough = Math.max(measuredThrough, publication.seq);
      }
    return { candidates: versions, evaluations, measuredThrough };
  }
  /** Offer later receipts only for an exact, authorized source and candidate. */
  rechecks(source: JsonObject): JsonObject[] {
    if (
      source.experimentId !== this.history.context.experimentId ||
      this.history.config.evidenceView !== 'training' ||
      typeof source.measuredThrough !== 'number' ||
      !Array.isArray(source.candidates)
    )
      return [];
    const candidates = new Set(
      source.candidates.map((c) => object(c).candidateRef),
    );
    const rows = new Map<string, JsonObject>();
    for (const [sessionId, session] of this.sessions) {
      for (const { ref, id } of session.entries.values()) {
        if (ref.type !== 'measurement') continue;
        const measurementRef = string(ref.measurementRef);
        const publication = this.historyIndex.objects
          .get('measurements')
          ?.get(measurementRef);
        if (
          !publication ||
          typeof publication.seq !== 'number' ||
          publication.seq <= source.measuredThrough ||
          !candidates.has(publication.candidateRef) ||
          typeof publication.attemptId !== 'string'
        )
          continue;
        const owner = this.attempts.get(publication.attemptId)?.attempt.receipt;
        if (!owner || sessionOf(owner) !== sessionId) continue;
        rows.set(measurementRef, {
          experimentId: source.experimentId,
          sessionId,
          id,
          candidateRef: publication.candidateRef,
          measurementRef,
          evaluation: callReference(owner),
        });
      }
    }
    return [...rows.values()];
  }
  async detail(input: JsonObject): Promise<MemoryMaterial> {
    const sessionId = string(input.sessionId),
      id = string(input.id);
    const entry = this.entry(sessionId, id);
    const { config, context } = this.history;
    const value = memoryProjection(
      await this.contents(entry, input),
      config.evidenceView,
    );
    const linked = entry.links.map((k) => this.entry(sessionId, k).ref);
    const source: JsonObject = {
      experimentId: context.experimentId,
      sessionId,
      reference: entry.ref,
      linked,
      ...(await this.lineage([entry.ref, ...linked])),
      snapshot: this.snapshots[sessionId]!,
    };
    if (entry.ref.type === 'call') {
      const record = this.attempts.get(attemptKey(entry.ref))!.attempt.receipt;
      source.revisionRef = record.revisionRef ?? null;
      source.policyRevisionRef = record.policyRevisionRef ?? null;
    }
    return {
      view: config.evidenceView,
      name: [sessionId, id, input.view ?? 'detail', input.material ?? '']
        .join(' ')
        .trim(),
      source,
      text: typeof value === 'string' ? value : JSON.stringify(value),
    };
  }
}
