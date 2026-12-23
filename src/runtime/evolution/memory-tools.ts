import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type {
  AgentTool,
  Experience,
  JsonObject,
  JsonValue,
  MemoryMaterial,
  Observation,
} from '../../contracts/index.js';
import { fields, nonempty, stringList } from '../../shared/experience.js';
import { canonical, json, object, string, strings } from '../../shared/json.js';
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
import type { RuntimeTools } from '../services/agent-execution/runtime-tools.js';
import type { MemorySync } from '../services/memory-sync.js';
import type { MemoryMaterials } from './memory-materials.js';
import type { MemoryConfig } from './schema.js';

async function grep(
  text: string,
  pattern: string,
  signal: AbortSignal,
): Promise<JsonObject> {
  const cap = 100;
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(
      'rg',
      [
        '--no-config',
        '--text',
        '--line-number',
        '--no-heading',
        '--color=never',
        '--max-count',
        String(cap + 1),
        '--',
        pattern,
        '-',
      ],
      {
        encoding: 'utf8',
        timeout: 10000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        signal,
      },
      (error, out) => {
        if (!error || error.code === 1) return resolve(out);
        reject(
          signal.aborted
            ? signal.reason
            : new Error(
                error.code === 'ENOENT'
                  ? 'material_grep requires ripgrep (rg).'
                  : 'Unable to search material. Check the pattern or narrow the match.',
              ),
        );
      },
    );
    child.stdin?.on('error', (err: NodeJS.ErrnoException) => {
      // At --max-count rg stops reading. Windows reports EOF for the pending
      // write, Unix reports EPIPE. The exit status still decides search errors.
      if (err.code !== 'EPIPE' && err.code !== 'EOF') reject(err);
    });
    child.stdin?.end(text);
  });
  const lines = output.split(/\r?\n/).filter(Boolean);
  return {
    matches: lines.slice(0, cap).map((line) => {
      const n = line.indexOf(':');
      return { line: Number(line.slice(0, n)), text: line.slice(n + 1) };
    }),
    truncated: lines.length > cap,
  };
}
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
  config: MemoryConfig;
  work?: MemoryWork;
  limit?: { max: number; stop: AbortController };
}
export class MemoryTools implements RuntimeTools {
  readonly tools: AgentTool[];
  readonly observations = new Map<
    string,
    { experience: Experience; observation: Observation }
  >();
  readonly queried = new Set<string>();
  private readonly queries: JsonObject[] = [];
  private readonly missing = new Set<string>();
  private readonly failedWrites = new Map<string, string>();
  private readonly materials = new Set<string>();
  private readonly readConflicts = new Set<string>();
  private readonly reads = new MemoryReads();
  calls = 0;
  get failedWrite(): string | undefined {
    return this.failedWrites.values().next().value;
  }
  constructor(private readonly options: ToolOptions) {
    this.tools = memoryTools(options.role);
  }
  get replayKey(): string | undefined {
    return this.options.replayKey;
  }
  receiptMetadata(
    bindingId: string,
    input: JsonObject,
  ): JsonObject | undefined {
    const { work, role } = this.options;
    if (work && (role === 'analyzer' || role === 'organizer')) {
      const { taskId } = work;
      return {
        memoryStage: {
          taskId,
          role,
          queried: [...this.queried],
          failedWrite: this.failedWrite ?? null,
          changes: work.changes.filter((change) => change.taskId === taskId),
          conflicts: [...work.conflicts.values()]
            .filter(
              (conflict) => role === 'organizer' || conflict.taskId === taskId,
            )
            .map((entry) => ({ ...entry })),
        },
      };
    }
    if (!this.queries.length || (!input.memory && bindingId !== '_recommender'))
      return;
    return { memoryQueries: structuredClone(this.queries) };
  }
  restoreReceipt(metadata: JsonObject): void {
    const { work, role } = this.options;
    if (!work || (role !== 'analyzer' && role !== 'organizer')) return;
    const stage = object(metadata.memoryStage, 'saved stage tools');
    if (
      stage.taskId !== work.taskId ||
      stage.role !== role ||
      !Array.isArray(stage.changes) ||
      !Array.isArray(stage.conflicts)
    )
      throw new Error('Saved stage tools do not match the review.');
    for (const id of strings(stage.queried)) this.queried.add(id);
    if (stage.failedWrite !== null)
      this.failedWrites.set('replay', string(stage.failedWrite));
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
    for (const ref of observation.evidence ?? []) this.materials.add(ref);
  }
  async execute(
    name: string,
    input: JsonObject,
    validate: (raw: unknown) => void,
    signal: AbortSignal,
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
    const target = String(
      input?.conflictRef ?? input?.id ?? input?.topic ?? name,
    );
    try {
      if (!this.handles(name)) throw new Error('Unauthorized Memory tool.');
      validate(input);
      // The trace owns raw tool payloads. Keep only lookup parameters here.
      if (role === 'consumer' || role === 'recommender') {
        const { ref: _ref, ...parameters } = input;
        query.input = parameters;
      }
      const result = await this.run(name, input, signal);
      query.status = 'succeeded';
      json(result);
      if (writing) this.failedWrites.delete(target);
      return result;
    } catch (error) {
      if (
        error instanceof MemoryConflict &&
        this.options.work &&
        !this.options.work.sync?.conflicts.has(target)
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
      if (writing)
        this.failedWrites.set(
          target,
          error instanceof Error ? error.message : String(error),
        );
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
        const catalog = await work.materials.list(string(input.origin), callId);
        this.queried.add(callId);
        for (const entry of catalog.materials as JsonObject[])
          this.materials.add(string(entry.ref));
        return catalog;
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
        this.reads.remember(item);
        for (const observation of item.observations) {
          this.grant(observation);
          this.observations.set(observation.id, {
            experience: item,
            observation,
          });
        }
        return item;
      });
      return batch ? entries : entries[0];
    }
    if (name === 'material_read' || name === 'material_grep') {
      const material = this.material(string(input.ref));
      if (name === 'material_grep')
        return grep(material.text, string(input.pattern), signal);
      const lines = material.text.split('\n');
      const start = Number(input.offset ?? 1);
      const selected = lines.slice(
        start - 1,
        start - 1 + Number(input.limit ?? lines.length),
      );
      return {
        name: material.name,
        offset: start,
        totalLines: lines.length,
        text: selected.join('\n'),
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
    let receipt: WriteReceipt;
    if (name === 'memory_remove') {
      const id = string(raw.id);
      const verify = await work.verify(this.queried);
      signal.throwIfAborted();
      removeExperience(lib, this.reads, id, verify);
      receipt = { id, changed: true, observationIds: [] };
    } else {
      const write = parseMemoryWrite(raw, role === 'organizer');
      const attach = (ref: string): string => {
        const material = this.material(ref);
        if (!work.materials.temporary.has(ref)) return ref;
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
      const verify = await work.verify(this.queried);
      signal.throwIfAborted();
      receipt = writeExperience(lib, this.reads, write, verify);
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
    const { config, lib, work } = this.options;
    const value =
      work?.materials.temporary.get(ref)?.material ?? lib.material(ref);
    if (!materialVisible(config.evidenceView, value))
      throw new Error('Material is restricted by evidence.view.');
    return value;
  }
}
