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

import { randomUUID } from 'node:crypto';
import type {
  AgentTool,
  JsonObject,
  JsonValue,
  MemoryMaterial,
  Observation,
} from '../../contracts/index.js';
import {
  fields,
  nonempty,
  readObservation,
  stringList,
} from '../../shared/experience.js';
import {
  canonical,
  digest,
  json,
  object,
  string,
  strings,
} from '../../shared/json.js';
import {
  MemoryConflict,
  MemoryReads,
  removeExperience,
  writeExperience,
  type WriteReceipt,
} from '../services/experience-graph.js';
import { parseMemoryWrite } from '../services/experience-changes.js';
import {
  ExperienceLibrary,
  materialVisible,
} from '../storage/experience-library.js';
import { pageSize, searchExperiences } from '../storage/experience-search.js';
import { memoryTools, type MemoryRole } from './memory-tool-definitions.js';
import type {
  DeliveryMetrics,
  RuntimeTools,
} from '../services/agent-execution/runtime-tools.js';
import {
  redactToolFilePaths,
  type PublishToolFile,
} from '../services/agent-execution/tool-files.js';
import type { MemorySync } from '../services/memory-sync.js';
import type { MemoryMaterials } from './memory-materials.js';
import { materialText } from './memory-visibility.js';
import type { MemoryConfig } from './schema.js';

