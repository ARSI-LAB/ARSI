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

import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { JsonObject, JsonValue } from '../../../contracts/index.js';
import { metricSelectorContract } from '../../../contracts/plugin-types/selector-metrics.js';
import type { Manager } from '../../../runtime/manager/index.js';
import { checkpointedCalls } from '../../../runtime/manager/retry.js';
import { optionalFact } from '../../../shared/optional-fact.js';
import {
  callLabel,
  policyStepPath,
  formatDuration,
  scalarMetric,
  selectionLogDetails,
  type SelectionLogDetails,
} from '../../../shared/call-log.js';
import {
  cliLogger,
  currentExperimentId,
  formatSelection,
  onTrainComplete,
} from '../logging/index.js';

function record(value?: JsonValue): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : undefined;
}

function byStart(a: JsonObject, b: JsonObject): number {
  return (
    String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')) ||
    String(a.path ?? '').localeCompare(String(b.path ?? ''))
  );
}

function sessionLabels(): (call: JsonObject) => string | undefined {
  const labels = new Map<string, string>();
  return ({ sessionId }) => {
    if (typeof sessionId !== 'string' || sessionId === 'default') return;
    if (!labels.has(sessionId))
      labels.set(sessionId, 'Session ' + (labels.size + 1));
    return labels.get(sessionId);
  };
}

function selectionFor(call: JsonObject): SelectionLogDetails | undefined {
  if (call.contractId === metricSelectorContract.id)
    return selectionLogDetails(call.output);
}

async function readMeasurement(
  manager: Manager,
  experimentId: string,
  ref?: JsonValue,
): Promise<JsonObject | undefined> {
  if (typeof ref !== 'string') return;
  const measurement = await manager
    .records(experimentId)
    .read('measurements', ref)
    .catch(() => undefined);
  if (measurement?.experimentId === experimentId) return measurement;
}

function reportReusedCalls(
  receipts: JsonObject[],
  onMeasurement: (experimentId: string, callId: string, ref: string) => void,
): void {
  const sessionLabel = sessionLabels();
  for (const call of receipts.sort(byStart)) {
    const { callId, bindingId, path, experimentId } = call;
    if (
      typeof callId !== 'string' ||
      typeof bindingId !== 'string' ||
      typeof path !== 'string' ||
      typeof experimentId !== 'string'
    )
      continue;

    const stepPath = policyStepPath(path);
    const step = stepPath.split('/').at(-1);
    const phase =
      step === 'baseline' || stepPath === 'steps/evaluate_baseline'
        ? 'Baseline'
        : stepPath === 'steps/evaluate_final'
          ? 'Retest'
          : step === 'test'
            ? 'Test'
            : undefined;
    const title = callLabel(
      bindingId,
      phase ? undefined : path,
      record(call.input)?.action,
    );
    const group = phase ?? sessionLabel(call);
    const label = group ? `${group} · ${title}` : title;
    const elapsed =
      Date.parse(String(call.finishedAt)) - Date.parse(String(call.startedAt));
    const duration = elapsed >= 0 ? ` ${formatDuration(elapsed)}` : '';
    const output = record(call.output);
    const candidateRef =
      output?.candidateRef ??
      output?.initialCandidateRef ??
      output?.selectedCandidateRef;
    const selection = selectionFor(call);
    const detail =
      call.status === 'failed'
        ? ' · previously failed'
        : selection
          ? ` · ${formatSelection(selection)}`
          : typeof candidateRef === 'string'
            ? ` · ${candidateRef}`
            : '';
    cliLogger.info('{label}{duration}{detail}', {
      path,
      stage: 'Reused',
      terminalOnly: true,
      experimentId,
      callId,
      label,
      duration,
      detail,
      candidateRef,
    });

    if (typeof output?.measurementRef === 'string')
      onMeasurement(experimentId, callId, output.measurementRef);
  }
}

