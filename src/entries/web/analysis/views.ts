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
  DashboardView,
  ViewFilters,
  ViewPage,
} from '../../../contracts/dashboard.js';
import type { MeasurementSummary } from '../../../contracts/observation.js';
import {
  callLabels,
  callStages,
  ownerCallId,
} from '../../../shared/observation/call-labels.js';
import { sessionLabel } from '../../../shared/observation/session-label-model.js';
import { candidateScores } from './candidate-scores.js';
import { primaryMetric } from '../../../shared/observation/measurement-score.js';
import type { Analysis } from './experiment.js';

function page(refs: string[], offset = 0) {
  const total = refs.length;
  if (offset >= total) offset = 0;
  return {
    total,
    offset,
    visible: refs.slice(offset, offset + 50),
    nextOffset: offset + 50 < total ? offset + 50 : null,
  };
}
function callsPage({ records, labels }: Analysis, filters: ViewFilters) {
  const rows = records.calls.items;
  const byId = new Map(rows.map((row) => [row.callId, row]));
  const stages = callStages(records.measurements.items, labels.harness);
  const owners = new Map(
    rows.map((row) => [row.callId, ownerCallId(row, rows, byId)]),
  );
  const components = new Set<string>(),
    sessions = new Set<string>(),
    statuses = new Set(['running', 'succeeded', 'failed', 'cancelled']);
  const enabled =
    filters.components === undefined
      ? null
      : new Set(filters.components.split(','));
  const term = filters.search?.trim().toLowerCase();
  const matched = rows.filter((row) => {
    if (owners.get(row.callId) !== row.callId) return false;
    const identity = callLabels(row, rows, stages, byId);
    const session = identity.session ?? 'No session recorded';
    components.add(row.pluginId);
    sessions.add(session);
    statuses.add(row.status);
    return (
      (!filters.status || row.status === filters.status) &&
      (!filters.session || session === filters.session) &&
      (enabled
        ? enabled.has(row.pluginId)
        : !row.pluginId.startsWith('application.')) &&
      (!term ||
        [
          identity.title,
          session,
          row.path,
          row.pluginId,
          row.bindingId,
          row.callId,
          row.error,
        ]
          .join(' ')
          .toLowerCase()
          .includes(term))
    );
  });
  const window = page(
    matched.map((row) => row.callId),
    filters.offset,
  );
  const selected = filters.call ?? window.visible[0];
  const keep = new Set(window.visible);
  if (selected)
    for (const row of rows)
      if (owners.get(row.callId) === owners.get(selected)) keep.add(row.callId);
  for (const key of keep) {
    const parent = byId.get(key)?.parentCallId;
    if (parent) keep.add(parent);
  }
  return {
    ...window,
    components: [...components].sort(),
    sessions: [...sessions].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true }),
    ),
    statuses: [...statuses],
    calls: rows.filter((row) => keep.has(row.callId)),
    measurements: records.measurements.items.filter((row) =>
      keep.has(row.callId),
    ),
    candidates: [],
  };
}

function measurementPage(
  { records, labels, policyRef }: Analysis,
  filters: ViewFilters,
) {
  const sessions = new Set<string>(),
    stages = new Set<string>();
  const rows = records.measurements.items;
  const byCall = new Map(records.calls.items.map((row) => [row.callId, row]));
  const matched = rows.filter((row) => {
    const session =
      labels.harness(row.ref)?.session ??
      sessionLabel(byCall.get(row.callId)?.sessionId) ??
      'No session recorded';
    const stage = labels.stage(row.ref, policyRef);
    sessions.add(session);
    stages.add(stage);
    return (
      (!filters.measurement || filters.measurement === row.ref) &&
      (!filters.session || filters.session === session) &&
      (!filters.stage || filters.stage === stage) &&
      (!filters.candidate || filters.candidate === row.candidateRef)
    );
  });
  const metrics = rows.flatMap((row) => row.metrics);
  const primary = primaryMetric(metrics);
  const columns = [
    ...new Map(
      [...(primary ? [primary] : []), ...metrics].map((m) => [
        JSON.stringify([m.name, m.unit, m.definitionRef]),
        m,
      ]),
    ).values(),
  ];
  const window = page(
    matched.map((row) => row.ref),
    filters.offset,
  );
  return {
    ...window,
    columns,
    sessions: [...sessions],
    stages: [...stages],
    measurements: matched.slice(window.offset, window.offset + 50),
  };
}

