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

import type { JsonObject, JsonValue } from '../../contracts/index.js';
import { digest, strings } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { isArtifactSelector, isSelector } from './selector-evidence.js';
import type { EvidenceOptions } from './evidence.js';

function fields(value: JsonValue | undefined): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}
export function taskScope(
  dataset: JsonObject,
  input: unknown,
  evaluator = false,
): 'train' | 'restricted' | undefined {
  if (!input || typeof input !== 'object') return;
  const ids: unknown[] =
    'taskIds' in input && Array.isArray(input.taskIds)
      ? input.taskIds
      : 'taskId' in input && input.taskId !== undefined
        ? [input.taskId]
        : [];
  const train = dataset.trainTaskIds;
  const held = [
    // GEPA can deliberately train and select on the same tasks.
    ...(Array.isArray(train) ? [] : [dataset.validationTaskIds]),
    dataset.testTaskIds,
    dataset.holdoutTaskIds,
  ].flatMap((value) => (Array.isArray(value) ? value : []));
  if (!Array.isArray(train) && !held.length) return;
  if (!ids.length) return evaluator ? 'restricted' : undefined;
  if (
    ids.some(
      (id) =>
        typeof id !== 'string' ||
        held.includes(id) ||
        (Array.isArray(train) && !train.includes(id)),
    )
  )
    return 'restricted';
  if (Array.isArray(train)) return 'train';
}

function references(
  value: JsonValue | undefined,
  known: Map<string, Set<string>>,
  result: Set<string>,
): void {
  if (typeof value === 'string') {
    for (const owner of known.get(value) ?? []) result.add(owner);
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) references(child, known, result);
  }
}

