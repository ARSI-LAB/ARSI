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
