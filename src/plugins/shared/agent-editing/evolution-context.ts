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
  RuntimeContext,
} from '../../../contracts/index.js';
import {
  runtimeEvolutionEvidenceViews,
  type RuntimeEvolutionEvidenceView,
} from '../../../contracts/runtime-evolution.js';
import {
  canonical,
  digest,
  object,
  string,
  strings,
} from '../../../shared/json.js';
import { prepareDocumentPreviews } from './document-previews.js';
import { agentInputPath, type ReadOnlyEditContext } from './index.js';

type EvolutionEditContext = ReadOnlyEditContext & {
  input: {
    evidenceIndex: string;
    evidenceView: RuntimeEvolutionEvidenceView | null;
  };
};

export function evolutionTaskVariables(
  goal: string,
  { input }: EvolutionEditContext,
): {
  goal: string;
  inputPath: string;
  evidenceView: string;
  evidenceIndexPath: string;
} {
  return {
    goal,
    inputPath: agentInputPath,
    evidenceView: input.evidenceView ?? 'unavailable',
    evidenceIndexPath: input.evidenceIndex,
  };
}

export async function evolutionContext(
  kind: 'memory' | 'reflection',
  evidenceRefs: string[],
  context: RuntimeContext,
): Promise<EvolutionEditContext> {
  const indexPath = 'context/evolution/index.json';
  const files: Record<string, string> = {};
  const indexes: JsonObject[] = [];
  const sources: JsonObject[] = [];
  const training = new Map<string, TrainingAccess>();
  const limit = context.scope?.limits.evidenceBytes ?? Infinity;
  let evidenceView: RuntimeEvolutionEvidenceView | null = null;
  let bytes = 0;
  for (const ref of evidenceRefs) {
    const snapshot = await context.facts.read('evidence-views', ref);
    const view = runtimeEvolutionEvidenceViews.find(
      (v) => v === snapshot.evidenceView,
    );
    const pinned = /^evidence-[a-f0-9]{64}$/.test(ref);
    if (
      (pinned &&
        (ref !== 'evidence-' + digest(snapshot) ||
          (context.scope !== undefined &&
            snapshot.boundaryId !== context.scope.id))) ||
      snapshot.experimentId !== context.experimentId ||
      snapshot.view !== 'evolution-observations/v1' ||
      snapshot.moduleKind !== kind ||
      view === undefined ||
      (evidenceView !== null && view !== evidenceView)
    )
      throw new Error(`${kind} evidence snapshot ownership or format mismatch`);
    evidenceView = view;
    if (
      kind === 'reflection' &&
      view !== 'execution' &&
      snapshot.trainingItems &&
      pinned
    ) {
      const items = object(snapshot.trainingItems);
      const groups = object(snapshot.trainingBindings ?? {});
      for (const measurement of strings(snapshot.measurementRefs)) {
        if (Object.hasOwn(items, measurement))
          training.set(measurement, {
            items: new Set(strings(items[measurement])),
            snapshot: ref,
            binding: groups[measurement],
          });
      }
    }
    for (const [path, content] of Object.entries(object(snapshot.files))) {
      if (!path.startsWith('context/evolution/') || typeof content !== 'string')
        throw new Error('Invalid runtime evolution evidence file');
      if (Object.hasOwn(files, path))
        throw new Error('Duplicate runtime evolution evidence file');
      if (path === indexPath) {
        // Only the persisted, byte-bounded index is authorized for this project.
        try {
          indexes.push({ ref, ...object(JSON.parse(content)) });
        } catch {
          indexes.push({ ref, truncated: true });
        }
        continue;
      }
      bytes += Buffer.byteLength(content);
      if (bytes > limit)
        throw new Error(
          'Runtime evolution evidence files exceed evidenceBytes',
        );
      files[path] = content;
    }
    if (Array.isArray(snapshot.sources))
      for (const source of snapshot.sources) sources.push(object(source));
  }
  const index = canonical({ indexes, previews: [] });
  const omitted = canonical({ truncated: true });
  files[indexPath] =
    bytes + Buffer.byteLength(index) <= limit
      ? index
      : bytes + Buffer.byteLength(omitted) <= limit
        ? omitted
        : '';
  const previews = await prepareDocumentPreviews({
    sources,
    files,
    artifacts: context.artifacts,
    signal: context.signal,
    maxBytes: context.scope?.limits.evidenceBytes,
  });
  if (previews.length) {
    const available =
      limit -
      Object.entries(files).reduce(
        (sum, [path, content]) =>
          path === indexPath ? sum : sum + Buffer.byteLength(content),
        0,
      );
    const full = canonical({ indexes, previews });
    if (Buffer.byteLength(full) <= available) files[indexPath] = full;
    else if (Buffer.byteLength(omitted) <= available)
      files[indexPath] = omitted;
  }
  return {
    files,
    evidence: { indexPath, views: evidenceRefs.length },
    ...(training.size ? { query: trainingQuery(context, training) } : {}),
    input: { evidenceIndex: indexPath, evidenceView },
  };
}

