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

import type { AisbenchObservation } from '../../../src/contracts/aisbench-observation.js';
import type { MetricObservation } from '../../api/observation-client.js';

// Mirrors the seven scalar fields of the AISBench synthetic-point adapter.
const throughputColumns: Record<string, [string, string, string]> = {
  outputThroughput: ['Output Token Throughput', 'token/s', 'tokens/sec'],
  inputThroughput: ['Input Token Throughput', 'token/s', 'tokens/sec'],
  totalThroughput: ['Total Token Throughput', 'token/s', 'tokens/sec'],
  requestThroughput: ['Request Throughput', 'req/s', 'requests/sec'],
};
const latencyRows: Record<string, string> = {
  ttftP90: 'TTFT',
  tpotP90: 'TPOT',
  requestLatencyP90: 'E2EL',
};

export function nativeMetricCoverage(
  report: AisbenchObservation,
  metric: MetricObservation,
): 'distinct' | 'matched' | 'native-only' {
  if (metric.description !== 'Native ' + metric.name) return 'distinct';
  let reading: string | undefined;
  let unit: string;
  const column = Object.hasOwn(throughputColumns, metric.name)
    ? throughputColumns[metric.name]
    : undefined;
  if (column && metric.unit === column[2]) {
    reading = report.totals[column[0]];
    unit = column[1];
  } else if (Object.hasOwn(latencyRows, metric.name) && metric.unit === 'ms') {
    const rows = report.distribution.rows.filter(
      (r) => r[0] === latencyRows[metric.name] && r[1] === 'total',
    );
    if (rows.length !== 1) return 'distinct';
    reading = rows[0]![report.distribution.columns.indexOf('P90')];
    unit = 'ms';
  } else return 'distinct';
  const [value, recordedUnit] = (reading ?? '').split(/\s+/);
  if (!value || !Number.isFinite(Number(value)) || recordedUnit !== unit)
    return 'distinct';
  if (metric.status === 'unavailable') return 'native-only';
  if (
    metric.status !== 'available' ||
    Object.keys(metric.values).length !== 1 ||
    typeof metric.values.value !== 'number'
  )
    return 'distinct';
  // The native summary rounds QPS, while ARSI can retain extra decimal places.
  const same =
    Number(value) === metric.values.value ||
    (metric.name === 'requestThroughput' &&
      /^\d+\.\d{1,12}$/.test(value) &&
      Number(metric.values.value.toFixed(value.split('.')[1]!.length)) ===
        Number(value));
  return same ? 'matched' : 'distinct';
}