async function reportReusedScores(
  manager: Manager,
  experimentId: string,
  callId: string,
  ref: string,
  isOpen: () => boolean,
): Promise<void> {
  const measurement = await readMeasurement(manager, experimentId, ref);
  if (
    !isOpen() ||
    measurement?.callId !== callId ||
    typeof measurement.itemsRef !== 'string'
  )
    return;
  const artifact = await manager
    .artifactsFor(experimentId)
    .readJson(measurement.itemsRef);
  const items = record(artifact)?.items;
  if (!isOpen() || !Array.isArray(items)) return;
  for (const raw of items) {
    const item = record(raw);
    const id = record(item?.subject)?.id ?? item?.id;
    if (typeof id !== 'string' || typeof item?.status !== 'string') continue;
    const score =
      scalarMetric(item.metrics, 'score') ??
      scalarMetric(item.metrics, 'reward');
    cliLogger.info('{itemId} · {status}{score}', {
      stage: 'Progress',
      terminalOnly: true,
      experimentId,
      parentCallId: callId,
      itemId: id,
      status: item.status,
      score: score === undefined ? '' : ' · score=' + score.toFixed(4),
    });
  }
}

// Allow pending reads to settle once execution has finished.
const replayDrainMs = 750;

export function createResumeReport(manager: Manager): {
  onReusedCalls(receipts: JsonObject[]): void;
  restoreCompleted(experiment: JsonObject): void;
  finish(): Promise<void>;
} {
  let open = true;
  let notified = false;
  let rows = Promise.resolve();
  let scores = Promise.resolve();
  const render = (receipts: JsonObject[]): void => {
    if (!open) return;
    reportReusedCalls(receipts, (experimentId, callId, ref) => {
      scores = scores
        .then(() => {
          if (open)
            return reportReusedScores(
              manager,
              experimentId,
              callId,
              ref,
              () => open,
            );
        })
        .catch(() => {});
    });
  };
  return {
    onReusedCalls(receipts) {
      notified = true;
      rows = rows.then(() => render(receipts)).catch(() => {});
    },
    restoreCompleted(experiment) {
      // A completed experiment returns before visiting any Policy steps on resume.
      const id = experiment.id;
      if (
        notified ||
        (experiment.status !== 'succeeded' &&
          experiment.status !== 'degraded') ||
        typeof id !== 'string'
      )
        return;
      rows = rows
        .then(async () => {
          if (!open) return;
          const [calls, checkpoint] = await Promise.all([
            manager.records(id).list('calls'),
            optionalFact(manager.records(id), 'checkpoints', id).then((row) =>
              row ? record(row.active) : undefined,
            ),
          ]);
          render(
            checkpointedCalls(
              new Map(
                calls
                  .filter(
                    (call) =>
                      call.parentCallId === 'root' &&
                      typeof call.path === 'string',
                  )
                  .map((call) => [String(call.path), call]),
              ),
              checkpoint,
              typeof record(experiment.application)?.initialCandidateRef ===
                'string',
            ),
          );
        })
        .catch(() => {});
    },
    async finish() {
      const timer = new AbortController();
      try {
        await Promise.race([
          rows.then(() => scores),
          delay(replayDrainMs, undefined, { signal: timer.signal }),
        ]);
      } finally {
        open = false;
        timer.abort();
      }
    },
  };
}

// Only average repeated measurements of the same candidate and task set.
async function trainingMean(
  manager: Manager,
  calls: JsonObject[],
): Promise<number | undefined> {
  if (!calls.length) return;
  const first = record(calls[0].input);
  if (
    calls.length > 1 &&
    (typeof first?.candidateRef !== 'string' || !Array.isArray(first.taskIds))
  )
    return;
  let sum = 0;
  for (const call of calls) {
    const input = record(call.input);
    if (
      call.status !== 'succeeded' ||
      typeof call.experimentId !== 'string' ||
      call.experimentId !== calls[0].experimentId ||
      call.bindingId !== calls[0].bindingId ||
      input?.candidateRef !== first?.candidateRef ||
      !isDeepStrictEqual(input?.taskIds, first?.taskIds)
    )
      return;
    const measurement = await readMeasurement(
      manager,
      call.experimentId,
      record(call.output)?.measurementRef,
    );
    if (measurement?.callId !== call.callId) return;
    const value = scalarMetric(measurement?.metrics, 'meanReward');
    if (value === undefined) return;
    sum += value;
  }
  return sum / calls.length;
}

export function watchTraining(manager: Manager): () => Promise<void> {
  let pending = Promise.resolve();
  const finish = onTrainComplete(({ ids, label }) => {
    const experimentId = currentExperimentId();
    if (!experimentId) return;
    const facts = manager.records(experimentId);
    pending = pending
      .then(async () => {
        const calls = await Promise.all(
          ids.map((id) => facts.read('calls', id)),
        );
        const mean = await trainingMean(manager, calls);
        if (mean !== undefined)
          cliLogger.info('{label} · meanReward={mean}', {
            stage: 'Completed',
            terminalOnly: true,
            label,
            mean: mean.toFixed(4),
          });
      })
      .catch(() => {});
  });
  return () => {
    finish();
    return pending;
  };
}

