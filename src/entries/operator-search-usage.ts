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

import { resolve } from 'node:path';
import {
  agentContract,
  memoryContract,
  operatorbenchContract,
  operatorProposerContract,
  operatorSummarizerContract,
  reflectionContract,
  type FactStore,
  type JsonObject,
  type JsonValue,
} from '../contracts/index.js';
import {
  ExperimentStore,
  ExperimentFiles,
} from '../runtime/storage/experiments.js';
import { optionalFact } from '../shared/optional-fact.js';

const supportStages = {
  [operatorSummarizerContract.id]: 'summary',
  [memoryContract.id]: 'memory',
  [reflectionContract.id]: 'reflection',
} as const;

type Stage =
  | 'propose'
  | 'repair'
  | 'diagnosis'
  | 'summary'
  | 'memory'
  | 'reflection';

function record(value?: JsonValue): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : undefined;
}

function elapsedMs(call: JsonObject): number | null {
  const { startedAt, finishedAt } = call;
  if (typeof startedAt !== 'string' || typeof finishedAt !== 'string')
    return null;
  const elapsed = Date.parse(finishedAt) - Date.parse(startedAt);
  return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null;
}

function reportedRound(call: JsonObject): number | undefined {
  const input = record(call.input);
  if (
    input?.phase === 'metrics' &&
    typeof input.round === 'number' &&
    Number.isSafeInteger(input.round) &&
    input.round > 0
  )
    return input.round;
}

function legacyRound(path: JsonValue | undefined): number | undefined {
  if (typeof path !== 'string') return;
  const match =
    /^steps\/(?:run_metrics\/then\/)?metrics_loop\/iteration-(\d+)\//.exec(
      path,
    );
  if (match) return Number(match[1]) + 1;
}

async function committedRounds(
  facts: FactStore,
  experimentId: string,
  output: JsonValue | undefined,
  hasReceipts: boolean,
): Promise<Set<number> | null> {
  const committed = new Set<number>();
  const rounds = record(output)?.metricsRounds;
  if (Array.isArray(rounds)) {
    for (const item of rounds) {
      const round = record(item)?.round;
      if (typeof round === 'number') committed.add(round);
    }
    return committed;
  }
  if (!hasReceipts) return null;
  const checkpoint = await optionalFact(facts, 'checkpoints', experimentId);
  if (checkpoint?.schemaVersion === 'rsi.strategy-head/v1') {
    const entries = record(record(checkpoint.active)?.state)?.metricsRounds;
    if (Array.isArray(entries))
      for (const item of entries) {
        const round = record(item)?.round;
        if (typeof round === 'number') committed.add(round);
      }
    return committed;
  }
  if (!checkpoint) return null;
  for (const [path, step] of Object.entries(record(checkpoint.journal) ?? {})) {
    if (!path.endsWith('/append_metric_round')) continue;
    const round = legacyRound(path);
    const appended = record(record(step)?.patch)?.metricsRounds;
    if (
      round !== undefined &&
      Array.isArray(appended) &&
      record(appended.at(-1))?.round === round
    )
      committed.add(round);
  }
  return committed;
}

function agentStage(
  input: JsonObject | undefined,
  parent: JsonObject,
): Stage | undefined {
  if (parent.contractId !== operatorProposerContract.id) {
    const id = String(parent.contractId);
    return Object.hasOwn(supportStages, id) ? supportStages[id] : undefined;
  }
  if (
    Array.isArray(input?.tools) &&
    input.tools.some((tool) => record(tool)?.name === 'submit_diagnosis')
  )
    return 'diagnosis';
  const action = record(parent.input)?.action;
  if (
    Array.isArray(input?.capture) &&
    input.capture.includes('candidate') &&
    (action === 'propose' || action === 'repair')
  )
    return action;
}

function agentUsage() {
  return {
    calls: 0,
    elapsedMs: 0,
    callsWithoutSessionId: 0,
    sessions: new Set<string>(),
  };
}