export interface LocalConflict {
  ref: string;
  message: string;
  input: JsonObject;
  taskId: string;
  existingId?: string;
  retriedBy?: string;
}
export interface MemoryWork {
  materials: MemoryMaterials;
  conflicts: Map<string, LocalConflict>;
  sync?: MemorySync;
  taskId: string;
  changes: JsonObject[];
  verify(ids: Iterable<string>): Promise<() => void>;
}
interface ToolOptions {
  role: MemoryRole;
  replayKey?: string;
  lib: ExperienceLibrary;
  config: Pick<MemoryConfig, 'evidenceView' | 'maxMaterialBytes'>;
  work?: MemoryWork;
  limit?: { max: number; stop: AbortController };
}
export class MemoryTools implements RuntimeTools {
  readonly project: 'task' | 'independent';
  readonly tools: AgentTool[];
  readonly deliveryMetrics?: DeliveryMetrics;
  readonly observations = new Map<
    string,
    {
      experienceId: string;
      topic: string;
      total: number;
      observation: Observation;
    }
  >();
  readonly evidenceReady = new Set<string>();
  private readonly queried = new Set<string>();
  private readonly queries: JsonObject[] = [];
  private readonly missing = new Set<string>();
  private readonly failedWrites = new Map<string, string>();
  // Only exact writes confirmed in a previous round of this stage can be replayed.
  private readonly writes = new Map<string, JsonObject>();
  private priorWrites = new Set<string>();
  private recommended?: string[];
  // Library refs resolve to immutable storage. Temporary originals live only for this review.
  private readonly materials = new Map<
    string,
    { callId: string; material: MemoryMaterial } | null
  >();
  private readonly readConflicts = new Set<string>();
  private readonly reads = new MemoryReads();
  calls = 0;
  get failedWrite(): string | undefined {
    return [...this.failedWrites.values()].join(' | ') || undefined;
  }
  constructor(private readonly options: ToolOptions) {
    this.project = options.role === 'consumer' ? 'task' : 'independent';
    this.tools = memoryTools(options.role);
    if (options.role === 'recommender')
      this.deliveryMetrics = {
        rounds: [],
        journalWrites: 0,
        journalBytes: 0,
        journalMs: 0,
      };
  }
  get replayKey(): string | undefined {
    return this.options.replayKey;
  }
  checkpoint(confirmed?: JsonObject): JsonObject | undefined {
    const { role } = this.options;
    if (role === 'recommender') {
      this.recommended = confirmed
        ? strings(confirmed.observationIds)
        : undefined;
      return this.recommendationReceipt(
        this.recommended ?? [...this.observations.keys()],
      );
    }
    if (role !== 'analyzer' && role !== 'organizer') return;
    const metadata = this.reviewReceipt();
    if (confirmed) return metadata;
    this.priorWrites = new Set(this.writes.keys());
    return {
      ...metadata,
      memoryWrites: [...this.writes].map(([key, receipt]) => ({
        key,
        receipt,
      })),
    };
  }
  private recommendationReceipt(ids: string[]): JsonObject {
    return {
      memoryQueries: structuredClone(this.queries),
      memoryReads: ids.map((id) => {
        const entry = this.observations.get(id);
        if (!entry) throw new Error('Missing recommendation read: ' + id);
        return { ...entry, observation: { ...entry.observation } };
      }),
    };
  }
  private reviewReceipt(): JsonObject | undefined {
    const { work, role } = this.options;
    if (!work || (role !== 'analyzer' && role !== 'organizer')) return;
    const { taskId } = work;
    return {
      memoryStage: {
        taskId,
        role,
        evidenceReady: [...this.evidenceReady],
        queried: [...this.queried],
        failedWrites: [...this.failedWrites].map(([target, reason]) => ({
          target,
          reason,
        })),
        changes: work.changes.filter((change) => change.taskId === taskId),
        conflicts: [...work.conflicts.values()]
          .filter(
            (conflict) => role === 'organizer' || conflict.taskId === taskId,
          )
          .map((entry) => ({ ...entry })),
      },
    };
  }
  receiptMetadata(
    bindingId: string,
    input: JsonObject,
  ): JsonObject | undefined {
    const review = this.reviewReceipt();
    if (review) return review;
    const { role } = this.options;
    if (role === 'recommender' && this.recommended)
      return this.recommendationReceipt(this.recommended);
    if (!this.queries.length || (!input.memory && bindingId !== '_recommender'))
      return;
    return { memoryQueries: structuredClone(this.queries) };
  }
  restoreReceipt(metadata: JsonObject): void {
    const { work, role } = this.options;
    if (role === 'recommender') {
      if (
        !Array.isArray(metadata.memoryQueries) ||
        !Array.isArray(metadata.memoryReads)
      )
        throw new Error('Missing recommendation read receipts.');
      this.queries.splice(
        0,
        this.queries.length,
        ...metadata.memoryQueries.map((entry) => object(entry)),
      );
      this.calls = this.queries.length;
      for (const item of metadata.memoryReads) {
        const { experienceId, topic, total, observation: raw } = object(item);
        const observation = readObservation(raw);
        if (
          typeof total !== 'number' ||
          !Number.isSafeInteger(total) ||
          total < 1
        )
          throw new Error('Invalid recommendation topic size.');
        this.observations.set(observation.id, {
          experienceId: string(experienceId),
          topic: string(topic),
          total,
          observation,
        });
        this.grant(observation);
      }
      // A sealed replay publishes these reads without another checkpoint.
      this.recommended = [...this.observations.keys()];
      return;
    }
    if (!work || (role !== 'analyzer' && role !== 'organizer')) return;
    const stage = object(metadata.memoryStage, 'saved stage tools');
    if (
      stage.taskId !== work.taskId ||
      stage.role !== role ||
      !Array.isArray(stage.changes) ||
      !Array.isArray(stage.conflicts)
    )
      throw new Error('Saved stage tools do not match the review.');
    for (const id of strings(stage.evidenceReady ?? []))
      this.evidenceReady.add(id);
    for (const id of strings(stage.queried)) this.queried.add(id);
    if (!Array.isArray(stage.failedWrites))
      throw new Error('Invalid saved Memory write failures.');
    for (const item of stage.failedWrites) {
      const { target, reason } = object(item);
      this.failedWrites.set(string(target), string(reason));
    }
    if (Array.isArray(metadata.memoryWrites))
      for (const item of metadata.memoryWrites) {
        const { key, receipt } = object(item);
        this.writes.set(string(key), object(receipt));
        this.priorWrites.add(string(key));
      }
    for (const raw of stage.changes) {
      const change = object(raw);
      if (change.taskId !== work.taskId)
        throw new Error('Saved change belongs to another review.');
      if (role === 'organizer') work.sync?.restoreResolution(change);
      work.changes.push(change);
    }
    if (role === 'organizer') work.conflicts.clear();
    for (const raw of stage.conflicts) {
      const entry = object(raw);
      const ref = string(entry.ref);
      work.conflicts.set(ref, {
        ref,
        taskId: string(entry.taskId),
        input: object(entry.input),
        message: string(entry.message),
        ...(typeof entry.existingId === 'string'
          ? { existingId: entry.existingId }
          : {}),
        ...(typeof entry.retriedBy === 'string'
          ? { retriedBy: entry.retriedBy }
          : {}),
      });
    }
  }
  handles(name: string): boolean {
    return this.tools.some((tool) => tool.name === name);
  }
  grant(observation: Pick<Observation, 'evidence'>): void {
    for (const ref of observation.evidence ?? []) this.materials.set(ref, null);
  }
  async execute(
    name: string,
    input: JsonObject,
    validate: (raw: unknown) => void,
    signal: AbortSignal,
    publish: PublishToolFile,
  ): Promise<JsonValue> {
    const { limit, role } = this.options;
    const query: JsonObject = { name, status: 'failed' };
    if (role === 'consumer' || role === 'recommender') this.queries.push(query);
    this.calls++;
    if (limit && this.calls > limit.max) {
      const error = new Error('Memory recommendation exceeded maxToolCalls.');
      limit.stop.abort(error);
      throw error;
    }
    signal.throwIfAborted();
    const writing = name === 'memory_write' || name === 'memory_remove';
    let pendingWrite: string | undefined;
    try {
      if (!this.handles(name)) throw new Error('Unauthorized Memory tool.');
      validate(input);
      // The trace owns raw tool payloads. Keep only lookup parameters here.
      if (role === 'consumer' || role === 'recommender') {
        const { ref: _ref, ...parameters } = input;
        query.input = parameters;
      }
      const key = writing ? digest({ name, input }) : undefined;
      if (key && this.priorWrites.has(key))
        return structuredClone(this.writes.get(key)!);
      // Use the same exact operation identity as the successful receipt.
      // A rejected input has no uncertain effect to confirm on a later turn.
      const result = await this.run(name, input, signal, publish, () => {
        pendingWrite = key;
      });
      query.status = 'succeeded';
      json(result);
      if (key) {
        this.failedWrites.delete(key);
        this.writes.set(key, structuredClone(object(result)));
      }
      return result;
    } catch (error) {
      if (
        error instanceof MemoryConflict &&
        this.options.work &&
        !(
          typeof input.conflictRef === 'string' &&
          this.options.work.sync?.conflicts.has(input.conflictRef)
        )
      ) {
        const work = this.options.work;
        const ref =
          typeof input.conflictRef === 'string'
            ? input.conflictRef
            : 'local-' + randomUUID();
        const previous = work.conflicts.get(ref);
        // A failed Organizer retry still belongs to the original Analyzer.
        const entry: LocalConflict = {
          ref,
          input,
          message: error.message,
          taskId: previous?.taskId ?? work.taskId,
          ...(previous ? { retriedBy: work.taskId } : {}),
          ...(error.existingId ? { existingId: error.existingId } : {}),
        };
        this.requireFreshRead(entry);
        work.conflicts.set(ref, entry);
        return {
          conflictRef: ref,
          error: error.message,
          ...(error.existingId ? { existingId: error.existingId } : {}),
        };
      }
      if (pendingWrite) {
        this.writes.delete(pendingWrite);
        this.failedWrites.set(
          pendingWrite,
          error instanceof Error ? error.message : String(error),
        );
      }
      throw error;
    }
  }
  private requireFreshRead(conflict: LocalConflict): void {
    for (const id of [conflict.existingId, conflict.input.id])
      if (typeof id === 'string') {
        this.reads.forget([id]);
        this.missing.delete(id);
      }
  }
  private async run(
    name: string,
    input: JsonObject,
    signal: AbortSignal,
    publish: PublishToolFile,
    beginWrite: () => void,
  ): Promise<unknown> {
    const { lib, config, work, role } = this.options;
    if (name === 'memory_search') {
      const page = Number(input.page ?? 1);
      if (page > Math.floor(Number.MAX_SAFE_INTEGER / pageSize)) return [];
      return (
        lib.read((db) =>
          searchExperiences(
            db,
            typeof input.query === 'string' ? input.query : undefined,
            (page - 1) * pageSize,
          ).items.map(({ id, topic, summary }) => ({ id, topic, summary })),
        ) ?? []
      );
    }
    if (name === 'memory_read') {
      if ('origin' in input || 'callId' in input) {
        fields(input, ['origin', 'callId']);
        if (!work) throw new Error('Experiment browsing is restricted.');
        const callId = string(input.callId);
        const { materials, ...catalog } = await work.materials.list(
          string(input.origin),
          callId,
        );
        const entries = materials.map(({ attemptId, ref, material }) => {
          const bytes = Buffer.byteLength(material.text);
          return {
            attemptId,
            ref,
            name: material.name,
            bytes,
            readOnly:
              bytes > config.maxMaterialBytes ||
              Buffer.byteLength(canonical(material)) > config.maxMaterialBytes,
          };
        });
        signal.throwIfAborted();
        this.queried.add(callId);
        // Empty views have nothing to open. Otherwise wait for a successful copy.
        if (!materials.length) this.evidenceReady.add(callId);
        for (const { ref, material } of materials)
          this.materials.set(ref, { callId, material });
        return { ...catalog, materials: entries };
      }
      if ('conflictRef' in input) {
        fields(input, ['conflictRef']);
        const ref = string(input.conflictRef);
        const shared = work?.sync?.conflicts.get(ref);
        const conflict = shared ?? work?.conflicts.get(ref);
        if (!conflict || role !== 'organizer')
          throw new Error('Unknown Memory conflict.');
        this.readConflicts.add(ref);
        const local = work?.conflicts.get(ref);
        if (local) this.requireFreshRead(local);
        if (shared)
          for (const item of [
            ...shared.local,
            ...shared.remote,
            ...shared.base,
          ])
            if (item.kind === 'observation') this.grant(item.value);
        return conflict;
      }
      const batch = 'ids' in input;
      fields(input, batch ? ['ids'] : ['id']);
      const ids = batch
        ? stringList(input.ids, 'ids')
        : [nonempty(input.id, 'id')];
      if (ids.length < 1 || ids.length > 5 || new Set(ids).size !== ids.length)
        throw new Error('Read one to five distinct experience IDs.');
      const results =
        lib.read((db) =>
          ids.map((id) => lib.detail(db, id, config.evidenceView)),
        ) ?? [];
      const entries = ids.map((id, index) => {
        const item = results[index];
        if (!item) {
          this.reads.forget([id]);
          this.missing.add(id);
          return { id, notFound: true };
        }
        this.missing.delete(id);
        for (const [ref, label] of Object.entries(item.materialNames))
          item.materialNames[ref] = materialText(label);
        this.reads.remember(item);
        for (const observation of item.observations) {
          this.grant(observation);
          this.observations.set(observation.id, {
            experienceId: item.id,
            topic: item.topic,
            total: item.observations.length,
            observation,
          });
        }
        return item;
      });
      return batch ? entries : entries[0];
    }
    if (name === 'material_path') {
      const ref = string(input.ref);
      const material = this.material(ref);
      const source = this.materials.get(ref);
      const text = source ? material.text : materialText(material.text);
      const path = await publish(ref, text);
      if (source) this.evidenceReady.add(source.callId);
      return {
        ref,
        name: materialText(material.name),
        bytes: Buffer.byteLength(text),
        path,
      };
    }
    if (!work) throw new Error('Memory is read-only.');
    const { conflictRef, resolution, ...raw } = input;
    const ref = typeof conflictRef === 'string' ? conflictRef : undefined;
    const local = ref ? work.conflicts.get(ref) : undefined;
    if (ref && !local && !work.sync?.conflicts.has(ref))
      throw new Error('Invalid conflictRef.');
    if (local && role !== 'organizer' && local.taskId !== work.taskId)
      throw new Error('Conflict belongs to another task.');
    if (ref && role === 'organizer' && !this.readConflicts.has(ref))
      throw new Error('Read the conflict first.');
    if (ref && work.sync?.conflicts.has(ref)) {
      if (
        role !== 'organizer' ||
        (resolution !== 'local' && resolution !== 'remote') ||
        Object.keys(raw).length
      )
        throw new Error(
          'Confirm a shared conflict with resolution local or remote.',
        );
      beginWrite();
      work.sync.resolve(ref, resolution);
      work.changes.push({ taskId: work.taskId, conflictRef: ref, resolution });
      return { resolved: ref };
    }
    if (local) {
      const id = local.existingId ?? local.input.id;
      if (typeof id !== 'string')
        throw new Error('A conflict must identify a topic.');
      if (!this.missing.has(id)) this.reads.get(id);
      if (resolution === 'local') {
        if (Object.keys(raw).length)
          throw new Error('Confirm or edit separately.');
        work.conflicts.delete(local.ref);
        return { resolved: local.ref };
      }
      if (local.retriedBy === work.taskId)
        throw new Error(
          'This conflict already had one retry. Leave it for the Organizer.',
        );
      if (raw.id !== id && raw.id !== local.input.id)
        throw new Error('Retry only the conflicting topic.');
      if (raw.id === undefined) throw new Error('Retry by existing topic ID.');
    }
    if (resolution !== undefined)
      throw new Error('Resolution requires a matching conflict.');
    // The graph invokes this guard after validating reads, changes and
    // conflicts, immediately before persisting the transaction.
    const commitGuard = async () => {
      const verify = await work.verify(this.queried);
      signal.throwIfAborted();
      return () => {
        verify();
        beginWrite();
      };
    };
    let receipt: WriteReceipt;
    if (name === 'memory_remove') {
      const id = string(raw.id);
      removeExperience(lib, this.reads, id, await commitGuard());
      receipt = { id, changed: true, observationIds: [] };
    } else {
      const write = parseMemoryWrite(raw, role === 'organizer');
      const content = JSON.stringify(write);
      if (redactToolFilePaths(content) !== content)
        throw new Error(
          'Cite the evidence ref instead of a temporary material path.',
        );
      const attach = (ref: string): string => {
        const material = this.material(ref);
        if (this.materials.get(ref) === null) return ref;
        if (role !== 'analyzer')
          throw new Error('Only Analyzer can save new experiment materials.');
        if (Buffer.byteLength(canonical(material)) > config.maxMaterialBytes)
          throw new Error('Material exceeds evidence.maxMaterialBytes: ' + ref);
        return lib.saveMaterial(material, config.maxMaterialBytes);
      };
      for (const change of write.changes) {
        if (change.op === 'add_observation' && change.observation.evidence)
          change.observation.evidence = change.observation.evidence.map(attach);
        if (change.op === 'update_observation' && change.addEvidence)
          change.addEvidence = change.addEvidence.map(attach);
      }
      receipt = writeExperience(lib, this.reads, write, await commitGuard());
    }
    if (ref) work.conflicts.delete(ref);
    const entry = { ...receipt, taskId: work.taskId, tool: name };
    if (receipt.changed) work.changes.push(entry);
    return receipt;
  }
  private material(ref: string): MemoryMaterial {
    if (!this.materials.has(ref))
      throw new Error(
        'Material is restricted. Read the finding or assigned call first.',
      );
    const { config, lib } = this.options;
    const value = this.materials.get(ref)?.material ?? lib.material(ref);
    if (!materialVisible(config.evidenceView, value))
      throw new Error('Material is restricted by evidence.view.');
    return value;
  }
}
