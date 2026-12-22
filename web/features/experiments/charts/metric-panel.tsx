import { useExperimentView, useRoundLabels } from '../experiment-view';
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
  const labels = useRoundLabels();
  const {
    page: { candidates, measurements: evaluations, metrics, delivery: final },
  } = useExperimentView();
  const selection = useRoute();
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
