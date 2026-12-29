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

import React, { createContext, useContext, useMemo, useCallback } from 'react';
import type {
  DashboardView,
  ViewPage,
} from '../../../src/contracts/dashboard.js';
import { evaluationGroup } from '../../../src/shared/observation/session-label-model.js';
import { parseView, readObservation } from '../../api/observation-client';
import { useRoute } from '../../app/use-route';
import { viewRequest } from '../../app/routing';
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
function useView(id: string, view: DashboardView, finished: boolean) {
  const request = viewRequest(id, view, useRoute());
  const path = request?.path;
  const load = useCallback(
    (signal: AbortSignal) => readObservation(path!, parseView, signal),
    [path],
  );
  return usePolling(
    request?.key ?? null,
    load,
    finished ? null : 4000,
    null,
    0,
  );
}
type Records = { page: ViewPage; labels: ReturnType<typeof displayNames> };
const Context = createContext<Records | null>(null);
export function useExperimentView(): Records {
  const value = useContext(Context);
  if (!value) throw new Error('An experiment view is required');
  return value;
}
export function useSessionLabels(): Records['labels'] {
  return useExperimentView().labels;
}

export function ExperimentViewProvider({
  page,
  children,
}: {
  page: ViewPage;
  children: React.ReactNode;
}): React.JSX.Element {
  const records = useMemo(() => ({ page, labels: displayNames(page) }), [page]);
  return <Context.Provider value={records}>{children}</Context.Provider>;
}

export function ExperimentView({
  id,
  view,
  finished,
  children,
}: {
  id: string;
  view: DashboardView;
  finished: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const state = useView(id, view, finished);
  const page = state.data;
  if (!page) return <Feedback {...state} />;
  const error = [
    state.error,
    page.warning,
    page.candidateError,
    page.measurementError,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <ExperimentViewProvider page={page}>
      {error && (
        <Feedback error={error} loading={false} refresh={state.refresh} />
      )}
      <div aria-busy={state.loading}>{children}</div>
    </ExperimentViewProvider>
  );
}
