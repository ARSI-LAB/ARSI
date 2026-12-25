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
  AgentObservation,
  AgentProcessLauncher,
  RuntimeContext,
} from '../../../contracts/index.js';
import type { AgentToolEndpoint } from './tool-server.js';
import { redactText } from '../../../shared/secrets.js';

export function nativeDiagnostics(
  context: RuntimeContext,
  diagnosticValues: readonly string[],
  endpoint?: AgentToolEndpoint,
): {
  launch: AgentProcessLauncher;
  record: (observation: AgentObservation) => void;
  redact: (message: string) => string;
} {
  // Some adapters serialize native errors into diagnostic strings.
  const authorization = endpoint?.headers.Authorization;
  const secrets = authorization
    ? [
        ...diagnosticValues,
        authorization,
        authorization.slice('Bearer '.length),
      ]
    : diagnosticValues;
  const values = [
    ...new Set(
      secrets.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]),
    ),
  ].sort((a, b) => b.length - a.length);
  const redact = (message: string): string => redactText(message, values);
  return {
    launch: (spec, onLine) =>
      context.runAgentProcess(
        values.length ? { ...spec, diagnosticValues: values } : spec,
        onLine,
      ),
    record(observation) {
      let { event } = observation;
      if (event.type === 'run.finished' && event.error !== undefined)
        event = { ...event, error: redact(event.error) };
      else if (event.type === 'observation.gap')
        event = { ...event, reason: redact(event.reason) };
      context.event.emit('rsi/agent-observation', { ...observation, event });
    },
    redact,
  };
}
