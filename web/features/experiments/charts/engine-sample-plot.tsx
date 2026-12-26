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
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from 'recharts';
import { ChartContainer } from '../../../components/ui/chart';

export default function EngineSamplePlot({
  points,
  label,
}: {
  points: { seconds: number; value: number | null }[];
  label: string;
}): React.JSX.Element {
  return (
    <ChartContainer
      aria-label={label + ' by elapsed time in seconds'}
      className="native-sample-chart"
      config={{ value: { label, color: 'var(--primary)' } }}
    >
      <LineChart
        data={points}
        margin={{ top: 10, right: 20, bottom: 14, left: 0 }}
      >
        <CartesianGrid vertical={false} strokeDasharray="3 4" />
        <XAxis
          dataKey="seconds"
          type="number"
          domain={['dataMin', 'dataMax']}
          unit=" s"
          tickLine={false}
        />
        <YAxis width={52} tickLine={false} />
        <Tooltip labelFormatter={(value) => value + ' s'} />
        <Line
          dataKey="value"
          name={label}
          stroke="var(--primary)"
          strokeWidth={2}
          dot={{ r: 2 }}
          connectNulls={false}
          isAnimationActive={false}
        />
      </LineChart>
    </ChartContainer>
  );
}
