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
  AgentInput,
  AgentObservation,
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../../contracts/index.js';
import { digest } from '../../../shared/json.js';
import type { PublishToolFile } from './tool-files.js';

/** Only the Runtime may attach extra tools or reference data after admission. */
export function assertAgentAdmission(
  request: AgentInput,
  admitted: AgentInput,
): void {
  if (
    digest(admitted.tools ?? []) !== digest(request.tools ?? []) ||
    digest(admitted.capture ?? []) !== digest(request.capture ?? [])
  )
    throw new Error(
      'Agent admission cannot change the business tools or capture directories',
    );
  if ('memory' in request || 'memory' in admitted)
    throw new Error('Inline Memory is not accepted.');
}

// Usage payloads stay in the Agent trace. The round and call ID locate the
// original records without summing incompatible cumulative and incremental data.
export type DeliveryMetrics = {
  rounds: {
    callId: string;
    round: number;
    supplement: boolean;
    resumedSession: boolean;
    returnedSession: boolean;
    usageReports: number;
    durationMs?: number;
  }[];
  journalWrites: number;
  journalBytes: number;
  journalMs: number;
};

/** Scoped Runtime tools return data directly and never enter the business tool call list. */
export const runtimeTools = Symbol('Runtime tools');
export interface RuntimeTools {
  /** Whether file paths belong to the caller's task or an independent Agent project. */
  readonly project?: 'task' | 'independent';
  /** Disambiguate otherwise identical requests that depend on different tool data. */
  readonly replayKey?: string;
  /** Optional per-invocation diagnostics, independent of call and tool budgets. */
  readonly deliveryMetrics?: DeliveryMetrics;
  /** Bind direct Agent tools only once their exact attempt has been admitted. */
  bindAttempt?(receipt: JsonObject): void;
  /** Describe only scoped tools available in this fresh backend session. */
  initialGuidance?(available: (name: string) => boolean): string | undefined;
  beforeLaunch?(): void;
  usage?(observation: AgentObservation, round: number): void;
  settleUsage?(context: RuntimeContext): Promise<void>;
  /** State needed when a delivery resumes before a call receipt has been published. */
  checkpoint?(confirmed?: JsonObject): JsonObject | undefined;
  restoreReceipt?(metadata: JsonObject): void;
  receiptMetadata?(
    bindingId: string,
    input: JsonObject,
  ): JsonObject | undefined;
  handles(name: string): boolean;
  execute(
    name: string,
    input: JsonObject,
    validate: (raw: unknown) => void,
    signal: AbortSignal,
    publish: PublishToolFile,
  ): Promise<JsonValue>;
}
export function activeTools(
  ctx: RuntimeContext & { [runtimeTools]?: RuntimeTools },
): RuntimeTools | undefined {
  return ctx[runtimeTools];
}