async function readOperatorSearchUsage(
  facts: ExperimentFiles,
  experimentId: string,
  output?: JsonValue,
): Promise<JsonObject> {
  const attempts = {
    propose: { calls: 0, candidatesCreated: 0 },
    repair: { calls: 0, candidatesCreated: 0 },
  };
  const profiles = { calls: 0, elapsedMs: 0 };
  const agentCalls = {
    propose: agentUsage(),
    repair: agentUsage(),
    diagnosis: agentUsage(),
    summary: agentUsage(),
    memory: agentUsage(),
    reflection: agentUsage(),
  };
  const roundReceipts = new Map<
    number,
    { calls: number; timedCalls: number; callElapsedMs: number }
  >();
  const parents = new Map<string, JsonObject>();
  const agents: JsonObject[] = [];
  const sessions = new Map<string, number | null>();
  for await (const call of facts.scan('calls')) {
    if (call.experimentId !== experimentId) continue;
    if (call.contractId === agentContract.id) {
      agents.push(call);
      continue;
    }
    if (call.parentCallId !== 'root' || typeof call.callId !== 'string')
      continue;
    parents.set(call.callId, call);
    const round = reportedRound(call);
    const session = call.sessionId;
    if (
      round !== undefined &&
      typeof session === 'string' &&
      session !== 'default'
    ) {
      const known = sessions.get(session);
      sessions.set(
        session,
        known === undefined || known === round ? round : null,
      );
    }
  }

  // Evaluations and selections can precede the call that identifies the
  // round. Associate them only when the Session has one unambiguous round.
  for (const call of parents.values()) {
    const round =
      reportedRound(call) ??
      legacyRound(call.path) ??
      sessions.get(String(call.sessionId));
    const elapsed = elapsedMs(call);
    if (typeof round === 'number') {
      const timing = roundReceipts.get(round) ?? {
        calls: 0,
        timedCalls: 0,
        callElapsedMs: 0,
      };
      ++timing.calls;
      if (elapsed !== null) {
        ++timing.timedCalls;
        timing.callElapsedMs += elapsed;
      }
      roundReceipts.set(round, timing);
    }
    const action = record(call.input)?.action;
    if (
      call.contractId === operatorProposerContract.id &&
      (action === 'propose' || action === 'repair')
    ) {
      ++attempts[action].calls;
      if (
        call.status === 'succeeded' &&
        record(call.output)?.status === 'created'
      )
        ++attempts[action].candidatesCreated;
    }
    if (call.contractId === operatorbenchContract.id && action === 'profile') {
      ++profiles.calls;
      profiles.elapsedMs += elapsed ?? 0;
    }
  }

  // Fact order is unrelated to execution order. Associate Agent calls after
  // reading their business-call receipts.
  for (const call of agents) {
    const parent = parents.get(String(call.parentCallId));
    if (!parent) continue;
    const stage = agentStage(record(call.input), parent);
    if (!stage) continue;
    const usage = agentCalls[stage];
    ++usage.calls;
    usage.elapsedMs += elapsedMs(call) ?? 0;
    const session = record(call.output)?.sessionId;
    if (typeof session === 'string' && session)
      usage.sessions.add(JSON.stringify([call.pluginId, session]));
    else ++usage.callsWithoutSessionId;
  }

  const committed = await committedRounds(
    facts,
    experimentId,
    output,
    roundReceipts.size > 0,
  );
  const rounds = new Set([...roundReceipts.keys(), ...(committed ?? [])]);
  return {
    proposals: attempts.propose,
    repairs: attempts.repair,
    profiles,
    metricsRounds: [...rounds]
      .sort((a, b) => a - b)
      .map((round) => {
        const timing = roundReceipts.get(round);
        return {
          round,
          committed: committed?.has(round) ?? null,
          calls: timing?.calls ?? 0,
          timedCalls: timing?.timedCalls ?? 0,
          callElapsedMs: timing?.timedCalls ? timing.callElapsedMs : null,
        };
      }),
    agentCalls: Object.fromEntries(
      Object.entries(agentCalls).map(([stage, { sessions, ...usage }]) => [
        stage,
        { ...usage, recordedSessions: sessions.size },
      ]),
    ),
  };
}

async function main(args: string[]): Promise<void> {
  const [id] = args;
  if (args.length !== 1 || !id)
    throw new Error('Usage: node operator-search-usage.js <experiment-id>');

  const facts = new ExperimentStore(resolve('.rsi')).forExperiment(id);
  const experiment = await optionalFact(facts, 'experiments', id);
  if (!experiment && !(await optionalFact(facts, 'watchdog-startups', id)))
    throw new Error(`Experiment ${id} not found in this workspace`);

  const operatorSearchUsage = await readOperatorSearchUsage(
    facts,
    id,
    experiment?.output,
  );
  console.log(JSON.stringify({ id, operatorSearchUsage }, null, 2));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
