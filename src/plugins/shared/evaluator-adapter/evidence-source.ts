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

import type { JsonObject } from '../../../contracts/index.js';
import type { HarnessEvidenceRequest } from '../../../contracts/runtime/services.js';
import { digest, object } from '../../../shared/json.js';
import { clone } from './data.js';
import {
  evidenceRoot,
  type HarnessIndex,
  type HarnessItem,
} from './evidence-index.js';
import {
  evidenceIssue,
  type EvidenceApi,
  type EvidenceView,
} from './evidence-sdk.js';
import {
  behavior,
  listedDeliverables,
  performance,
  publicTask,
  requestRow,
  resourceRow,
  row,
  rows,
  scalars,
  stepRow,
  verificationRow,
} from './evidence-fields.js';

export type EvidenceSource = ReturnType<typeof createEvidenceSource>;
export type EvidenceBinding = {
  role: 'Base' | 'INV' | 'DOM' | 'source';
  path: string;
};
export interface EvidencePage {
  result: JsonObject;
  nextOffset?: number;
}

export function page(
  items: JsonObject[],
  offset: number,
  limit: number,
): EvidencePage {
  const end = offset + limit;
  return {
    result: { total: items.length, items: items.slice(offset, end) },
    ...(end < items.length ? { nextOffset: end } : {}),
  };
}
function projectPage(
  raw: JsonObject,
  project: (item: JsonObject) => JsonObject,
): EvidencePage {
  return {
    result: {
      ...scalars(raw, 'total complete'),
      items: rows(raw.items).map(project),
    },
    ...(typeof raw.nextOffset === 'number'
      ? { nextOffset: raw.nextOffset }
      : {}),
  };
}

// The SDK already identifies calls and joins their results on the primary
// trajectory. Page those observations by step without scanning ATIF pages or
// granting access to arguments, tool outputs or messages.
function toolSteps(
  observation: JsonObject,
  failures: boolean,
  offset: number,
  limit: number,
): EvidencePage {
  const data = row(observation.data);
  if (!Array.isArray(data.calls))
    return { result: scalars(observation, 'status') };
  const byStep = new Map<number, JsonObject[]>();
  for (const call of rows(data.calls)) {
    const id = call.stepId;
    if (typeof id !== 'number') continue;
    if (failures && call.status !== 'failed' && call.status !== 'missing')
      continue;
    const calls = byStep.get(id) ?? [];
    calls.push(call);
    byStep.set(id, calls);
  }
  const end = offset + limit;
  const items = Array.from(byStep)
    .slice(offset, end)
    .map(([stepId, calls]) => stepRow({ stepId, calls }));
  return {
    result: { ...scalars(data, 'complete'), total: byStep.size, items },
    ...(end < byStep.size ? { nextOffset: end } : {}),
  };
}

function trainingMetrics(measurement: JsonObject): JsonObject {
  const metrics = row(measurement.metrics);
  const out: JsonObject = {};
  for (const key of ['successRate', 'meanReward']) {
    const m = row(metrics[key]),
      value = row(m.value).value;
    if (m.status === 'available' && typeof value === 'number') out[key] = value;
  }
  return out;
}

