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

import { useCallRecords, useRoundLabels } from '../round-labels';
import React from 'react';
import { route } from '../../../app/routing';
import { useRoute } from '../../../app/use-route';
import {
  parseMetricRecords,
  parseDetails,
} from '../../../api/observation-client';
import { Card, CardContent, CardHeader } from '../../../components/ui/card';
import { useAllObservations } from '../use-observation';
import { QueryNotice } from './chart-controls';
import { ScorePlot } from './metric-chart';
import { finalResults } from '../final-results';
import { useObservation } from '../use-observation';
export function ScoreCharts({
  id,
  comparison = false,
  candidate,
}: {
  id: string;
  comparison?: boolean;
  candidate?: string;
}): React.JSX.Element {
  const labels = useRoundLabels();
  const { candidates, measurements: evaluations } = useCallRecords();
  const selection = useRoute();
  const result = useAllObservations(
    `/${encodeURIComponent(id)}/metric-observations`,
    parseMetricRecords,
  );
  const details = useObservation(
    `/${encodeURIComponent(id)}/details`,
    parseDetails,
    15000,
  );
  const final = finalResults(
    details.data?.resultReferences ?? [],
    evaluations.data?.items ?? [],
  );
  const known = new Set(evaluations.data?.items.map((item) => item.ref));
  const inconsistent =
    !!result.data &&
    !!evaluations.data &&
    result.data.items.some((item) => !known.has(item.ref));
  return (
    <Card>
      <CardHeader>
        <div className="section-heading">
          <div>
            <h2>{comparison ? 'Candidate comparison' : 'Round scores'}</h2>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <QueryNotice
          loading={
            result.loading ||
            evaluations.loading ||
            candidates.loading ||
            details.loading
          }
          error={
            result.error ||
            evaluations.error ||
            candidates.error ||
            details.error ||
            (inconsistent
              ? 'Evaluation records changed while loading. Reload the chart to align the sequence.'
              : '')
          }
          refresh={() => {
            result.refresh();
            evaluations.refresh();
            candidates.refresh();
            details.refresh();
          }}
        />
        {result.data &&
        evaluations.data &&
        candidates.data &&
        details.data &&
        !inconsistent ? (
          <>
            {candidate ? (
              <p className="filter-note">
                Showing candidate{' '}
                <code title={candidate}>{labels.candidate(candidate)}</code>{' '}
                <a
                  className="text-link"
                  href={route(
                    id,
                    comparison ? 'measurements' : 'overview',
                    undefined,
                    undefined,
                    selection,
                  )}
                >
                  Clear candidate filter
                </a>
              </p>
            ) : null}
            <ScorePlot
              id={id}
              measurements={result.data.items}
              evaluations={evaluations.data.items}
              roots={
                candidates.data?.items
                  .filter((item) => item.parentRef === null)
                  .map((item) => item.ref) ?? []
              }
              finals={final.candidates}
              candidate={candidate}
              comparison={comparison}
            />
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
