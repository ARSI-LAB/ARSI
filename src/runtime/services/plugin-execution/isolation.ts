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

import type { IsolationRequest } from '../../../contracts/plugin-evolution.js';
export type IsolationReport = {
  backend: string;
  version: string;
  supported: string[];
  effective: string[];
  configuration: string;
};
export function requireIsolation(
  request: IsolationRequest,
  report: IsolationReport,
): void {
  const required = new Set(request.minimumIsolation);
  if (request.trust === 'untrusted')
    for (const guarantee of [
      'separateProcess',
      'hostileCode',
      'filesystem',
      'network',
      'processContainment',
      'resourceLimits',
      'secretIsolation',
    ])
      required.add(guarantee);
  const missing = [...required].filter(
    (k) => !report.supported.includes(k) || !report.effective.includes(k),
  );
  if (
    !report.configuration ||
    !report.backend ||
    !report.version ||
    missing.length
  )
    throw new Error(
      'pluginRuntime.execution.minimumIsolation: insufficient isolation ' +
        missing.join(', '),
    );
}
export function processIsolation(): IsolationReport {
  return {
    backend: 'in-process',
    version: process.versions.node,
    supported: [],
    effective: [],
    configuration: 'runtime-shared-process-v1',
  };
}