/** Resolve actual source visits across revisions before expanding any diagnostics, summaries or files. */
export async function restrictDerivedObservations(
  options: Pick<EvidenceOptions, 'context' | 'kind' | 'dataset' | 'view'>,
  records: JsonObject[],
  excluded: Set<string>,
  selected: (record: JsonObject) => boolean,
): Promise<Set<string>> {
  const byPath = new Map<string, string>();
  const byId = new Map<string, JsonObject>();
  const measurements = new Map<string, Set<string>>();
  // A shared input prefix is independent of the named call's output and eligibility.
  const prefixes = new Map<string, string>();
  const eligible = new Set<string>();
  const dataset = fields(options.dataset);
  for (const record of records) {
    const id = String(record.callId);
    byId.set(id, record);
    if (typeof record.policySourceBase === 'string')
      prefixes.set(
        record.policySourceBase,
        '@sources/' + record.policySourceBase,
      );
    if (record.parentCallId === 'root' && typeof record.path === 'string')
      byPath.set(record.path, id);
    const ref = fields(record.outputLinks ?? record.output).measurementRef;
    if (typeof ref === 'string' && !isSelector(record)) {
      const owners = measurements.get(ref) ?? new Set<string>();
      owners.add(id);
      measurements.set(ref, owners);
    }
    const scope =
      record.bindingId === '_official' || record.restrictedInput === true
        ? 'restricted'
        : taskScope(
            dataset,
            fields(record.input),
            record.contractId === 'contract.agentbench',
          );
    if (scope === 'restricted') excluded.add(id);
    else if (
      scope === 'train' &&
      record.contractId === 'contract.agentbench' &&
      Object.keys(fields(record.input)).every((key) =>
        ['candidateRef', 'taskIds'].includes(key),
      )
    )
      eligible.add(id);
  }
  const dependencies = new Map<string, Set<string>>();
  const memorySources = new Map<string, string | null>();
  const memoryOwner = async (ref: string): Promise<string | null> => {
    if (!memorySources.has(ref)) {
      const entry = await optionalFact(
        options.context.facts,
        'memory-revisions',
        ref,
      );
      const source =
        entry?.experimentId === options.context.experimentId
          ? entry.kind === 'initial'
            ? null
            : (byPath.get('evolution/' + entry.evolutionId) ?? '')
          : '';
      memorySources.set(ref, source);
    }
    return memorySources.get(ref) ?? null;
  };
  for (const record of records) {
    const id = String(record.callId);
    const input = fields(record.input);
    const sources = new Set<string>();
    // Training the selected candidate reveals no selection receipt. Only the
    // typed evaluator projection with an independently verified split is separable.
    const prefix =
      record.parentCallId === 'root' && typeof record.path === 'string'
        ? prefixes.get(record.path)
        : undefined;
    if (!eligible.has(id) || prefix) {
      if (typeof record.policySourceBase === 'string')
        sources.add(prefixes.get(record.policySourceBase)!);
      for (const path of strings(record.policySources ?? []))
        sources.add(byPath.get(path) ?? '');
      if (prefix) dependencies.set(prefix, new Set(sources));
      if (eligible.has(id)) sources.clear();
    }
    // Compact receipts keep selector inputs in inputLinks. A decision can quote
    // a held-out delivery even when the selected measurement itself is public.
    if (
      record.policySources !== undefined ||
      record.strategyCall === true ||
      (options.kind === 'memory' && isArtifactSelector(record))
    )
      references(record.inputLinks ?? input, measurements, sources);
    if (record.strategyCall === true) {
      // A projection or a nested plugin can rename a referenced Measurement.
      references(record.output, measurements, sources);
      sources.delete(id);
    }
    if (record.bindingId === '_memory' && options.kind === 'reflection') {
      for (const callId of strings(input.callIds ?? [])) sources.add(callId);
      for (const ref of strings(input.evidenceRefs ?? [])) {
        const view = await optionalFact(
          options.context.facts,
          'evidence-views',
          ref,
        );
        if (
          !view ||
          (/^evidence-[a-f0-9]{64}$/.test(ref) &&
            ref !== 'evidence-' + digest(view)) ||
          view.experimentId !== options.context.experimentId ||
          view.moduleKind !== 'memory' ||
          (options.view === 'execution' && view.evidenceView !== 'execution') ||
          !Array.isArray(view.callIds)
        ) {
          excluded.add(id);
          continue;
        }
        for (const source of strings(view.includedCallIds ?? view.callIds))
          sources.add(source);
        references(view.measurementRefs, measurements, sources);
      }
    }
    const memoryRef =
      record.bindingId === '_memory'
        ? input.parentVersionRef
        : fields(record.metadata).memoryVersionRef;
    if (options.kind === 'reflection' && typeof memoryRef === 'string') {
      const source = await memoryOwner(memoryRef);
      if (source !== null) sources.add(source);
    }
    if (sources.size) dependencies.set(id, sources);
  }
  const blocked = new Set(excluded);
  for (const [id, record] of byId)
    if (record.parentCallId === 'root' && !selected(record)) blocked.add(id);
  const consumers = new Map<string, Set<string>>();
  for (const [id, sources] of dependencies)
    for (const source of sources) {
      const uses = consumers.get(source) ?? new Set<string>();
      uses.add(id);
      consumers.set(source, uses);
      if (!byId.has(source) && !dependencies.has(source)) blocked.add(source);
    }
  // A child can deliver copied Memory or evaluator data inside its parent's output.
  for (const [id, record] of byId)
    if (
      (record.strategyCall === true || dependencies.has(id)) &&
      typeof record.parentCallId === 'string' &&
      byId.has(record.parentCallId)
    ) {
      const uses = consumers.get(id) ?? new Set<string>();
      uses.add(record.parentCallId);
      consumers.set(id, uses);
    }
  const queue = [...blocked];
  for (let i = 0; i < queue.length; i++) {
    for (const id of consumers.get(queue[i]!) ?? []) {
      if (byId.has(id)) excluded.add(id);
      if (!blocked.has(id)) {
        blocked.add(id);
        queue.push(id);
      }
    }
  }
  return eligible;
}
