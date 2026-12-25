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
  }: {
    query: boolean;
    focus: HarnessEvidenceRequest['focus'];
    comparable: boolean;
  },
) {
  const training = view !== 'execution';
  const fields = ['task', 'performance'];
  if (query || focus === 'resources') fields.push('resources');
  if (query || focus === 'tools') fields.push('behavior');
  if (query) fields.push('trajectory', 'deliverables');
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
    const includeTask = training || request.textOnly || focus === 'quality';
    const selected = ['performance'];
    if (includeTask) selected.push('task');
    if (focus === 'resources') selected.push('resources');
    if (focus === 'tools') selected.push('behavior');
    if (training && i.outcome === 'failed') selected.push('verification');
    try {
      const raw = await detail(i, selected);
      const result = performance(row(raw.performance), focus);
      if (includeTask) {
        const task = row(raw.task);
        const inputs = rows(task.inputs);
        result.task = inputs.length
          ? publicTask(inputs[0], request.textOnly ? 400 : 320)
          : { status: task.status ?? 'missing' };
        if (inputs.length > 1) result.otherInputs = inputs.length - 1;
      }
      if (training && i.outcome === 'failed' && raw.verification) {
        const overall = verificationRow(row(row(raw.verification).overall));
        if (overall.checks || overall.components) result.verification = overall;
      }
      if (focus === 'tools') {
        const observed = behavior(row(raw.behavior));
        const tools = rows(observed.tools);
        const issues = rows(observed.issues);
        result.behavior = {
          ...scalars(observed, 'status complete'),
          tools: tools.slice(0, 3),
          ...(issues.length ? { issue: issues[0] } : {}),
          ...(tools.length > 3 || issues.length > 1 || observed.truncated
            ? { truncated: true }
            : {}),
        };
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
        const result = object(
          clone(
            await (
              await getView()
            ).readSteps(key(i), {
              ...options,
              ...(target ? { ref: target.ref } : {}),
              ...(args.from ? { fromStep: args.from } : {}),
              ...(args.through ? { throughStep: args.through } : {}),
            }),
          ),
        );
        const out = projectPage(result, stepRow);
        if (trajectories.length > 1) out.result.tracks = trajectories.length;
        return out;
      }
      case 'deliverables': {
        const items = rows(data.items).filter(
          (v) =>
            v.stage === 'solve' ||
            (v.kind === 'model-patch' && v.stage === null),
        );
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
    identity: digest({ ref, index, view, fields }),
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
