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

import { isPrivateRecord } from '../../shared/secrets.js';
import { attemptKey, type HistoryIndex } from '../storage/history.js';
import { scopeFacts } from '../storage/experiments.js';
import type { FactStore, JsonObject } from '../../contracts/index.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { canonical, object, string, strings } from '../../shared/json.js';
import type {
  WorkerExit,
  WorkerRequest,
  WorkerCrash,
  WorkerResult,
} from './process.js';

/** Diagnosis needs every unfinished or unsuccessful receipt, including nested plugin calls. */
export async function interruptedCalls(
  facts: FactStore,
  id: string,
): Promise<string[]> {
  const store = scopeFacts(facts, id);
  const calls = store.index
    ? (await store.index()).calls.values()
    : store.scan
      ? store.scan('calls')
      : await store.list('calls');
  const interrupted: string[] = [];
  for await (const call of calls) {
    if (
      call.experimentId === id &&
      call.status !== 'succeeded' &&
      typeof call.callId === 'string'
    )
      interrupted.push(call.callId);
  }
  return interrupted;
}

/** Project only the affected calls and their immediate recovery evidence.
 * Use the original parent attempt even if that call has since been retried. */
export async function incidentReceipts(
  index: HistoryIndex,
  facts: FactStore,
  experimentId: string,
  ids: string[],
  redact: (text: string) => string,
): Promise<JsonObject[]> {
  const releases = new Map<string, JsonObject>();
  for (const [key, call] of index.attempts) {
    if (
      call.experimentId !== experimentId ||
      call.bindingId !== '_application' ||
      call.path !== 'release' ||
      isPrivateRecord(call)
    )
      continue;
    const parent = index.parents.get(key);
    const instance = instanceId(call);
    const output = call.output;
    if (
      output &&
      typeof output === 'object' &&
      !Array.isArray(output) &&
      output.instanceId !== undefined &&
      output.instanceId !== instance
    )
      continue;
    if (parent && instance)
      releases.set(JSON.stringify([parent, instance]), call);
  }

  function instanceId(call: JsonObject): string | undefined {
    const input = call.input;
    if (
      input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      typeof input.instanceId === 'string'
    )
      return input.instanceId;
  }

  async function summary(call: JsonObject): Promise<JsonObject> {
    const error = call.error ?? call.errorPreview;
    const result: JsonObject = {
      callId: string(call.callId),
      attemptId: attemptKey(call),
      bindingId: call.bindingId ?? null,
      status: call.status ?? null,
      ...(typeof error === 'string' && {
        errorPreview: redact(error).slice(0, 1024),
      }),
    };
    // An SDK exception can carry a partial measurement on the receipt
    // itself even though there is no successful output.
    const output = call.output ?? call.outputLinks;
    const ref =
      output && typeof output === 'object' && !Array.isArray(output)
        ? isPrivateRecord(output)
          ? undefined
          : output.measurementRef
        : call.measurementRef;
    if (
      typeof ref !== 'string' ||
      index.objects.get('measurements')?.get(ref)?.attemptId !==
        result.attemptId
    )
      return result;
    try {
      const measurement = await facts.read('measurements', ref);
      if (
        measurement.experimentId === experimentId &&
        measurement.callId === call.callId &&
        !isPrivateRecord(measurement)
      )
        result.measurement = {
          ref,
          status: measurement.status ?? null,
          coverage: measurement.coverage ?? null,
        };
    } catch (error) {
      // Committed storage links wrap ENOENT as a cause. Keep the other
      // receipts visible without treating missing evidence as a result.
      const missing = error instanceof Error ? (error.cause ?? error) : error;
      if (
        !(
          missing instanceof Error &&
          'code' in missing &&
          missing.code === 'ENOENT'
        )
      )
        throw error;
      result.measurement = { ref, unavailable: true };
    }
    return result;
  }

  const results: JsonObject[] = [];
  for (const callId of new Set(ids)) {
    const call = index.calls.get(callId);
    if (!call || call.experimentId !== experimentId || isPrivateRecord(call)) {
      results.push({ callId, unavailable: true });
      continue;
    }
    const result = await summary(call);
    const key = index.parents.get(attemptKey(call));
    const parent = key && index.attempts.get(key);
    if (
      parent &&
      parent.experimentId === experimentId &&
      !isPrivateRecord(parent)
    ) {
      result.parent = await summary(parent);
      const instance = instanceId(call);
      if (
        call.bindingId === '_application' &&
        call.path === 'acquire' &&
        instance
      ) {
        const release = releases.get(JSON.stringify([key, instance]));
        result.release = release ? await summary(release) : null;
      }
    }
    results.push(result);
  }
  return results;
}

