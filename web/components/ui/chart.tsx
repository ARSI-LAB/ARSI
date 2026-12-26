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
