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
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { MeasurementSummary } from '../../../api/observation-client';
import { ChartContainer } from '../../../components/ui/chart';
import type { HarnessStage } from '../../../../src/contracts/dashboard.js';
import {
  primaryMetric,
  primaryScore,
  sessionAverage,
} from '../../../../src/shared/observation/measurement-score.js';
import { scoreLabel } from '../../../../src/shared/observation/record-identifiers.js';

export function HarnessAverage({
  evaluations,
  stageFor,
}: {
  evaluations: MeasurementSummary[];
  stageFor: (ref: string) => HarnessStage | null;
}): React.JSX.Element {
  const sessions = [
    ...new Set(
      evaluations.flatMap((item) => {
        const stage = stageFor(item.ref);
        return stage ? [stage.session] : [];
      }),
    ),
  ];
  const metric = primaryMetric(evaluations.flatMap((item) => item.metrics));
  const points = ['Base', 'Invariant', 'Domain', 'Composed'].map((variant) => {
    const groups = sessions.map((session) =>
      evaluations.filter((item) => {
        const stage = stageFor(item.ref);
        return stage?.session === session && stage.variant === variant;
      }),
    );
    const value = sessionAverage(groups, metric);
    const count = groups.filter((items) =>
      items.some((item) => primaryScore(item, metric) !== null),
    ).length;
    return {
      variant,
      value,
      displayValue: value === null ? '—' : scoreLabel(value),
      coverage: `${count} / ${sessions.length} sessions`,
    };
  });
  return (
    <div className="score-chart-scroll">
      <ChartContainer
        config={{ value: { label: 'Average score', color: 'var(--brand)' } }}
        className="observation-chart"
        style={{ minWidth: 420 }}
        aria-label="Average scores across all recorded sessions"
      >
        <BarChart
          accessibilityLayer
          data={points}
          margin={{ top: 46, right: 36, left: 0, bottom: 24 }}
        >
          <CartesianGrid vertical={false} strokeDasharray="3 5" />
          <XAxis
            dataKey="variant"
            tickLine={false}
            axisLine={false}
            interval={0}
          />
          <YAxis
            tickFormatter={scoreLabel}
            domain={[0, 'auto']}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip
            content={({ active, label, payload }) => {
              const value = payload[0]?.value;
              if (!active || typeof value !== 'number') return null;
              return (
                <div className="observation-tooltip">
                  <strong>{label}</strong>
                  <p>{scoreLabel(value)}</p>
                </div>
              );
            }}
          />
          <Bar
            dataKey="value"
            fill="var(--color-value)"
            radius={[4, 4, 0, 0]}
            maxBarSize={56}
            isAnimationActive={false}
          >
            <LabelList
              dataKey="displayValue"
              position="top"
              offset={10}
              fill="var(--foreground)"
              fontSize={12}
            />
            <LabelList
              dataKey="coverage"
              position="top"
              offset={28}
              fill="var(--muted-foreground)"
              fontSize={10}
            />
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  );
}
