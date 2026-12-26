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

import {
  parseFileTree,
  type EvaluationProtocol,
  type JsonObject,
} from '../../src/contracts/index.js';
import { object, strings, string, digest } from '../../src/shared/json.js';
import { validate } from '../../src/shared/schema.js';
import { evaluationProtocolSchema } from '../../src/contracts/evaluation-protocol.js';
import {
  filesByPath,
  changedFilePaths,
} from '../../src/shared/file-tree-diff.js';
import { assertDefinitionLock } from '../../src/runtime/manager/definition-lock.js';
import { verifyOfficialResult } from '../../src/runtime/manager/official-evaluation.js';
import { ExperimentStore } from '../../src/runtime/storage/experiments.js';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { attemptKey } from '../../src/runtime/storage/history.js';
import type {
  Phase,
  RunReceipt,
  OfficeProtocol,
} from './adaptive-office-report.js';

function rows(value: unknown): JsonObject[] {
  if (!Array.isArray(value))
    throw new Error('Expected an array of G3 receipts');
  return value.map((v) => object(v));
}
function checkProtocol(raw: unknown): asserts raw is EvaluationProtocol {
  validate(evaluationProtocolSchema, raw, 'G3 registered protocol');
}
function numeric(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error('Missing G3 score');
  return value;
}
/** Reopen committed results. The report does no evaluation and never chooses a new incumbent. */
export async function readOfficeRun(
  directory: string,
  id: string,
  phase: Phase,
  expected: OfficeProtocol,
): Promise<RunReceipt> {
  const store = new ExperimentStore(directory);
  const experiment = store.forExperiment(id);
  const observations = new ObservationQueries(
    store,
    (key) => store.forExperiment(key).artifacts,
    directory,
  );
  const snapshot = await observations.adaptive(id);
  const lock = await experiment.read('definitions', id);
  assertDefinitionLock(lock);
  const declaration = object(lock.recipe).evaluationProtocol;
  checkProtocol(declaration);
  const protocol = declaration;
  const { digest: stateDigest, ...state } = await experiment.read(
    'official',
    id,
  );
  const trust = string(object(lock.trust).digest);
  if (
    digest(state) !== stateDigest ||
    state.lock !== trust ||
    state.experimentId !== id ||
    digest(protocol) !== expected.digest
  )
    throw new Error('Invalid G3 evaluation identity');
  const calls = await experiment.list('calls');
  const byId = new Map(calls.map((c) => [c.callId, c]));
  const { artifacts } = experiment;
  const skills = new Set<string>();
  const submissions = strings(state.submitted);
  for (const ref of submissions) {
    const candidate = await experiment.read('candidates', ref);
    if (typeof candidate.parentRef !== 'string') continue;
    const parent = await experiment.read('candidates', candidate.parentRef);
    const before = parseFileTree(
      await artifacts.readJson(string(parent.artifactRef)),
    );
    const after = parseFileTree(
      await artifacts.readJson(string(candidate.artifactRef)),
    );
    for (const path of changedFilePaths(
      filesByPath(before.files),
      filesByPath(after.files),
    ))
      skills.add(path);
  }
  async function score(
    measurement: string,
    official?: {
      candidate: string;
      split: 'validation' | 'test';
      receipt: JsonObject;
    },
  ) {
    const m = await experiment.read('measurements', measurement);
    const candidate = string(m.candidateRef);
    const items = object(await artifacts.readJson(string(m.itemsRef)));
    const call = byId.get(m.callId);
    if (
      !call ||
      call.status !== 'succeeded' ||
      call.protocolDigest !== expected.digest ||
      object(call.output).measurementRef !== measurement ||
      m.itemsRef !== 'artifact:' + digest(items)
    )
      throw new Error('Unconfirmed G3 measurement');
    if (official) {
      const c = await experiment.read('candidates', official.candidate);
      const artifactRef = string(c.artifactRef);
      if (
        artifactRef !==
        'artifact:' + digest(await artifacts.readJson(artifactRef))
      )
        throw new Error('Invalid G3 candidate');
      const verified = verifyOfficialResult(
        {
          split: official.split,
          repeat: 0,
          protocol,
          lock: trust,
          candidateRef: official.candidate,
          artifactRef,
          experimentId: id,
        },
        { measurement: m, call, items },
      );
      if (digest(verified) !== digest(official.receipt))
        throw new Error('Mismatched G3 assignment');
    }
    const all = rows(items.items);
    return {
      measurement,
      candidate,
      ids: all.map((i) => string(i.id)),
      rewards: all.map((i) => {
        const metrics = object(i.metrics);
        return numeric(
          object(object(metrics['reward.reward'] ?? metrics.score).value).value,
        );
      }),
    };
  }
  const decisions: RunReceipt['decisions'] = [];
  for (const decision of rows(state.decisions)) {
    const [receipt, ...others] = rows(decision.receipts);
    if (!receipt || others.length || decision.score !== receipt.score)
      throw new Error('Invalid G3 adoption evidence');
    const verified = await score(string(receipt.measurementRef), {
      candidate: string(decision.candidateRef),
      split: 'validation',
      receipt,
    });
    decisions.push({ ...verified, incumbent: string(decision.incumbentRef) });
  }
  const final = rows(state.test);
  const chosen = decisions.at(-1);
  if (final.length > 1) throw new Error('Multiple held-out runs');
  const test =
    state.frozen === true && final[0] && chosen
      ? await score(string(final[0].measurementRef), {
          candidate: chosen.incumbent,
          split: 'test',
          receipt: final[0],
        })
      : undefined;
  const training: RunReceipt['training'] = [];
  for (const call of calls) {
    if (
      call.bindingId === 'evaluator' &&
      call.status === 'succeeded' &&
      call.contractId === 'contract.agentbench'
    )
      training.push(await score(string(object(call.output).measurementRef)));
  }
  const reads = await experiment.list('plugin-reads');
  function directedEvidence(
    call: JsonObject,
    consumer: JsonObject,
    candidate: string,
  ) {
    const round = string(consumer.path).slice(
      0,
      string(consumer.path).lastIndexOf('/'),
    );
    const train = calls.find(
      (c) =>
        c.path === round + '/train' &&
        c.status === 'succeeded' &&
        c.bindingId === 'evaluator',
    );
    const measurement = train && object(train.output).measurementRef;
    if (
      typeof measurement !== 'string' ||
      consumer.policyRevisionRef !== call.policyRevisionRef ||
      !strings(call.policySources ?? []).includes(round + '/train') ||
      !reads.some(
        (r) =>
          r.callId === call.callId &&
          r.attempt === (call.recoveredFrom ?? call.callId) &&
          r.experimentId === id &&
          r.view === 'training-summary' &&
          strings(r.refs).includes(measurement),
      )
    )
      return {};
    const input = object(consumer.input);
    const agent = calls.find(
      (c) =>
        c.parentCallId === consumer.callId &&
        c.contractId === 'contract.agent' &&
        c.status === 'succeeded' &&
        typeof input.goal === 'string' &&
        input.goal.length > 0 &&
        String(object(c.input).message).includes(input.goal),
    );
    const published = calls.some(
      (c) =>
        c.parentCallId === consumer.callId &&
        c.bindingId === '_application' &&
        c.status === 'succeeded' &&
        object(c.input).action === 'commit' &&
        object(c.output).candidateRef === candidate,
    );
    if (!agent || !published) return {};
    return {
      agentCall: string(agent.callId),
      trainingMeasurement: measurement,
    };
  }
  const plugins: RunReceipt['plugins'] = [];
  const revisions = rows(snapshot.revisions);
  const repairs = await experiment.list('plugin-repairs');
  for (const row of revisions) {
    for (const p of rows(row.plugins ?? [])) {
      if (!strings(row.changedBindings ?? []).includes(string(p.binding)))
        continue;
      const revision = string(row.id);
      const repaired = repairs.find((r) => r.revision === revision);
      const binding = string(p.binding);
      const attempts = rows(p.attempts)
        .map((a) => {
          const consumer = byId.get(a.consumerCallId);
          const call = byId.get(a.callId);
          if (
            !call ||
            call.status !== 'succeeded' ||
            attemptKey(call) !== a.attemptId ||
            call.pluginArtifactDigest !== p.artifactDigest ||
            call.policyRevisionRef !== revision
          )
            return null;
          const link =
            consumer &&
            consumer.status === 'succeeded' &&
            attemptKey(consumer) === a.consumerAttemptId;
          const output =
            link &&
            consumer.output &&
            typeof consumer.output === 'object' &&
            !Array.isArray(consumer.output)
              ? consumer.output
              : {};
          return {
            id: string(a.callId),
            attemptId: string(a.attemptId),
            path: string(a.path),
            ...(link
              ? {
                  consumer: string(consumer.callId),
                  consumerAttemptId: attemptKey(consumer),
                  consumerPath: string(consumer.path),
                  consumerBinding: string(consumer.bindingId),
                  ...(typeof output.candidateRef === 'string'
                    ? {
                        candidate: output.candidateRef,
                        ...directedEvidence(
                          call,
                          consumer,
                          output.candidateRef,
                        ),
                      }
                    : {}),
                }
              : {}),
          };
        })
        .filter((value) => value !== null);
      plugins.push({
        revision,
        binding,
        implementation: string(p.implementation),
        contract: string(p.contract),
        action: string(p.action),
        artifact: string(p.artifactDigest),
        built: p.built === true,
        loaded: p.loaded === true,
        activated:
          row.status === 'activated' ||
          repaired?.status === 'repaired' ||
          repaired?.status === 'rolled-back',
        attempts,
      });
    }
  }
  const builds = await experiment.list('plugin-builds');
  const run = await experiment.read('experiments', id);
  return {
    id,
    phase,
    protocol: digest(protocol),
    completed: run.status === 'succeeded',
    submissions,
    training,
    decisions,
    test,
    skills: [...skills],
    plugins,
    elapsedMs:
      Date.parse(string(run.finishedAt)) - Date.parse(string(run.startedAt)),
    usage: object(snapshot.usage),
    buildMs: builds.reduce((n, b) => n + numeric(b.buildMs), 0),
    testMs: builds.reduce((n, b) => n + numeric(b.testMs), 0),
    repairs: repairs.map((r) => ({
      id: r.id!,
      callId: r.callId!,
      status: r.status!,
      repairCount: r.repairCount!,
    })),
    failures: calls.filter(
      (c) => c.status === 'failed' || c.status === 'unknown',
    ).length,
    policyChanges: revisions
      .filter((r) => r.hasStrategy)
      .map((r) => ({
        revision: r.id!,
        status: r.status!,
        changes: r.strategyChanges ?? [],
        trigger: r.path ?? null,
      })),
  };
}
