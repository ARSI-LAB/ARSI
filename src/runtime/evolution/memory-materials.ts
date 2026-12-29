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
  RuntimeContext,
  RuntimeEvolutionEvidenceView,
} from '../../contracts/index.js';
import { digest, object, string } from '../../shared/json.js';
import { secretValues } from '../../shared/secrets.js';
import { readAgentTrace } from '../storage/agent-records.js';
import { bodyKeys, candidateLinks } from '../storage/history.js';
import { projectEvidenceFiles } from '../services/facts/evidence-files.js';
import {
  evidenceReadLimit,
  projectMeasurementTrainingFeedback,
} from '../services/facts/evidence.js';
import { measuredEnvironment, memoryProjection } from './memory-visibility.js';
import {
  containsFeedback,
  materialVisible,
} from '../storage/experience-library.js';
import { candidatePatch } from './candidate-evidence.js';
import { asObject } from './evidence-window.js';
import {
  memoryInputRefs,
  type MemoryAttempt,
  type MemorySelection,
  type MemorySource,
} from './memory-history.js';
import type { MemoryConfig } from './schema.js';

export async function expand(
  ctx: RuntimeContext,
  record: JsonObject,
): Promise<JsonObject> {
  const result = { ...record };
  for (const field of bodyKeys) {
    const ref = record[field + 'Ref'];
    if (typeof ref === 'string')
      result[field] = await ctx.artifacts.readJson(ref);
  }
  return result;
}
const activityFields: Record<string, string[]> = {
  'run.started': ['backend', 'parentRunId'],
  'run.linked': ['parentRunId'],
  'session.started': ['model', 'version'],
  'tool.started': ['toolCallId', 'name'],
  'tool.completed': ['toolCallId', 'name', 'status', 'durationMs'],
  'subagent.activity': ['activity', 'childRunId'],
  'run.finished': ['status'],
};
// Keep the tool timeline without mixed task, model or tool payloads that may contain feedback.
function activity(row: JsonObject): JsonObject | undefined {
  const { sequence, round, runId, recordedAt } = row;
  const event = object(row.event);
  const fields = activityFields[string(event.type)];
  if (!fields) return;
  const detail: JsonObject = { type: event.type };
  for (const key of fields)
    if (typeof event[key] !== 'object' && event[key] !== undefined)
      detail[key] = event[key];
  return {
    sequence,
    round,
    runId,
    recordedAt,
    type: event.type,
    event: detail,
  };
}
function trace(lines: string, execution: boolean): JsonValue[] {
  const result: JsonValue[] = [];
  const tools = new Map<string, JsonObject>();
  for (const line of lines.split('\n').filter(Boolean)) {
    const raw = object(JSON.parse(line));
    const row = execution ? activity(raw) : raw;
    if (!row) continue;
    const event = object(row.event);
    if (
      event.type === 'message.appended' ||
      (event.type === 'message.completed' && event.role !== 'assistant')
    )
      continue;
    const key = JSON.stringify([row.round, row.runId, event.toolCallId]);
    if (event.type === 'tool.started') tools.set(key, row);
    if (event.type === 'tool.completed' && tools.has(key)) {
      const start = tools.get(key)!;
      start.completion = row;
      tools.delete(key);
    } else result.push(row);
  }
  return result;
}

