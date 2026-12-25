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

import type { JsonObject, JsonValue } from '../../contracts/index.js';
import type { SdkEvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';
import { object } from '../../shared/json.js';
import {
  clone,
  nullableObject,
  plain,
} from '../shared/evaluator-adapter/data.js';
export function conditions(
  config: SdkEvaluatorConfig | null,
  snapshot: JsonObject | null,
  execution: JsonObject,
): JsonObject {
  if (config === null)
    return {
      protocol: 1,
      kind: 'inferencebench',
      known: false,
      reasons: ['Instance acquisition failed before evaluation'],
      fixed: {
        config: null,
        source: null,
        identity: null,
        solver: null,
        taskIds: [],
        serviceResources: null,
        environments: [],
      },
      candidateFactors: [],
    };
  const run = snapshot ? plain(snapshot.run) : {};
  const source = run.source ?? null;
  const identity = run.identity ?? null;
  const solver = nullableObject(run.runtimeProvenance);
  const fixed = object(clone(config));
  const unresolved: string[] = [];
  const expand = (value: string): string =>
    value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
      const resolved = process.env[name];
      if (resolved !== undefined) return resolved;
      unresolved.push(name);
      return `{unknown:${name}}`;
    });
  const evaluation = plain(fixed.evaluation);
  const target = plain(evaluation.target);
  const service = plain(target.service);
  delete service.api_key;
  service.base_url = '{owned-endpoint}';
  const load = plain(target.load);
  if (load.ssh && typeof load.ssh === 'object' && !Array.isArray(load.ssh))
    delete load.ssh.identityFile;
  evaluation.target = expandConfig({ ...target, service, load }, expand);
  delete fixed.output;
  const reasons: string[] = unresolved.map(
    (name) => `Inference identity environment ${name} unavailable`,
  );
  if (!source) reasons.push('SDK source identity unavailable');
  if (!identity)
    reasons.push('SDK implementation/runtime identity unavailable');
  if (!solver) reasons.push('SDK solver provenance unavailable');
  const resources = nullableObject(execution.resources);
  if (!resources || resources.verified !== true)
    reasons.push(
      'Inference device/model identity has not been independently verified',
    );
  const solverFixed = solver ? object(clone(solver)) : null;
  if (solverFixed) delete solverFixed.installation;
  return {
    protocol: 1,
    kind: 'inferencebench',
    known: reasons.length === 0,
    reasons,
    fixed: {
      config: fixed,
      source,
      identity,
      solver: solverFixed,
      taskIds: run.taskIds ?? [],
      serviceResources: execution.resources ?? null,
      environments: Array.isArray(snapshot?.records)
        ? snapshot.records.map((v) =>
            environmentConditions(plain(object(v).environments)),
          )
        : [],
    },
    candidateFactors: [
      'candidateRef',
      'service configuration',
      'service endpoint',
    ],
  };
}
function expandConfig(
  value: JsonValue,
  expand: (text: string) => string,
): JsonValue {
  if (typeof value === 'string') return expand(value);
  if (Array.isArray(value))
    return value.map((entry) => expandConfig(entry, expand));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        expandConfig(entry, expand),
      ]),
    );
  return value;
}
function environmentConditions(raw: JsonObject): JsonObject {
  const result: JsonObject = {};
  for (const [phase, value] of Object.entries(raw)) {
    if (value === null) {
      result[phase] = null;
      continue;
    }
    const env = object(value);
    const resources = clone(env.resources ?? null);
    const runtimes = Array.isArray(env.runtimes)
      ? env.runtimes.map((v) => {
          const r = object(v);
          return { name: r.name ?? null, version: r.version ?? null };
        })
      : [];
    result[phase] = {
      kind: env.kind ?? null,
      platform: env.platform ?? null,
      arch: env.arch ?? null,
      baseImage: env.baseImage ?? null,
      runtimes,
      resources,
    };
  }
  return result;
}

/** Public search context excludes credentials, endpoints, host names and native configuration. */
export function environmentSummary(condition: JsonObject): JsonObject {
  const fixed = object(condition.fixed);
  const resources = nullableObject(fixed.serviceResources);
  const config = nullableObject(fixed.config);
  const benchmark = nullableObject(config?.benchmark);
  const definition = nullableObject(config?.evaluation);
  const workload = nullableObject(definition?.workload);
  const load: JsonObject = {};
  for (const key of [
    'type',
    'inputTokens',
    'outputTokens',
    'requests',
    'durationSeconds',
    'traces',
    'requestRate',
    'warmups',
    'testType',
  ]) {
    const value = workload?.[key];
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    )
      load[key] = value;
  }
  if (Array.isArray(definition?.concurrency)) {
    const points = definition.concurrency;
    load.concurrency = points.length === 1 ? points[0]! : points.join(', ');
  }
  return {
    software: resources?.software ?? null,
    devices: resources?.devices ?? null,
    resourcesVerified: resources?.verified === true,
    workload: load,
    benchmark: benchmark?.name ?? null,
    identity: fixed.identity ?? null,
  };
}
