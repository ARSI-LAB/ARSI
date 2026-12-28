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

import React from 'react';
import type { MeasurementSummary } from '../../api/observation-client';
import { Status } from '../../components/observation-feedback';
import { route } from '../../app/routing';
import { primaryScore } from '../../../src/shared/observation/measurement-score.js';
import { scoreLabel } from '../../../src/shared/observation/record-identifiers.js';

/** A delivery is supplied by the saved selector output, never inferred from scores. */
export function HarnessDelivery({
  id,
  measurement,
  stage,
}: {
  id: string;
  measurement: MeasurementSummary;
  stage: string;
}): React.JSX.Element {
  const score = primaryScore(measurement);
  return (
    <div>
      <a
        className="harness-score-link"
        href={route(id, 'measurements', undefined, undefined, {
          measurement: measurement.ref,
        })}
        aria-label={`Delivered · ${stage} · ${score === null ? 'Score unavailable' : scoreLabel(score)}`}
      >
        {score === null ? '—' : scoreLabel(score)}
      </a>
      <small className="muted"> · {stage}</small>
      {measurement.status !== 'succeeded' ? (
        <Status value={measurement.status} />
      ) : null}
      {measurement.coverage !== 'complete' ? (
        <small className="muted"> · {measurement.coverage}</small>
      ) : null}
    </div>
  );
}
