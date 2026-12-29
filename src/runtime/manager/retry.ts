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
import type { Policy } from '../policy/policy.js';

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
    (receipt.revisionRef ?? null) === revisionRef &&
    receipt.agentBindingDigest === digest(binding.config) &&
    digest({ ...saved, cwd: receipt.agentProjectArtifactRef ?? saved.cwd }) ===
      digest({ ...input, cwd: projectRef ?? input.cwd })
  );
}

function stepShape(value: JsonValue, requirements: JsonObject): JsonValue {
  if (!Array.isArray(value)) throw new Error('Invalid locked Policy steps');
  return value.map((raw) => {
    const step = object(raw);
    const shape: JsonObject = { id: step.id!, type: step.type! };
    if (step.type === 'invoke')
      shape.contract = object(requirements[string(step.use)]).contract!;
    if (step.type === 'if') {
      shape.then = stepShape(object(step.then).steps!, requirements);
      shape.else = stepShape(object(step.else).steps!, requirements);
    }
    if (step.type === 'loop' || step.type === 'foreach')
      shape.steps = stepShape(step.steps!, requirements);
    return shape;
  });
}

export function assertRetryShape(locked: JsonObject, policy: Policy): void {
  if (policy.isTypescript || object(locked.policy).typescript !== undefined) {
    if (digest(locked.policy) !== digest(policy.toJSON()))
      throw new Error('Retry requires the locked TS Policy');
    return;
  }
  const shape = (declaration: JsonObject): JsonObject => {
    const requirements = object(declaration.require);
    return {
      requirements,
      steps: stepShape(declaration.steps!, requirements),
    };
  };
  if (digest(shape(object(locked.policy))) !== digest(shape(policy.toJSON())))
    throw new Error(
      'Retry requires the same Policy shape (steps and plugin contracts)',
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
  if (
    receipt.contractId === agentContract.id &&
    receipt.agentDeliveryKey === id
  ) {
    const journal = await optionalFact(facts, 'agent-delivery', id);
    if (
      journal &&
      journal.experimentId === receipt.experimentId &&
      journal.phase === 'sealed' &&
      typeof journal.traceAttemptId === 'string' &&
      journal.result !== undefined
    )
      return;
  }
  throw Object.assign(
    new Error('Cannot resume a Strategy with an unconfirmed outcome for ' + id),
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
      if (!rootCallId) await reconcileStrategyCall(facts, call);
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
  const journal = restore ? object(restore.journal) : {};
  return [...(calls?.entries() ?? [])]
    .filter(([path, call]) => {
      const entry = journal[path];
      if (path === 'initialize')
        return hasInitialCandidate && call.status === 'succeeded';
      if (!entry || object(object(entry).result).kind !== 'completed')
        return false;
      return call.status === 'succeeded' || isHandledEvolutionFailure(call);
    })
    .map(([, call]) => call);
}
