import type { JsonObject, JsonValue } from '../contracts/index.js';
import type { MetricSelectorOutput } from '../contracts/plugin-types/selector-metrics.js';

export function formatDuration(milliseconds: number): string {
  const seconds = milliseconds / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
}

export function callLabel(
  binding: string,
  path?: string,
  action?: JsonValue,
): string {
  const step = path?.split('/').at(-1);
  if (binding === '_application') {
    if (action === 'commit') return 'application.commit';
    return step || (typeof action === 'string' ? action : binding);
  }
  return step && step !== binding ? `${binding} (${step})` : binding;
}

export function scalarMetric(
  metrics: JsonValue | undefined,
  name: string,
): number | undefined {
  const record = (value?: JsonValue): JsonObject | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value
      : undefined;
  const entry = record(record(metrics)?.[name]);
  const value = record(entry?.value);
  if (
    entry?.status === 'available' &&
    value?.kind === 'scalar' &&
    typeof value.value === 'number' &&
    Number.isFinite(value.value)
  )
    return value.value;
}

export type SelectionLogDetails = Pick<
  MetricSelectorOutput,
  'accepted' | 'metric' | 'incumbentValue' | 'candidateValue' | 'selectedValue'
>;

export function selectionLogDetails(
  output: unknown,
): SelectionLogDetails | undefined {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return;
  const { accepted, metric, incumbentValue, candidateValue, selectedValue } =
    output as Partial<Record<keyof SelectionLogDetails, unknown>>;
  if (
    typeof accepted === 'boolean' &&
    typeof metric === 'string' &&
    typeof incumbentValue === 'number' &&
    (candidateValue === null || typeof candidateValue === 'number') &&
    typeof selectedValue === 'number'
  )
    return { accepted, metric, incumbentValue, candidateValue, selectedValue };
}