export async function interruptedAttempts(
  facts: FactStore,
  ids: string[],
): Promise<JsonObject> {
  const attempts: JsonObject = {};
  for (const id of ids) {
    const receipt = await optionalFact(facts, 'calls', id);
    if (receipt && receipt.status !== 'succeeded')
      attempts[id] = attemptKey(receipt);
  }
  return attempts;
}

export async function passedInterruptedCalls(
  facts: FactStore,
  attempts: JsonObject,
): Promise<boolean> {
  if (!Object.keys(attempts).length) return false;
  for (const [id, previous] of Object.entries(attempts)) {
    const receipt = await optionalFact(facts, 'calls', id);
    if (receipt?.status !== 'succeeded' || attemptKey(receipt) === previous)
      return false;
  }
  return true;
}

/** The worker owns live incidents until exit; the guardian owns process recovery. */
export async function readWatchdog(
  facts: Pick<FactStore, 'read'>,
  id: string,
): Promise<JsonObject[]> {
  const saved = await optionalFact(facts, 'watchdog', id);
  if (!saved) return [];
  if (!Array.isArray(saved.incidents))
    throw new Error('Invalid Watchdog history');
  return saved.incidents.map((item) => object(item, 'Watchdog incident'));
}

export async function saveIncident(
  facts: FactStore,
  id: string,
  incident: JsonObject,
): Promise<void> {
  const incidents = await readWatchdog(facts, id);
  const previous = incidents.find((row) => row.id === incident.id);
  const scoped = scopeFacts(facts, id);
  const index = await scoped.index?.();
  const receipts: JsonObject = {};
  for (const callId of new Set([
    ...strings(incident.interruptedCalls ?? []),
    ...Object.keys(object(incident.interruptedAttempts ?? {})),
  ])) {
    const receipt = index?.calls.get(callId);
    if (receipt && receipt.experimentId === id)
      receipts[callId] = attemptKey(receipt);
  }
  const progress = {
    receipts,
    outcome: incident.outcome ?? null,
    decision: incident.decision ?? null,
    replayProgress: incident.replayProgress ?? null,
    attemptId: incident.attemptId ?? null,
  };
  const updates = Array.isArray(previous?.recoveryHistory)
    ? previous.recoveryHistory
    : [];
  if (!updates.length || canonical(updates.at(-1)!) !== canonical(progress))
    updates.push(progress);
  if (previous) Object.assign(previous, incident, { recoveryHistory: updates });
  else incidents.push({ ...incident, recoveryHistory: updates });
  await facts.write('watchdog', id, { experimentId: id, incidents });
  const { projectIncident } = await import('../evolution/session-history.js');
  await projectIncident(scoped, id);
}

async function finishAttempt(
  facts: FactStore,
  id: string,
  incident: JsonObject,
  end: WorkerExit,
  cancelled: boolean,
  redact: (text: string) => string,
): Promise<void> {
  const { outcome } = end;
  incident.outcome = cancelled
    ? 'cancelled'
    : outcome.status === 'completed'
      ? outcome.result.status
      : end.business
        ? (end.terminal ?? 'interrupted')
        : 'blocked';
  if (outcome.status === 'blocked') incident.error = redact(outcome.error);
  if (
    end.business &&
    ['retry', 'request-repair'].includes(String(incident.decision))
  ) {
    // This worker loaded the Recipe under its private environment and, on
    // resume, passed the Manager's definition and checkpoint checks.
    if (typeof incident.candidateSettings === 'string')
      incident.settings = incident.candidateSettings;
    incident.replayProgress = (await passedInterruptedCalls(
      scopeFacts(facts, id),
      object(incident.interruptedAttempts ?? {}),
    ).catch(() => false))
      ? 'previous calls succeeded'
      : outcome.status === 'completed' && outcome.result.status === 'succeeded'
        ? 'experiment completed'
        : 'unconfirmed';
  }
  incident.finishedAt = new Date().toISOString();
  await saveIncident(facts, id, incident);
}

