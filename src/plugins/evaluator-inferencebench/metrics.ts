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

import type {
  ArtifactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import { definition } from '../shared/evaluator-adapter/metric.js';
const agentxUnits: Readonly<Record<string, string>> = {
  ttft: 'ms',
  itl: 'ms',
  requestLatency: 'ms',
  inputThroughput: 'tokens/sec',
  outputThroughput: 'tokens/sec',
  totalThroughput: 'tokens/sec',
  interactivity: 'tokens/sec/user',
  fullResponseInteractivity: 'tokens/sec/user',
  requests: 'requests',
  errors: 'requests',
  duration: 'sec',
  inputTokens: 'tokens',
  outputTokens: 'tokens',
};
export async function agentxMetrics(
  artifacts: ArtifactStore,
  summary: JsonObject,
  sourceRef: string,
): Promise<JsonObject> {
  const metrics: JsonObject = {};
  const profiling = object(summary.profiling, 'AgentX profiling');
  for (const [id, raw] of Object.entries(profiling)) {
    const statistic = raw === null ? {} : object(raw, `AgentX ${id}`);
    const unit =
      raw === null
        ? (agentxUnits[id] ?? null)
        : typeof statistic.unit === 'string'
          ? statistic.unit
          : null;
    if (raw !== null && agentxUnits[id] && unit !== agentxUnits[id])
      throw new Error(`AgentX ${id} unit differs from its metric definition`);
    if (!unit) throw new Error(`AgentX ${id} has no native unit`);
    const definitionRef = await definition(
      artifacts,
      id,
      unit,
      'distribution',
      `profiling.${id}`,
      'single native workload point; no averaging across concurrency points',
    );
    const value: JsonObject = {
      kind: 'distribution',
      count: statistic.count ?? null,
      mean: statistic.mean ?? null,
      p50: statistic.p50 ?? null,
      p95: statistic.p95 ?? null,
      p99: statistic.p99 ?? null,
    };
    const available = ['mean', 'p50', 'p95', 'p99'].some(
      (k) => typeof value[k] === 'number',
    );
    metrics[id] = available
      ? {
          definitionRef,
          status: 'available',
          value,
          source: { artifactRef: sourceRef, pointer: `/profiling/${id}` },
        }
      : {
          definitionRef,
          status: 'unavailable',
          value: null,
          reason: 'Native statistic is missing',
          source: { artifactRef: sourceRef, pointer: `/profiling/${id}` },
        };
  }
  return metrics;
}

export async function syntheticPoint(
  artifacts: ArtifactStore,
  summary: JsonObject | null,
  workload: JsonObject,
  expectedConcurrency: JsonValue | undefined,
  identity?: { unitId: string; bundleDigest: JsonValue | undefined },
): Promise<{ workload: JsonObject; metrics: JsonObject } | null> {
  if (summary?.phase !== 'performance') return null;
  if (identity) {
    if (
      summary.kind !== 'aisbench' ||
      summary.schemaVersion !== 2 ||
      summary.unitId !== identity.unitId ||
      typeof identity.bundleDigest !== 'string' ||
      !identity.bundleDigest ||
      summary.bundleDigest !== identity.bundleDigest
    )
      return null;
  } else if (summary.kind !== 'aisbench-native') return null;
  const groups = summary.groups;
  if (!Array.isArray(groups) || groups.length !== 1) return null;
  const group = object(groups[0]);
  if (
    group.status !== 'measured' ||
    group.dataset !== 'synthetic-text' ||
    typeof expectedConcurrency !== 'number' ||
    !Number.isSafeInteger(expectedConcurrency) ||
    expectedConcurrency < 1 ||
    group.concurrency !== expectedConcurrency
  )
    return null;
  const totals = object(group.totals);
  const sourceRef = await artifacts.putJson(group);
  const metrics: JsonObject = {};
  for (const [id, column, unit] of [
    ['requestThroughput', 'qps', 'requests/sec'],
    ['inputThroughput', 'input_token_throughput', 'tokens/sec'],
    ['outputThroughput', 'output_throughput', 'tokens/sec'],
    ['totalThroughput', 'E2E_throughput', 'tokens/sec'],
    ['ttftP90', 'TTFT P90', 'ms'],
    ['tpotP90', 'TPOT SLO_P90', 'ms'],
    ['requestLatencyP90', 'E2EL P90', 'ms'],
  ] as const) {
    const raw = totals[column] && object(totals[column]).total;
    const number = typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
    const value = Number.isFinite(number) && number >= 0 ? number : null;
    const source = {
      artifactRef: sourceRef,
      pointer: `/totals/${column}/total`,
    };
    const definitionRef = await definition(
      artifacts,
      id,
      unit,
      'scalar',
      id,
      'single completed workload point; supplied by Evaluator',
    );
    metrics[id] =
      value === null
        ? {
            definitionRef,
            status: 'unavailable',
            value: null,
            reason: 'Native statistic is missing or invalid',
            source,
          }
        : {
            definitionRef,
            status: 'available',
            value: { kind: 'scalar', value },
            source,
          };
  }
  return {
    workload: { ...workload, concurrency: expectedConcurrency },
    metrics,
  };
}
