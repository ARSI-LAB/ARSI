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
  Binding,
  FactStore,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { agentContract } from '../../contracts/plugin-types/agent.js';
import { isHandledEvolutionFailure } from '../evolution/records.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { digest, object, string } from '../../shared/json.js';

export function agentReplayKey(
  binding: string,
  parentCallId: string,
  input: JsonObject,
  projectArtifactRef: string,
  toolKey?: string,
): string {
  return (
    'agent/' +
    digest({
      binding,
      parentCallId,
      ...(toolKey ? { toolKey } : {}),
      input: { ...input, cwd: projectArtifactRef },
    })
  );
}

/** A stable call path routes retries into one receipt. Reuse only the admitted Agent request. */
export function matchesAgentAttempt(
  receipt: JsonObject,
  bindingId: string,
  binding: Binding,
  revisionRef: JsonValue,
  input: JsonObject,
  projectRef: string | undefined,
): boolean {
  const saved = object(receipt.input);
  return (
    receipt.bindingId === bindingId &&
    receipt.pluginId === binding.plugin &&
    (receipt.policyRevisionRef ?? null) === revisionRef &&
    receipt.agentBindingDigest === digest(binding.config) &&
    digest({ ...saved, cwd: receipt.agentProjectArtifactRef ?? saved.cwd }) ===
      digest({ ...input, cwd: projectRef ?? input.cwd })
  );
}

/**
 * Exact operation IDs are the only authority for uncertain independent calls.
 * A resumed strategy can skip this branch, so reconcile before entering it.
 */
async function reconcileStrategyCall(
  facts: FactStore,
  receipt: JsonObject,
): Promise<void> {
  if (receipt.status !== 'unknown' && receipt.status !== 'running') return;
  const id = string(receipt.callId);
  const current = await optionalFact(facts, 'calls', id);
  if (
    current &&
    current.callId === id &&
    current.experimentId === receipt.experimentId &&
    current.attemptId === receipt.attemptId &&
    current.bindingId === receipt.bindingId &&
    current.parentCallId === receipt.parentCallId &&
    current.strategyCall === true &&
    (current.status === 'succeeded' ||
      current.status === 'failed' ||
      current.status === 'cancelled')
  )
    return;
  throw Object.assign(
    new Error('Cannot resume a Strategy with an unconfirmed outcome for ' + id),
    { status: 'unknown' },
  );
}

/**
 * Only interrupted deliveries can cross a Strategy attempt. Their original
 * operation key owns the journal. A completed sample is never a retry ticket.
 */
async function interruptedAgent(
  facts: FactStore,
  call: JsonObject,
): Promise<boolean> {
  if (
    call.status === 'succeeded' ||
    call.policyRejection ||
    call.contractId !== agentContract.id
  )
    return false;
  const id = string(call.callId);
  if (call.agentDeliveryKey !== id) return false;
  const journal = await optionalFact(facts, 'agent-delivery', id);
  if (!journal) {
    if (call.status === 'unknown')
      throw Object.assign(
        new Error(
          'Cannot resume an Agent call with an unconfirmed execution outcome',
        ),
        { status: 'unknown' },
      );
    // The running journal precedes every launch. A receipt on its own
    // therefore describes an interrupted admission with no external effect.
    return call.status === 'running';
  }
  if (journal.experimentId !== call.experimentId)
    throw new Error('Agent delivery recovery identity mismatch');
  const { cwd: _cwd, capture = [], ...task } = object(call.input);
  if (
    call.agentProjectArtifactRef &&
    journal.taskDigest !==
      digest({
        ...task,
        capture,
        inputProjectRef: call.agentProjectArtifactRef,
      })
  )
    throw new Error('Agent delivery recovery identity mismatch');
  if (journal.phase === 'sealed' || journal.phase === 'returned') {
    const trace =
      journal.phase === 'sealed'
        ? journal.traceAttemptId
        : object(journal.returned).traceAttemptId;
    if (
      (trace !== id &&
        !(
          typeof trace === 'string' &&
          trace.startsWith(id + '-') &&
          /^[a-f0-9]{24}$/.test(trace.slice(id.length + 1))
        )) ||
      (journal.phase === 'sealed' && !journal.result)
    )
      throw new Error(
        'Agent delivery receipt does not match its original operation',
      );
    return true;
  }
  if (journal.phase === 'settled') return true;
  throw Object.assign(
    new Error(
      'Previous Agent round did not settle; outcome remains unconfirmed',
    ),
    { status: 'unknown' },
  );
}

/** Index replayable control operations and reconcile independent Strategy calls. */
export async function readRetryCalls(
  facts: FactStore,
  id: string,
  rootCallId?: string,
): Promise<ReadonlyMap<string, JsonObject>> {
  const receipts = new Map<string, JsonObject>();
  const calls = facts.scan ? facts.scan('calls') : await facts.list('calls');
  for await (const call of calls) {
    const { path } = call;
    if (call.experimentId !== id) continue;
    if (call.strategyCall === true) {
      if (!rootCallId) {
        if (await interruptedAgent(facts, call))
          receipts.set('delivery/' + string(call.callId), call);
        else await reconcileStrategyCall(facts, call);
      }
      continue;
    }
    if (typeof path !== 'string') continue;
    if (
      rootCallId &&
      call.callId !== rootCallId &&
      call.parentCallId !== rootCallId
    )
      continue;
    const nestedAgent =
      call.contractId === agentContract.id && path.startsWith('agent/');
    const policy =
      call.parentCallId === 'root' &&
      (path.startsWith('steps/') ||
        path.startsWith('evolution/') ||
        path === 'initialize');
    if (!nestedAgent && !policy) continue;
    if (receipts.has(path))
      throw new Error(
        `Multiple call receipts for ${nestedAgent ? 'Agent' : 'Policy'} path ${path}`,
      );
    receipts.set(path, call);
  }
  return receipts;
}

export function checkpointedCalls(
  calls: ReadonlyMap<string, JsonObject> | undefined,
  restore: JsonObject | undefined,
  hasInitialCandidate: boolean,
): JsonObject[] {
  const delivered = new Set(
    Array.isArray(restore?.delivered) ? restore.delivered : [],
  );
  return [...(calls?.entries() ?? [])]
    .filter(([path, call]) => {
      if (path === 'initialize')
        return hasInitialCandidate && call.status === 'succeeded';
      if (!delivered.has(path)) return false;
      return call.status === 'succeeded' || isHandledEvolutionFailure(call);
    })
    .map(([, call]) => call);
}
