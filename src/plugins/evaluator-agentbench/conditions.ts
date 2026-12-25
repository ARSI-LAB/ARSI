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

import type { SdkEvaluatorConfig } from '../shared/evaluator-adapter/configuration.js';
import type { JsonObject } from '../../contracts/index.js';
import { object, string } from '../../shared/json.js';
import {
  clone,
  nullableObject,
  plain,
} from '../shared/evaluator-adapter/data.js';
export function conditions(
  config: SdkEvaluatorConfig,
  snapshot: JsonObject | null,
  execution: JsonObject,
): JsonObject {
  const run = snapshot ? plain(snapshot.run) : {};
  const source = run.source ?? null;
  const identity = run.identity ?? null;
  const solver = nullableObject(run.runtimeProvenance);
  const fixed = object(clone(config));
  const unresolved: string[] = [];
  for (const value of Object.values(plain(fixed.services))) {
    const service = object(value);
    delete service.api_key;
    for (const field of ['model', 'base_url'])
      if (typeof service[field] === 'string')
        service[field] = string(service[field]).replace(
          /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
          (_match, name: string) => {
            const resolved = process.env[name];
            if (resolved === undefined) {
              unresolved.push(name);
              return `{unknown:${name}}`;
            }
            return resolved;
          },
        );
  }
  delete fixed.output;
  const r = plain(fixed.run);
  delete r.unitIds;
  delete r.maxUnits;
  delete r.sampling;
  fixed.run = r;
  const b = object(fixed.evaluation);
  const s = plain(b.solver);
  const sc = plain(s.config);
  const sourceCandidate =
    execution.root === 'source' ||
    (execution.root === 'project' && execution.editSource === true);
  if (execution.root === 'project' || sourceCandidate)
    delete plain(sc.runtime).path;
  const resources = plain(sc.resources);
  delete resources.path;
  if (!Object.keys(resources).length) delete sc.resources;
  // A temporary DSH profile location is local to the evaluation attempt.
  delete sc.dshhome;
  delete sc.dshprofile;
  s.config = sc;
  b.solver = s;
  const reasons: string[] = unresolved.map(
    (name) => `Service identity environment ${name} unavailable`,
  );
  if (!source) reasons.push('SDK source identity unavailable');
  if (!identity)
    reasons.push('SDK implementation/runtime identity unavailable');
  if (!solver) reasons.push('SDK solver provenance unavailable');
  const solverFixed = solver ? object(clone(solver)) : null;
  if (solverFixed) {
    if (solverFixed.harness === 'pi') delete solverFixed.artifact;
    if (
      solverFixed.runtimeRecipeContent &&
      solverFixed.runtimeSourceContent &&
      ['pi', 'deepagents', 'jiuwenswarm'].includes(String(solverFixed.harness))
    ) {
      // The installation also contains the editable resource tree. Source,
      // recipe, tool policy and dependency identities remain fixed.
      delete solverFixed.runtimeContent;
    }
    delete solverFixed.solverResourceContent;
    delete solverFixed.solverSkillCount;
    delete solverFixed.installation;
    if (sourceCandidate)
      for (const key of [
        'runtimeContent',
        'runtimeSourceContent',
        'runtimeArtifactContent',
        'runtimeRecipeContent',
      ])
        delete solverFixed[key];
  }
  return {
    protocol: 1,
    kind: 'agentbench',
    known: reasons.length === 0,
    reasons,
    fixed: {
      config: fixed,
      source,
      identity,
      solver: solverFixed,
      taskIds: run.taskIds ?? [],
      serviceResources: null,
      environments: Array.isArray(snapshot?.records)
        ? snapshot.records.map((v) =>
            environmentConditions(plain(object(v).environments)),
          )
        : [],
    },
    candidateFactors: [
      'candidateRef',
      'resourceDigest',
      'artifactDigest',
      ...(sourceCandidate ? ['runtimeSourceContent'] : []),
      ...(sourceCandidate && solver?.runtimeArtifactContent
        ? ['runtimeArtifactContent']
        : []),
    ],
  };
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
    if (
      resources !== null &&
      typeof resources === 'object' &&
      !Array.isArray(resources)
    ) {
      const effective = resources.effective;
      if (
        effective !== null &&
        typeof effective === 'object' &&
        !Array.isArray(effective) &&
        typeof effective.availableCpus === 'number' &&
        Number.isInteger(effective.availableCpus) &&
        effective.availableCpus > 0
      ) {
        // CPU placement varies per container; quality comparisons retain capacity.
        // Keep the actual CPU indices in the archived native snapshot.
        delete effective.cpusetCpus;
      }
    }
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