interface TrainingAccess {
  items: ReadonlySet<string>;
  snapshot: string;
  binding: JsonValue | undefined;
}

// Read each side through the regular focused projection. Never use a batch
// average, an implicit baseline or a truncated item as a proxy for a score.
function focusedScore(view: JsonValue, ref: string, itemId: string) {
  const rows = object(view).measurements;
  const row = Array.isArray(rows) && rows.length === 1 ? object(rows[0]) : {};
  const item =
    Array.isArray(row.items) && row.items.length === 1
      ? object(row.items[0])
      : {};
  const score = object(object(item.metrics ?? {}).score ?? {});
  const value = object(score.value ?? {}).value;
  if (
    row.measurementRef !== ref ||
    row.status !== 'succeeded' ||
    item.id !== itemId ||
    item.status !== 'succeeded' ||
    score.status !== 'available' ||
    typeof score.definitionRef !== 'string' ||
    typeof value !== 'number'
  )
    throw new Error('Missing comparable training item score');
  return {
    measurementRef: ref,
    score: value,
    definitionRef: score.definitionRef,
  };
}

/** Focus a single immutable training item without granting a live experiment query. */
function trainingQuery(
  context: RuntimeContext,
  training: ReadonlyMap<string, TrainingAccess>,
): NonNullable<ReadOnlyEditContext['query']> {
  return {
    tool: {
      name: 'evidence_read',
      description:
        'Inspect a training item from this Reflection snapshot. Use a measurementRef and itemId from context/evolution/training-summary.json. Supply compareTo with another measurementRef in this snapshot for a paired score on the same item across rounds.',
      inputSchema: {
        type: 'object',
        properties: {
          measurementRef: { type: 'string', minLength: 1 },
          itemId: { type: 'string', minLength: 1 },
          compareTo: { type: 'string', minLength: 1 },
        },
        required: ['measurementRef', 'itemId'],
        additionalProperties: false,
      },
    },
    async execute(input, signal) {
      signal.throwIfAborted();
      const ref = string(input.measurementRef);
      const item = string(input.itemId);
      const current = training.get(ref);
      if (!current?.items.has(item))
        throw new Error('Item outside this Reflection evidence snapshot');
      const reader = context.extend({ signal });
      const read = (id: string) =>
        reader.readEvidence([id], {
          view: 'training-summary',
          itemIds: [item],
        });
      if (input.compareTo === undefined) return read(ref);
      const other = string(input.compareTo);
      const prior = training.get(other);
      if (!prior?.items.has(item) || current.snapshot !== prior.snapshot)
        throw new Error('Item outside this Reflection evidence snapshot');
      if (
        other === ref ||
        !current.binding ||
        current.binding !== prior.binding
      )
        throw new Error(
          'Expected distinct measurements with the same evaluator configuration',
        );
      const before = focusedScore(await read(other), other, item);
      signal.throwIfAborted();
      const after = focusedScore(await read(ref), ref, item);
      if (before.definitionRef !== after.definitionRef)
        throw new Error('Incompatible training score definitions');
      const result = {
        itemId: item,
        before,
        after,
        scoreDelta: after.score - before.score,
        interpretation:
          'Same-item observation only. Batches and execution conditions may differ.',
      };
      if (
        Buffer.byteLength(canonical(result)) >
        (context.scope?.limits.evidenceBytes ?? Infinity)
      )
        throw new Error('Comparison exceeds evidenceBytes');
      return result;
    },
  };
}
