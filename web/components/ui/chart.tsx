import { cn } from 'cn';
import React from 'react';
import { ResponsiveContainer } from 'recharts';

interface ChartProps {
  children: React.ReactElement;
  className: string;
  style?: React.CSSProperties;
  'aria-label'?: string;
  config: { value: { label: string; color: string } };
}

export function ChartContainer(props: ChartProps): React.ReactElement {
  const series = props.config.value;
  const layout = { ...props.style, '--color-value': series.color };

  return (
    <div
      className={cn('ui-chart', props.className)}
      role="group"
      aria-label={props['aria-label'] ?? series.label}
      style={layout}
    >
      <ResponsiveContainer initialDimension={{ width: 320, height: 200 }}>
        {props.children}
      </ResponsiveContainer>
    </div>
  );
}
