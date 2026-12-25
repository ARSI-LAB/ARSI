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

/** A business rejection with no outstanding side effects. The owning caller may
 * handle it; an unhandled top-level rejection still fails the experiment.
 * Never use this for cancellation, infrastructure failure or uncertain cleanup.
 */
export class OperationRejectedError extends Error {
  override readonly name: string = 'OperationRejectedError';
}

/** A backend returned an invalid terminal response. */
export class AgentOutputError extends Error {
  override readonly name: string = 'AgentOutputError';
}

export function isConfirmedAgentOutputError(
  error: unknown,
): error is AgentOutputError {
  return (
    error instanceof AgentOutputError &&
    (!('status' in error) || error.status === 'failed')
  );
}

/** All permitted rounds settled without the business plugin's required delivery. */
export class AgentDeliveryIncompleteError extends OperationRejectedError {
  override readonly name = 'AgentDeliveryIncompleteError';
}

/** A backend confirmed before execution that the saved native session cannot be resumed. */
export class AgentSessionUnavailableError extends Error {
  override readonly name = 'AgentSessionUnavailableError';
}