type AttemptOutcome =
  | Exclude<WorkerResult, { status: 'retry' }>
  | (WorkerCrash & { settings: string })
  | { status: 'retry'; incident: JsonObject; settings: string };

/** Reconcile only this attempt's durable decision when IPC ended before delivery. */
async function recoverDecision(
  facts: FactStore,
  id: string,
  incident: JsonObject,
  cancelled: boolean,
): Promise<WorkerResult | undefined> {
  if (
    incident.outcome === 'resuming' &&
    ['retry', 'request-repair'].includes(String(incident.decision))
  )
    return { status: 'retry', incidentId: string(incident.id) };
  if (incident.outcome === 'diagnosing') {
    incident.outcome = cancelled ? 'cancelled' : 'blocked';
    incident.error = 'Watchdog diagnosis was interrupted before a decision';
    incident.finishedAt = new Date().toISOString();
    await saveIncident(facts, id, incident);
  }
  if (incident.outcome === 'blocked')
    return {
      status: 'blocked',
      error: String(incident.error ?? 'Watchdog blocked: ' + incident.reason),
    };
}

/** The previous retry is settled only once its worker has exited. A new retry
 * must reference a committed decision before its settings can be handed off. */
export async function settleAttempt(
  facts: FactStore,
  request: WorkerRequest,
  replay: JsonObject | undefined,
  end: WorkerExit,
  signal: AbortSignal,
  redact: (text: string) => string,
): Promise<AttemptOutcome> {
  const { id, incident, attemptId } = request;
  let { outcome } = end;
  const history =
    incident || outcome.status === 'retry' || outcome.status === 'crashed'
      ? await readWatchdog(facts, id)
      : [];
  const prior = incident
    ? (history.find((item) => item.id === incident.id) ?? incident)
    : replay;
  if (outcome.status === 'crashed') {
    const interrupted =
      history
        .slice()
        .reverse()
        .find((item) => item.attemptId === attemptId) ??
      (!end.business && incident ? prior : undefined);
    if (interrupted)
      outcome =
        (await recoverDecision(facts, id, interrupted, signal.aborted)) ??
        outcome;
  }
  const cancelled =
    signal.aborted ||
    outcome.status === 'cancelled' ||
    end.terminal === 'cancelled';
  if (
    prior &&
    (outcome.status !== 'retry' || outcome.incidentId !== prior.id)
  ) {
    await finishAttempt(facts, id, prior, end, cancelled, redact);
  }
  const activeSettings = string(prior?.settings ?? request.settings);
  if (outcome.status !== 'retry') {
    if (cancelled) return { status: 'cancelled' };
    return outcome.status === 'crashed'
      ? { ...outcome, settings: activeSettings }
      : outcome;
  }
  const incidentId = outcome.incidentId;
  const next = history.find((item) => item.id === incidentId);
  if (
    !next ||
    !['retry', 'request-repair'].includes(String(next.decision)) ||
    next.outcome !== 'resuming' ||
    (next.attemptId !== attemptId && next.id !== incident?.id)
  )
    throw new Error('Watchdog retry has no matching committed decision');
  if (cancelled || signal.aborted) {
    next.outcome = 'cancelled';
    next.finishedAt = new Date().toISOString();
    await saveIncident(facts, id, next);
    return { status: 'cancelled' };
  }
  // A crash diagnosis can repair the environment before any experiment record exists.
  const settings = next.candidateSettings ?? activeSettings;
  return { status: 'retry', incident: next, settings: string(settings) };
}
