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

import { ExperimentView } from './experiment-view';
import React, { lazy, Suspense } from 'react';
import { useActiveTab } from '../../hooks/use-active-tab';
import { ChartBoundary } from '../../components/chart-boundary';
import { parseOverview } from '../../api/observation-client';
import { useRoute } from '../../app/use-route';
import { viewRoute } from '../../app/view-memory';
import { experimentViews, route } from '../../app/routing';
import {
  Feedback,
  Status,
  Timestamp,
} from '../../components/observation-feedback';
import { Recipe } from './recipe';
import { Results } from './results';
import { Evolution } from './evolution';
import { Calls } from './calls';
import { Candidates } from './candidates';
import { MeasurementDetail } from './measurement-detail';
import { Measurements } from './measurements';
import { Watchdog } from './watchdog';
import { Overview } from './overview';
import { useObservation } from './use-observation';
const ScoreCharts = lazy(() =>
  import('./charts/metric-panel').then((module) => ({
    default: module.ScoreCharts,
  })),
);
const PolicyStructure = lazy(() =>
  import('./policy-structure').then((module) => ({
    default: module.PolicyStructure,
  })),
);

export function Experiment({
  id,
  view,
  candidate,
  artifact,
  call,
  measurement,
  file,
  directory,
}: {
  id: string;
  view: (typeof experimentViews)[number];
  candidate?: string;
  artifact?: string;
  call?: string;
  measurement?: string;
  file?: string;
  directory?: string;
}): React.JSX.Element {
  const navigation = useRoute();
  const result = useObservation(`/${encodeURIComponent(id)}`, parseOverview);
  const activeTab = useActiveTab(view);
  return (
    <div className="page-stack">
      <header className="page-heading">
        <div>
          <a className="text-link" href="#">
            ← Experiments
          </a>
          <h1>{result.data?.recipeId ?? id}</h1>
          {result.data?.recipeId && result.data.recipeId !== id ? (
            <p>
              <code>{id}</code>
            </p>
          ) : null}
          {view === 'overview' && result.data ? (
            <p className="muted">
              Started <Timestamp value={result.data.startedAt} /> · Finished{' '}
              <Timestamp value={result.data.finishedAt} />
            </p>
          ) : null}
        </div>
        <div className="actions">
          {result.data ? <Status value={result.data.status} /> : null}
        </div>
      </header>
      <nav className="view-nav" aria-label="Experiment views">
        {experimentViews.map((item) => (
          <a
            key={item}
            ref={view === item ? activeTab : undefined}
            href={
              view === item
                ? route(id, item, candidate, artifact, navigation)
                : viewRoute(id, item)
            }
            aria-current={view === item ? 'page' : undefined}
          >
            {item === 'evolution'
              ? 'Reflection & Memory'
              : item === 'calls'
                ? 'Call history'
                : item[0]!.toUpperCase() + item.slice(1)}
          </a>
        ))}
      </nav>
      <Feedback {...result} />
      {view === 'policy' ? (
        <Suspense fallback={<p role="status">Loading Strategy trace…</p>}>
          <PolicyStructure id={id} revision={navigation.revision} />
        </Suspense>
      ) : view === 'measurements' && measurement ? (
        <MeasurementDetail
          key={id + ':' + measurement}
          id={id}
          reference={measurement}
          candidate={candidate}
        />
      ) : !result.data ? null : view === 'evolution' ? (
        <Evolution
          id={id}
          finished={!!result.data.finishedAt}
          reflectionEnabled={result.data.reflectionEnabled}
          library={result.data.memoryLibrary}
        />
      ) : view === 'watchdog' ? (
        <Watchdog data={result.data} />
      ) : view === 'recipe' ? (
        <Recipe id={id} />
      ) : (
        <ExperimentView
          key={id + ':' + view}
          id={id}
          view={view}
          finished={!!result.data.finishedAt}
        >
          {view === 'results' ? (
            <>
              {result.data.error ? (
                <p className="error-notice" role="alert">
                  {result.data.error}
                </p>
              ) : null}
              <Results id={id} status={result.data.status} />
            </>
          ) : view === 'overview' ? (
            <>
              {result.data.error ? (
                <p className="error-notice">
                  {result.data.error}
                  {result.data.failedCall && (
                    <>
                      {' '}
                      ·{' '}
                      <a
                        href={route(id, 'calls', undefined, undefined, {
                          call: result.data.failedCall.callId,
                          attempt: result.data.failedCall.attemptId,
                        })}
                      >
                        Inspect failed attempt
                      </a>
                    </>
                  )}
                </p>
              ) : null}
              <Overview data={result.data}>
                <ChartBoundary key={view}>
                  <Suspense fallback={<p role="status">Loading charts…</p>}>
                    <ScoreCharts id={id} />
                  </Suspense>
                </ChartBoundary>
              </Overview>
            </>
          ) : view === 'calls' ? (
            <Calls id={id} call={call} />
          ) : view === 'candidates' ? (
            <Candidates
              id={id}
              selected={candidate}
              artifact={artifact}
              file={file}
              directory={directory}
            />
          ) : (
            <>
              <Measurements
                key={`${candidate ?? ''}:${measurement ?? ''}`}
                id={id}
                candidate={candidate}
              />
            </>
          )}
        </ExperimentView>
      )}
    </div>
  );
}
