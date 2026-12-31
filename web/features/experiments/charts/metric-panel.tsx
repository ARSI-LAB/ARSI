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

import { useExperimentView, useSessionLabels } from '../experiment-view';
import React from 'react';
import { route } from '../../../app/routing';
import { useRoute } from '../../../app/use-route';
import { Card, CardContent, CardHeader } from '../../../components/ui/card';
import { ScorePlot } from './metric-chart';
export function ScoreCharts({
  id,
  comparison = false,
  candidate,
}: {
  id: string;
  comparison?: boolean;
  candidate?: string;
}): React.JSX.Element {
  const labels = useSessionLabels();
  const {
    page: { candidates, measurements: evaluations, metrics, delivery: final },
  } = useExperimentView();
  const selection = useRoute();
  return (
    <Card>
      <CardHeader>
        <div className="section-heading">
          <div>
            <h2>{comparison ? 'Candidate comparison' : 'Session scores'}</h2>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {metrics ? (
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
              measurements={metrics}
              evaluations={evaluations}
              roots={candidates
                .filter((item) => item.parentRef === null)
                .map((item) => item.ref)}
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