export function createEvidenceSource(
  sdk: EvidenceApi,
  root: string,
  index: HarnessIndex,
  view: HarnessEvidenceRequest['view'],
  signal: AbortSignal,
  measurement: JsonObject,
  ref: string,
  {
    query,
    focus,
    comparable,
    binding,
  }: {
    query: boolean;
    focus: HarnessEvidenceRequest['focus'];
    comparable: boolean;
    binding?: EvidenceBinding;
  },
) {
  const training = view !== 'execution';
  const executionDetails = !training && (focus === 'quality' || !!binding);
  const fields = ['task', 'performance'];
  if (query || focus === 'resources') fields.push('resources');
  if (query || focus === 'tools' || executionDetails) fields.push('behavior');
  if (query) fields.push('trajectory');
  if (query || executionDetails) fields.push('deliverables');
  if (training) fields.push('verification');
  if (query && training && comparable) fields.push('configuration');
  const cancellation = new AbortController();
  let available = index.items.some((i) => i.attemptId !== null);
  let reader: Promise<EvidenceView> | undefined;
  async function open(): Promise<EvidenceView> {
    const directory = await evidenceRoot(root, index.relativeRoot);
    const current = await sdk.openHarnessEvidence({
      directory,
      unitIds: index.items.map((i) => i.id),
      fields,
      signal: AbortSignal.any([signal, cancellation.signal]),
    });
    if (current.snapshot !== index.snapshot || current.runId !== index.runId)
      throw Object.assign(new Error('Stale evidence'), {
        code: 'snapshot_changed',
      });
    return current;
  }
  function getView() {
    signal.throwIfAborted();
    return (reader ??= open());
  }
  function key(i: HarnessItem) {
    if (!i.attemptId || !index.items.includes(i))
      throw new Error('No selection');
    return { runId: index.runId, unitId: i.id, attemptId: i.attemptId };
  }
  async function detail(i: HarnessItem, requested: string[]) {
    const expected = key(i);
    const raw = object(
      clone(await (await getView()).getAttempt(expected, requested)),
    );
    signal.throwIfAborted();
    if (
      !raw.committed ||
      !raw.selected ||
      raw.snapshot !== index.snapshot ||
      digest(raw.key) !== digest(expected) ||
      (training &&
        (raw.outcome !== i.outcome ||
          (row(raw.assessment).score ?? null) !== i.score))
    )
      throw new Error('Official selection mismatch');
    return raw;
  }
  async function sample(
    i: HarnessItem,
    request: HarnessEvidenceRequest,
  ): Promise<JsonObject> {
    if (!i.attemptId) return { evidence: 'pending' };
    const focus = request.focus;
    const includeTask = training || request.textOnly || executionDetails;
    const selected = ['performance'];
    if (includeTask) selected.push('task');
    if (focus === 'resources') selected.push('resources');
    if (focus === 'tools' || executionDetails) selected.push('behavior');
    if (executionDetails) selected.push('deliverables');
    if (training && i.outcome === 'failed') selected.push('verification');
    try {
      const raw = await detail(i, selected);
      const result = performance(row(raw.performance), focus);
      if (includeTask) {
        const task = row(raw.task);
        const inputs = rows(task.inputs);
        // Composer compares complete public text before fitting excerpts to
        // its shared budget. Matching ends alone cannot identify a task.
        const limit = executionDetails ? 1000 : request.textOnly ? 400 : 320;
        const excerpt = inputs.length
          ? publicTask(inputs[0], binding ? undefined : limit)
          : { status: task.status ?? 'missing' };
        if (task.status === 'partial') excerpt.truncated = true;
        result.task = excerpt;
        if (inputs.length > 1) result.otherInputs = inputs.length - 1;
      }
      if (training && i.outcome === 'failed' && raw.verification) {
        const overall = verificationRow(row(row(raw.verification).overall));
        if (overall.checks || overall.components) result.verification = overall;
      }
      if (focus === 'tools' || executionDetails)
        result.behavior = behavior(row(raw.behavior), true);
      if (executionDetails) {
        const listing = listedDeliverables(row(raw.deliverables));
        if (listing) {
          result.listedDeliverables = listing.length;
          const missing = listing.filter(
            (entry) => entry.status === 'missing',
          ).length;
          if (missing) result.missingDeliverables = missing;
        }
      }
      if (focus === 'resources') {
        const resources = row(raw.resources);
        const items = rows(resources.items);
        const resource = items.find((r) => r.type === 'skill') ?? items[0];
        result.resources = {
          ...scalars(resources, 'status'),
          total: items.length,
          ...(resource ? { sample: resourceRow(resource) } : {}),
        };
      }
      return result;
    } catch (e) {
      const issue = evidenceIssue(e, signal);
      if (
        ['snapshot_changed', 'missing', 'denied', 'unsupported'].includes(issue)
      )
        available = false;
      return { evidence: issue };
    }
  }
  async function read(
    i: HarnessItem,
    op: string,
    offset: number,
    args: JsonObject,
    maxBytes: number,
  ): Promise<EvidencePage> {
    const denied = { result: { status: 'denied' } };
    if (!index.items.includes(i) || (!training && op === 'verification'))
      return denied;
    const limit = 4;
    if (op === 'attempts') {
      const list = object(
        clone(await (await getView()).listAttempts(i.id, { offset, limit })),
      );
      return projectPage(list, (a) => scalars(a, 'ordinal committed selected'));
    }
    if (!i.attemptId) return { result: { status: 'pending' } };
    const field =
      op === 'requests' ? 'performance' : op === 'steps' ? 'trajectory' : op;
    if (
      !fields.includes(field) ||
      field === 'configuration' ||
      op === 'trajectory'
    )
      return denied;
    if (args.focus !== undefined) {
      if (
        op !== 'steps' ||
        args.track !== undefined ||
        args.from !== undefined ||
        args.through !== undefined ||
        typeof args.focus !== 'string' ||
        !['tools', 'failures', 'last'].includes(args.focus)
      ) {
        return { result: { status: 'invalid_query' } };
      }
      if (args.focus !== 'last') {
        const raw = await detail(i, ['behavior']);
        return toolSteps(
          row(raw.behavior),
          args.focus === 'failures',
          offset,
          limit,
        );
      }
    }
    const raw = await detail(i, [field]);
    const data = row(raw[field]);
    const options = { limit, offset, maxBytes };
    switch (op) {
      case 'task': {
        const tasks = rows(data.inputs);
        const out = page(tasks, offset, 1);
        out.result.items = rows(out.result.items).map((t) =>
          publicTask(t, view === 'training-summary' ? 400 : 1000),
        );
        Object.assign(out.result, scalars(data, 'status'));
        return out;
      }
      case 'verification':
        return page(
          [row(data.overall), ...rows(data.steps)].map(verificationRow),
          offset,
          1,
        );
      case 'resources': {
        const out = page(rows(data.items), offset, 2);
        out.result.items = rows(out.result.items).map(resourceRow);
        Object.assign(out.result, scalars(data, 'status'));
        return out;
      }
      case 'performance':
        return { result: { ...performance(data), complete: i.complete } };
      case 'requests': {
        const token = row(data.data).ref;
        if (typeof token !== 'string')
          return { result: scalars(data, 'status') };
        return projectPage(
          object(clone(await (await getView()).readEvidence(token, options))),
          requestRow,
        );
      }
      case 'behavior': {
        const events = rows(raw.context);
        return {
          result: {
            ...behavior(data),
            contextEvents: events.length,
            ...(events.length
              ? {
                  sample: {
                    ...scalars(events[0], 'fact reason inputAfterCompaction'),
                    ...(events[0].compaction
                      ? {
                          compaction: scalars(
                            row(events[0].compaction),
                            'trigger status calls durationMs tokensBefore estimatedTokensAfter',
                          ),
                        }
                      : {}),
                  },
                }
              : {}),
          },
        };
      }
      case 'steps': {
        const trajectories = rows(raw.trajectories);
        const target =
          typeof args.track === 'number'
            ? trajectories[args.track - 1]
            : undefined;
        if (args.track !== undefined && !target) return denied;
        const reader = await getView();
        const readWindow = async (start: number) =>
          object(
            clone(
              await reader.readSteps(key(i), {
                ...options,
                offset: start,
                ...(target ? { ref: target.ref } : {}),
                ...(args.from ? { fromStep: args.from } : {}),
                ...(args.through ? { throughStep: args.through } : {}),
              }),
            ),
          );
        let result = await readWindow(offset);
        if (
          args.focus === 'last' &&
          offset === 0 &&
          typeof result.total === 'number' &&
          result.total > limit
        ) {
          signal.throwIfAborted();
          result = await readWindow(result.total - limit);
        }
        const out = projectPage(result, stepRow);
        if (trajectories.length > 1) out.result.tracks = trajectories.length;
        return out;
      }
      case 'deliverables': {
        const items = listedDeliverables(data);
        if (!items) return { result: scalars(data, 'status') };
        return page(
          items.map((v) => scalars(v, 'kind stage format status size')),
          offset,
          limit,
        );
      }
      default:
        return denied;
    }
  }
  const comparisonKey = comparable ? measurement.comparisonKey : null;
  return {
    items: index.items,
    training,
    metrics: training ? trainingMetrics(measurement) : {},
    identity: digest({ ref, index, view, fields, ...(binding && { binding }) }),
    ...(binding && { binding }),
    measurementKey:
      typeof measurement.comparisonKey === 'string'
        ? measurement.comparisonKey
        : undefined,
    comparisonKey,
    candidate: index.candidateRef,
    available: () => available,
    abort: () => cancellation.abort(),
    getView,
    sample,
    read,
    async compare(
      i: HarnessItem,
      other: {
        training: boolean;
        comparisonKey: unknown;
        candidate: string;
        items: HarnessItem[];
        getView: () => Promise<EvidenceView>;
      },
    ): Promise<JsonObject> {
      const partner = other.items.find((v) => v.id === i.id);
      if (
        !training ||
        !other.training ||
        !partner ||
        !comparisonKey ||
        comparisonKey !== other.comparisonKey ||
        other.candidate === index.candidateRef
      )
        return { status: 'denied' };
      const pair = object(
        clone(
          await sdk.compareHarnessRuns(await getView(), await other.getView(), [
            'resources',
          ]),
        ),
      );
      const item = rows(pair.items).find((v) => v.unitId === i.id);
      if (
        !item ||
        item.beforeOutcome !== i.outcome ||
        item.afterOutcome !== partner.outcome
      )
        return { status: 'unverified' };
      return scalars(item, 'transition beforeOutcome afterOutcome');
    },
  };
}