interface SummaryRow {
  label: string;
  detail: string;
  candidateRef?: string;
}

function selectedBaselineArtifact(output: JsonObject): boolean {
  const { baselineCandidateRef, bestCandidateRef, candidates } = output;
  if (
    typeof baselineCandidateRef !== 'string' ||
    typeof bestCandidateRef !== 'string'
  )
    return false;
  if (baselineCandidateRef === bestCandidateRef) return true;
  if (!Array.isArray(candidates)) return false;
  // A candidate ID also depends on its experiment and parent.
  const artifactFor = (ref: string) =>
    record(candidates.find((candidate) => record(candidate)?.ref === ref))
      ?.artifactRef;
  const baseline = artifactFor(baselineCandidateRef);
  return (
    typeof baseline === 'string' &&
    baseline.length > 0 &&
    baseline === artifactFor(bestCandidateRef)
  );
}

function summarizeMeasurement(
  label: string,
  measurement: JsonObject,
  metric?: string,
): SummaryRow {
  const candidateRef =
    typeof measurement.candidateRef === 'string'
      ? measurement.candidateRef
      : undefined;
  const names = metric
    ? [metric]
    : [
        'successRate',
        'meanReward',
        'score',
        'reward',
        ...Object.keys(record(measurement.metrics) ?? {}),
      ];
  for (const name of names) {
    const value = scalarMetric(measurement.metrics, name);
    if (value !== undefined)
      return { label, candidateRef, detail: `${name} ${value.toFixed(4)}` };
  }
  return {
    label,
    candidateRef,
    detail: typeof measurement.status === 'string' ? measurement.status : '',
  };
}

