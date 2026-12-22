import React, { createContext, useContext, useMemo, useCallback } from 'react';
import type { ViewPage } from '../../../src/contracts/dashboard.js';
import { evaluationGroup } from '../../../src/shared/observation/round-label-model.js';
import {
  parseView,
  readObservation,
  type Page,
} from '../../api/observation-client';
import { useRoute } from '../../app/use-route';
import { Feedback } from '../../components/observation-feedback';
import { usePolling } from '../../hooks/use-polling';

function displayNames(data: ViewPage) {
  const candidates = new Map(
    data.candidateNames.map((item) => [item.ref, item]),
  );
  const evaluations = new Map(
    data.evaluationNames.map((item) => [item.ref, item]),
  );
  const harness = (ref: string) => evaluations.get(ref)?.harness ?? null;
  const task = (ref: string) => evaluations.get(ref)?.task ?? null;
  return {
    isHarness: data.isHarness,
    harness,
    task,
    candidate: (ref: string) => candidates.get(ref)?.name ?? ref,
    candidateStage: (ref: string) => candidates.get(ref)?.harness ?? null,
    evaluation: (ref: string) => evaluations.get(ref)?.name ?? ref,
    evaluationGroup: (refs: string[]) => evaluationGroup(refs, harness, task),
  };
}
function useView(id: string, finished: boolean) {
  const route = useRoute();
  const query = new URLSearchParams();
  for (const key of [
    'offset',
    'call',
    'candidate',
    'search',
    'round',
    'stage',
    'components',
    'status',
  ] as const) {
    const value = route[key];
    if (value !== undefined) query.set(key, String(value));
  }
  const path = `/${encodeURIComponent(id)}/views/${route.view}?${query}`;
  const load = useCallback(
    (signal: AbortSignal) => readObservation(path, parseView, signal),
    [path],
  );
  // Filtering changes the loader while keeping the form and keyboard focus mounted.
  const key = JSON.stringify([id, route.view, route.call, route.candidate]);
  const state = usePolling(key, load, finished ? null : 4000, null, 0);
  const { data } = state;
  const records = useMemo(
    () => (data ? { page: data, labels: displayNames(data) } : null),
    [data],
  );
  return { state, records };
}
type Records = NonNullable<ReturnType<typeof useView>['records']>;
const Context = createContext<Records | null>(null);
export function useExperimentView(): Records {
  const value = useContext(Context);
  if (!value) throw new Error('An experiment view is required');
  return value;
}
export function useRoundLabels(): Records['labels'] {
  return useExperimentView().labels;
}

export function ExperimentView({
  id,
  finished,
  children,
}: {
  id: string;
  finished: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const { state, records } = useView(id, finished);
  if (!records) return <Feedback {...state} />;
  const error = [
    state.error,
    records.page.warning,
    records.page.candidateError,
    records.page.measurementError,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <Context.Provider value={records}>
      {error && (
        <Feedback error={error} loading={false} refresh={state.refresh} />
      )}
      <div aria-busy={state.loading}>{children}</div>
    </Context.Provider>
  );
}
