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

import { experimentRecords, loadRecords } from '../../api/experiment-records';
import { usePolling } from '../../hooks/use-polling';
import { Feedback } from '../../components/observation-feedback';
import { buildRoundLabels } from './round-label-model';
import { comparisonPolicy } from './policy-presentation';
import React, { createContext, useContext, useMemo, useCallback } from 'react';
import {
  type CandidateSummary,
  parseDetails,
  type CallSummary,
  type MeasurementSummary,
  type Page,
  parseMetricRecords,
} from '../../api/observation-client';
import {
  cachedObservation,
  useAllObservations,
  useObservation,
  type QueryState,
} from './use-observation';

const LabelContext = createContext<ReturnType<typeof buildRoundLabels>>({
  candidate: () => '…',
  evaluation: (ref) => `Evaluation ${ref}`,
  harness: () => null,
  stage: () => 'Other',
  task: () => null,
  evaluationGroup: () => null,
  isHarness: false,
  candidateStage: () => null,
});
const RecordsContext = createContext<{
  labelsLoading: boolean;
  labelsError: string;
  refreshLabels: () => void;
  calls: QueryState<Page<CallSummary>>;
  candidates: QueryState<Page<CandidateSummary>>;
  measurements: QueryState<Page<MeasurementSummary>>;
} | null>(null);
export function useCallRecords(): NonNullable<
  React.ContextType<typeof RecordsContext>
> {
  const records = useContext(RecordsContext);
  if (!records) throw new Error('Call records require RoundLabels');
  return records;
}
export function RoundLabels({
  id,
  children,
  finished = false,
}: {
  id: string;
  finished?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const details = useObservation(
    `/${encodeURIComponent(id)}/details`,
    parseDetails,
    finished ? null : 15000,
    finished,
  );
  const policy = useMemo(
    () => comparisonPolicy(details.data?.configuration),
    [details.data],
  );
  const path = '/' + encodeURIComponent(id);
  const load = useCallback(
    (signal: AbortSignal, force: boolean) =>
      loadRecords(path, experimentRecords.peek(path), signal, force),
    [path],
  );
  const records = usePolling(
    path,
    load,
    finished ? null : 4000,
    experimentRecords,
    finished ? 0 : 3000,
  );
  const calls = { ...records, data: records.data?.calls };
  const candidates = {
    ...records,
    error: records.error || records.data?.candidateError || '',
    data: records.data?.candidates,
  };
  const measurements = {
    ...records,
    error: records.error || records.data?.measurementError || '',
    data: records.data?.measurements,
  };
  const taskRecords = useAllObservations(
    policy !== null ? `/${encodeURIComponent(id)}/metric-observations` : null,
    parseMetricRecords,
    finished ? null : 15000,
  );
  const labels = useMemo(
    () =>
      buildRoundLabels(
        candidates.data?.items ?? [],
        calls.data?.items ?? [],
        measurements.data?.items ?? [],
        taskRecords.data?.items ?? [],
        policy,
      ),
    [calls.data, candidates.data, measurements.data, taskRecords.data, policy],
  );
  return (
    <RecordsContext.Provider
      value={{
        calls,
        candidates,
        measurements,
        labelsLoading:
          details.loading ||
          calls.loading ||
          candidates.loading ||
          measurements.loading ||
          taskRecords.loading,
        labelsError:
          details.error ||
          calls.error ||
          candidates.error ||
          measurements.error ||
          taskRecords.error,
        refreshLabels: () => {
          details.refresh();
          records.refresh();
          taskRecords.refresh();
        },
      }}
    >
      <LabelContext.Provider value={labels}>{children}</LabelContext.Provider>
    </RecordsContext.Provider>
  );
}
// Reuse friendly names when drilling down from a loaded list. A cold bookmark
// can render from its own measurement without fetching the experiment's collections.
export function cachedMeasurementLabels(
  id: string,
  ref: string,
): ReturnType<typeof buildRoundLabels> | undefined {
  const path = '/' + encodeURIComponent(id);
  const snapshot = experimentRecords.peek(path);
  if (!snapshot?.measurements.items.some((m) => m.ref === ref))
    return undefined;
  const { calls, measurements, candidates } = snapshot;
  const details =
    cachedObservation('completed:' + path + '/details', parseDetails) ??
    cachedObservation(path + '/details', parseDetails);
  return buildRoundLabels(
    candidates.items,
    calls.items,
    measurements.items,
    cachedObservation(
      'all:' + path + '/metric-observations',
      parseMetricRecords,
    )?.items,
    comparisonPolicy(details?.configuration),
  );
}
export function useRoundLabels(): ReturnType<typeof buildRoundLabels> {
  return useContext(LabelContext);
}

/** Inspection views can show intact records alongside a projection error. */
export function PresentationReady({
  children,
  allowPartial,
}: {
  children: React.ReactNode;
  allowPartial: boolean;
}): React.JSX.Element {
  const records = useCallRecords();
  if (records.labelsLoading || records.labelsError)
    return (
      <>
        <Feedback
          loading={records.labelsLoading}
          error={records.labelsError}
          refresh={records.refreshLabels}
        />
        {allowPartial && !records.labelsLoading ? children : null}
      </>
    );
  return <>{children}</>;
}