function candidatePage({ records, labels }: Analysis, filters: ViewFilters) {
  const rows = records.candidates.items;
  const term = filters.search?.trim().toLowerCase();
  const matched = rows.filter(
    (row) =>
      !term ||
      [labels.candidate(row.ref), row.ref, row.parentRef, row.artifactRef]
        .join(' ')
        .toLowerCase()
        .includes(term),
  );
  matched.sort(
    (a, b) =>
      Number(!!a.parentRef) - Number(!!b.parentRef) ||
      labels
        .candidate(a.ref)
        .localeCompare(labels.candidate(b.ref), undefined, { numeric: true }),
  );
  const window = page(
    matched.map((row) => row.ref),
    filters.offset,
  );
  if (labels.isHarness)
    return {
      ...window,
      candidates: rows,
      measurements: records.measurements.items,
    };
  const byRef = new Map(rows.map((row) => [row.ref, row]));
  const keep = new Set(window.visible);
  const root = rows.find((row) => !row.parentRef) ?? rows[0];
  if (root) keep.add(root.ref);
  if (filters.candidate) keep.add(filters.candidate);
  for (const ref of keep) {
    const parent = byRef.get(ref)?.parentRef;
    if (parent) keep.add(parent);
  }
  return {
    ...window,
    candidates: rows.filter((row) => keep.has(row.ref)),
    measurements: [],
  };
}

export function projectView(
  analysis: Analysis,
  view: DashboardView,
  filters: ViewFilters,
): ViewPage {
  const { records, labels, details, policyRef } = analysis;
  const all = records.measurements.items;
  const final = analysis.delivery;
  const result: ViewPage = {
    delivery: final,
    seq: records.seq,
    warning:
      [
        analysis.warning,
        final.conflict &&
          'The returned candidate and measurement could not be verified as a pair. The unverified score is excluded.',
      ]
        .filter(Boolean)
        .join(' ') || undefined,
    candidateError: records.candidateError,
    measurementError: records.measurementError,
    ...page([]),
    calls: [],
    candidates: [],
    measurements: [],
    components: [],
    sessions: [],
    statuses: [],
    stages: [],
    columns: [],
    isHarness: labels.isHarness,
    generated: records.candidates.items.filter(
      (item) => item.parentRef !== null,
    ).length,
    candidateNames: [],
    evaluationNames: [],
    scoreGroup: null,
  };
  if (view === 'calls') Object.assign(result, callsPage(analysis, filters));
  else if (view === 'candidates')
    Object.assign(result, candidatePage(analysis, filters));
  else if (view === 'measurements' || view === 'results')
    Object.assign(result, measurementPage(analysis, filters));
  if (view === 'overview' || view === 'results') {
    result.details = details;
    result.candidates = records.candidates.items;
    if (
      view === 'overview' ||
      labels.isHarness ||
      all.some((item) =>
        item.metrics.some((metric) => metric.name === 'outputThroughput'),
      )
    ) {
      result.measurements = all;
    } else {
      // The generic result needs just the requested history page plus delivered and baseline measurements.
      const visible = new Set(result.visible);
      const roots = new Set(
        result.candidates.filter((row) => !row.parentRef).map((row) => row.ref),
      );
      for (const ref of final.measurementRefs) visible.add(ref);
      result.measurements = all.filter(
        (row) => visible.has(row.ref) || roots.has(row.candidateRef),
      );
      const byRef = new Map(result.candidates.map((row) => [row.ref, row]));
      const needed = new Set([
        ...final.candidates,
        ...result.measurements.map((row) => row.candidateRef),
      ]);
      for (const ref of needed) {
        const parent = byRef.get(ref)?.parentRef;
        if (parent) needed.add(parent);
      }
      result.candidates = result.candidates.filter((row) =>
        needed.has(row.ref),
      );
    }
    if (view === 'overview') result.metrics = analysis.metrics;
  }
  const candidates = new Set(result.candidates.map((row) => row.ref));
  for (const row of result.measurements) candidates.add(row.candidateRef);
  if (filters.candidate) candidates.add(filters.candidate);
  const scores =
    view === 'candidates' && !labels.isHarness
      ? candidateScores(all, (ref) => labels.stage(ref, policyRef), final)
      : null;
  if (scores?.group) {
    const { name, unit, comparable } = scores.group;
    result.scoreGroup = { name, unit, comparable };
  }
  result.candidateNames = [...candidates].map((ref) => ({
    ref,
    name: labels.candidate(ref),
    harness: labels.candidateStage(ref),
    score: scores?.scores.get(ref)?.value ?? null,
    scoreRef: scores?.scores.get(ref)?.measurementRef,
  }));
  result.evaluationNames = result.measurements.map(
    ({ ref }: MeasurementSummary) => ({
      ref,
      name: labels.evaluation(ref),
      harness: labels.harness(ref),
      stage: labels.stage(ref, policyRef),
      task: labels.isHarness || view === 'overview' ? labels.task(ref) : null,
    }),
  );
  return result;
}