interface Catalog {
  entries: CatalogEntry[];
  add(
    name: string,
    role: RuntimeEvolutionEvidenceView,
    value: JsonValue,
    position?: number,
  ): void;
}
async function measurementMaterials(
  context: RuntimeContext,
  config: MemoryConfig,
  ref: string,
  owner: string,
  projectionBudget: { remaining: number },
  { entries, add }: Catalog,
): Promise<void> {
  const m = await context.readMeasurement(ref);
  context.signal.throwIfAborted();
  if (
    m.experimentId !== context.experimentId ||
    m.ref !== ref ||
    m.callId !== owner
  )
    throw new Error('Measurement ownership mismatch.');
  const { artifacts } = context;
  const info = {
    measurementRef: ref,
    candidateRef: m.candidateRef ?? null,
    status: m.status ?? null,
    coverage: m.coverage ?? null,
    startedAt: m.startedAt ?? null,
    finishedAt: m.finishedAt ?? null,
  };
  if (config.evidenceView !== 'execution') {
    const feedback = await projectMeasurementTrainingFeedback(
      m,
      artifacts,
      projectionBudget.remaining,
      secretValues(),
    );
    // A minimal omission report can exceed a tiny budget on its own. Keep
    // diagnostics, without charging them against any remaining execution files.
    const bytes = Buffer.byteLength(JSON.stringify(feedback));
    if (bytes <= projectionBudget.remaining)
      projectionBudget.remaining -= bytes;
    add('measurement ' + ref, 'training-summary', { ...info, ...feedback });
  }
  if (config.evidenceView === 'training-summary') return;
  add('measurement status ' + ref, 'execution', info);
  const environment = await measuredEnvironment(context, m);
  for (const [key, value] of Object.entries(environment))
    add(key + ' ' + ref, 'execution', value);
  if (typeof m.diagnosticsRef === 'string') {
    const diagnostics = await artifacts.readJson(m.diagnosticsRef);
    const report = asObject(diagnostics);
    if (report.access !== 'private' && report.visibility !== 'private') {
      const phase = String(report.phase ?? report.stage ?? '');
      const execution =
        /^(startup|compile|build|launch|runtime|execution|shutdown|cleanup)$/i.test(
          phase,
        );
      add(
        'diagnostics ' + ref,
        execution ? 'execution' : 'training',
        diagnostics,
      );
    }
  }
  if (typeof m.evidenceIndexRef === 'string') {
    // Keep the index before its files while releasing each intermediate projection.
    const indexPosition = entries.length;
    const evidence = await projectEvidenceFiles({
      measurements: [m],
      artifacts,
      signal: context.signal,
      view: 'execution',
      projectionBudget,
      onFile: (path, content) => add(ref + ' ' + path, 'execution', content),
    });
    const omitted =
      Array.isArray(evidence.measurements) &&
      evidence.measurements.some((row) => {
        const entries = object(row).entries;
        return (
          Array.isArray(entries) &&
          entries.some((entry) => object(entry).truncated === true)
        );
      });
    add(
      'execution evidence index ' +
        ref +
        (omitted ? ' (files omitted by evidence budget)' : ''),
      'execution',
      evidence.measurements,
      indexPosition,
    );
  }
}

async function attemptMaterials(
  ctx: RuntimeContext,
  config: MemoryConfig,
  attempt: MemoryAttempt,
  projectionBudget: { remaining: number },
  catalog: Catalog,
): Promise<void> {
  const { add } = catalog;
  const { key, receipt, objects, retryOf } = attempt;
  const measurements = new Set<string>(),
    candidates = new Set<string>();
  for (const publication of objects) {
    if (publication.collection === 'measurements')
      measurements.add(string(publication.ref));
    if (publication.collection === 'candidates')
      candidates.add(string(publication.ref));
  }
  if (config.evidenceView !== 'training-summary') {
    const record = await expand(ctx, receipt);
    const { input, output, status, bindingId, callId, contractId } = record;
    const result = asObject(output);
    const statusRecord = {
      callId,
      bindingId,
      attemptId: key,
      retryOf,
      status,
      startedAt: record.startedAt ?? null,
      finishedAt: record.finishedAt ?? null,
      inputRefs: memoryInputRefs(input),
      outputRefs: candidateLinks(output),
      candidateRefs: [...candidates],
      measurementRefs: [...measurements],
    };
    add('execution status', 'execution', statusRecord);
    if (config.evidenceView === 'training')
      add('call receipt', 'training', {
        ...statusRecord,
        input: input ?? null,
        output: output ?? null,
        error: record.error ?? null,
      });
    else if (record.error !== undefined)
      add('execution failure', 'execution', record.error);
    if (String(contractId).startsWith('contract.selector')) {
      const { selectedCandidateRef, accepted, decisionRef } = result;
      add('selection', 'training', {
        selectedCandidateRef:
          selectedCandidateRef ?? result.candidateRef ?? null,
        accepted: accepted ?? null,
        decisionRef: decisionRef ?? null,
      });
    }
    for (const ref of candidates) {
      const diff = await candidatePatch(ctx, ref, projectionBudget);
      if (diff !== undefined) add('candidate diff ' + ref, 'execution', diff);
    }
    if (attempt.trace) {
      try {
        const budget = {
          remaining: projectionBudget.remaining,
          truncated: false,
          resolvePayloads: config.evidenceView !== 'execution',
        };
        const lines = await readAgentTrace(attempt.trace, budget, ctx.signal);
        projectionBudget.remaining = budget.remaining;
        if (budget.truncated)
          add('trace availability', 'execution', { status: 'truncated' });
        const rows = trace(lines, config.evidenceView === 'execution');
        if (rows.length) add('Agent trace', config.evidenceView, rows);
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'ENOENT'
          )
        )
          throw error;
        add('trace availability', 'execution', { status: 'missing' });
      }
    }
    for (const field of [
      'stdoutRef',
      'stderrRef',
      'logRef',
      'diagnosticsRef',
      'decisionRef',
    ]) {
      const ref = result[field] ?? record[field];
      if (typeof ref !== 'string' || !ref.startsWith('artifact:')) continue;
      const data = await ctx.artifacts.readJson(ref);
      if (
        asObject(data).access === 'private' ||
        asObject(data).visibility === 'private'
      )
        continue;
      add(
        field.slice(0, -3),
        field === 'decisionRef' || field === 'diagnosticsRef'
          ? 'training'
          : 'execution',
        data,
      );
    }
  }
  for (const ref of measurements)
    await measurementMaterials(
      ctx,
      config,
      ref,
      string(receipt.callId),
      projectionBudget,
      catalog,
    );
}

