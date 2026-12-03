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