export async function reportRunSummary(
  manager: Manager,
  experimentId: string,
  finished?: JsonObject,
): Promise<void> {
  const calls: JsonObject[] = [];
  const training = new Map<string, JsonObject[]>();
  const facts = manager.records(experimentId);
  for await (const call of facts.scan?.('calls') ??
    (await facts.list('calls'))) {
    if (
      call.experimentId !== experimentId ||
      call.parentCallId !== 'root' ||
      typeof call.path !== 'string' ||
      !call.path.startsWith('steps/')
    )
      continue;
    // Keep unsuccessful repeats in the group so a partial mean is never reported.
    if (policyStepPath(call.path).endsWith('/train')) {
      const key =
        typeof call.sessionId === 'string' && call.sessionId !== 'default'
          ? call.sessionId
          : 'baseline';
      const group = training.get(key) ?? [];
      group.push(call);
      training.set(key, group);
    }
    if (call.status === 'succeeded') calls.push(call);
  }
  calls.sort(byStart);
  const sessionLabel = sessionLabels();
  const sessions = new Map<
    string,
    {
      label: string;
      validation?: JsonValue;
      selection?: SelectionLogDetails;
      noChange?: boolean;
    }
  >();
  let baseline: JsonValue | undefined;
  let test: JsonValue | undefined;
  const metricsByMeasurement = new Map<string, string>();
  for (const call of calls) {
    if (typeof call.path !== 'string') continue;
    const stepPath = policyStepPath(call.path);
    const step = stepPath.split('/').at(-1);
    const output = record(call.output);
    const selection = selectionFor(call);
    if (selection)
      for (const ref of [
        output?.measurementRef,
        record(call.input)?.incumbentMeasurementRef,
        record(call.input)?.candidateMeasurementRef,
      ])
        if (typeof ref === 'string')
          metricsByMeasurement.set(ref, selection.metric);
    if (
      step === 'baseline' ||
      step === 'baseline_validation' ||
      stepPath === 'steps/evaluate_baseline'
    )
      baseline = output?.measurementRef;
    if (step === 'test') test = output?.measurementRef;
    const label = sessionLabel(call);
    if (!label || typeof call.sessionId !== 'string') continue;
    const summary = sessions.get(call.sessionId) ?? { label };
    if (step === 'validate') summary.validation = output?.measurementRef;
    if (selection) summary.selection = selection;
    if (step === 'propose' && output?.status === 'no-change')
      summary.noChange = true;
    sessions.set(call.sessionId, summary);
  }

  const metricFor = (measurement: JsonObject): string | undefined =>
    typeof measurement.ref === 'string'
      ? metricsByMeasurement.get(measurement.ref)
      : undefined;
  const rows: SummaryRow[] = [];
  const appendTraining = async (
    key: string,
    label: string,
    start: number,
  ): Promise<void> => {
    const mean = await trainingMean(manager, training.get(key) ?? []);
    if (mean === undefined) return;
    const train = `train meanReward ${mean.toFixed(4)}`;
    if (rows.length === start) rows.push({ label, detail: train });
    else {
      const detail = rows[start].detail;
      rows[start].detail =
        train + ' · ' + (key === 'baseline' ? 'validation ' : '') + detail;
    }
  };
  const baselineMeasurement = await readMeasurement(
    manager,
    experimentId,
    baseline,
  );
  if (baselineMeasurement)
    rows.push(
      summarizeMeasurement(
        'Baseline',
        baselineMeasurement,
        metricFor(baselineMeasurement),
      ),
    );
  await appendTraining('baseline', 'Baseline', 0);
  for (const [key, session] of sessions) {
    const start = rows.length;
    const { label } = session;
    if (session.selection)
      rows.push({ label, detail: formatSelection(session.selection) });
    else if (session.noChange) rows.push({ label, detail: 'no change' });
    else {
      const measurement = await readMeasurement(
        manager,
        experimentId,
        session.validation,
      );
      if (measurement) {
        const row = summarizeMeasurement(
          label,
          measurement,
          metricFor(measurement),
        );
        rows.push({ ...row, detail: `validation · ${row.detail}` });
      }
    }
    await appendTraining(key, label, start);
  }
  const experiment =
    finished ?? (await manager.get(experimentId).catch(() => undefined));
  const output = record(
    experiment?.status === 'succeeded'
      ? experiment.output
      : experiment?.partialOutput,
  );
  const testMeasurement = await readMeasurement(
    manager,
    experimentId,
    output?.finalMeasurementRef ?? output?.testMeasurementRef ?? test,
  );
  if (testMeasurement)
    rows.push(
      summarizeMeasurement(
        typeof output?.finalMeasurementRef === 'string' ? 'Retest' : 'Test',
        testMeasurement,
        metricFor(testMeasurement),
      ),
    );
  const selected =
    output?.bestCandidateRef ??
    output?.candidateRef ??
    output?.selectedCandidateRef;
  if (typeof selected === 'string') {
    const measurement = await readMeasurement(
      manager,
      experimentId,
      output?.bestMeasurementRef ?? output?.measurementRef,
    );
    const detail =
      measurement?.candidateRef === selected
        ? summarizeMeasurement('Selected', measurement, metricFor(measurement))
            .detail
        : '';
    rows.push({ label: 'Selected', candidateRef: selected, detail });
    const policy = record(record(experiment?.recipe)?.policy);
    if (
      policy?.id === 'policy.gepa' &&
      output &&
      selectedBaselineArtifact(output)
    )
      rows.push({
        label: 'GEPA',
        detail:
          'Same artifact as baseline. Retest differences cannot establish a GEPA gain.',
      });
  }
  const delivery = record(experiment?.result);
  if (delivery) {
    if (typeof delivery.error === 'string')
      rows.push({
        label: 'Export',
        detail: delivery.error + ' ' + delivery.retry,
      });
    else {
      rows.push({
        label: 'Standalone result',
        detail: String(delivery.directory),
      });
      if (Array.isArray(delivery.resourceChanges))
        for (const file of delivery.resourceChanges) {
          const change = record(file);
          if (change)
            rows.push({
              label: String(change.operation),
              detail: String(change.path ?? change.id),
            });
        }
      if (Array.isArray(delivery.sourceChanges))
        for (const file of delivery.sourceChanges)
          rows.push({ label: 'Source', detail: String(file) });
    }
  }
  if (!rows.length) return;
  cliLogger.info('', { stage: 'Summary', terminalOnly: true, experimentId });
  for (const { label, detail, candidateRef } of rows) {
    cliLogger.info('{line}', {
      stage: 'Summary',
      terminalOnly: true,
      experimentId,
      cargoDepth: 1,
      candidateRef,
      line: [label, candidateRef, detail].filter(Boolean).join(' · '),
    });
  }
}