function links(source: MemorySource): Set<string> {
  const refs = new Set<string>();
  for (const value of [source.summary.inputRefs, source.summary.outputRefs]) {
    for (const ref of Object.values(asObject(value)))
      for (const key of Array.isArray(ref) ? ref : [ref])
        if (typeof key === 'string') refs.add(key);
  }
  return refs;
}

interface CatalogEntry {
  attemptId: string | null;
  ref: string;
  material: MemoryMaterial;
}

interface MaterialList {
  origin: string;
  callId: string;
  related: string[];
  materials: CatalogEntry[];
}

/** A batch owns the selection and shares work only while a call is being read. */
export class MemoryMaterials {
  private readonly pending = new Map<string, Promise<MaterialList>>();

  constructor(
    private readonly context: RuntimeContext,
    private readonly config: MemoryConfig,
    private readonly selected: MemorySelection,
  ) {}
  async list(origin: string, callId: string): Promise<MaterialList> {
    const source = this.selected.get(callId);
    if (origin !== this.context.experimentId || !source)
      throw new Error('Call is outside this Memory batch.');
    this.context.signal.throwIfAborted();
    let request = this.pending.get(callId);
    if (!request) {
      request = this.load(origin, callId, source).finally(() => {
        this.pending.delete(callId);
      });
      this.pending.set(callId, request);
    }
    const result = await request;
    this.context.signal.throwIfAborted();
    // Strings are immutable. Only the small mutable containers need copying.
    return {
      ...result,
      related: [...result.related],
      materials: result.materials.map((entry) => ({
        ...entry,
        material: { ...entry.material },
      })),
    };
  }

  private async load(
    origin: string,
    callId: string,
    source: MemorySource,
  ): Promise<MaterialList> {
    const materials: CatalogEntry[] = [];
    const projectionBudget = {
      remaining: Math.min(
        evidenceReadLimit,
        this.config.budget.evidenceBytes ?? Infinity,
        this.context.scope?.limits.evidenceBytes ?? Infinity,
      ),
    };
    const catalog = (attemptId: string | null): Catalog => ({
      entries: materials,
      add: (name, view, value, position = materials.length) => {
        this.context.signal.throwIfAborted();
        const clean = memoryProjection(value, 'training');
        const text =
          typeof clean === 'string' ? clean : JSON.stringify(clean, null, 2);
        const material: MemoryMaterial = {
          name: string(memoryProjection(name, 'training')),
          view:
            view === 'execution' && containsFeedback(text) ? 'training' : view,
          text,
        };
        if (!materialVisible(this.config.evidenceView, material)) return;
        const ref =
          'temporary-' + digest({ origin, callId, attemptId, material });
        materials.splice(position, 0, { attemptId, ref, material });
      },
    });
    for (const attempt of source.attempts) {
      this.context.signal.throwIfAborted();
      await attemptMaterials(
        this.context,
        this.config,
        attempt,
        projectionBudget,
        catalog(attempt.key),
      );
    }
    // SDK stores can expose a call-owned measurement without identifying its retry.
    for (const [ref, owner] of source.callMeasurements) {
      this.context.signal.throwIfAborted();
      await measurementMaterials(
        this.context,
        this.config,
        ref,
        owner,
        projectionBudget,
        catalog(null),
      );
    }
    const refs = links(source);
    const related = [...this.selected.values()]
      .filter(
        (entry) =>
          entry !== source && [...links(entry)].some((ref) => refs.has(ref)),
      )
      .map((entry) => entry.callId);
    return { origin, callId, related, materials };
  }
}
