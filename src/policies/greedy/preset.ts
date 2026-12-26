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

import { fileURLToPath } from 'node:url';
import type { JsonObject } from '../../contracts/json.js';
import { object, string } from '../../shared/json.js';
function usesAuthoredResources(config: JsonObject): boolean {
  const containsGrant = (v: unknown): boolean =>
    !!v &&
    typeof v === 'object' &&
    (Object.hasOwn(v, 'operations') || Object.values(v).some(containsGrant));
  return (
    config.strategy === 'test-source' ||
    config.research !== undefined ||
    containsGrant(config.editable)
  );
}

export function shorthandWorker(
  input: JsonObject,
  authored = usesAuthoredResources(object(input.optimization)),
) {
  const worker =
    typeof input.worker === 'object'
      ? structuredClone(object(input.worker))
      : input.worker === undefined && !authored
        ? {}
        : { plugin: input.worker ?? 'agent.pi' };
  if (authored) {
    if (worker.plugin !== 'agent.pi')
      throw new Error(
        'Authored proposals require the text-only agent.pi worker. The target Solver is independent.',
      );
    worker.config = { ...object(worker.config ?? {}), textOnly: true };
  }
  return worker;
}

// policy.yaml owns normal worker, evidence and prompt defaults. Only specialize
// the proposal shape and tool restrictions needed by this editable target.
export function proposalBindings(
  input: JsonObject,
  optimization: JsonObject,
  application: JsonObject,
  filesMode: boolean,
) {
  const authored =
    !!application.resourceOperations ||
    optimization.strategy === 'test-source' ||
    optimization.research !== undefined;
  if (authored && !filesMode)
    throw new Error('Use named resource operations for text research');
  const worker = shorthandWorker(input, authored);
  if (authored) application.authoredResources = true;
  return {
    agent: worker,
    proposer: {
      config: {
        delivery: authored ? 'authored' : filesMode ? 'files' : 'skill',
        ...(optimization.harnessEvidence !== undefined
          ? { harnessEvidence: optimization.harnessEvidence }
          : {}),
        ...(optimization.evidenceFocus !== undefined
          ? { evidenceFocus: optimization.evidenceFocus }
          : {}),
        ...(!filesMode
          ? { prompt: fileURLToPath(new URL('./skill.md', import.meta.url)) }
          : {}),
        ...(optimization.research === undefined
          ? {}
          : { research: object(optimization.research) }),
      },
    },
  };
}

export function greedyConfig(
  optimization: JsonObject,
  benchmark: JsonObject,
  run: JsonObject,
  iterations: JsonObject[string] | undefined,
) {
  return {
    goal:
      optimization.goal ??
      'Improve accuracy on similar ' + string(benchmark.name) + ' tasks.',
    maxRounds: iterations ?? 1,
    unitIds: run.unitIds ?? [],
  };
}
