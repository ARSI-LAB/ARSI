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
  const validations: RunReceipt['validations'] = [];
  let test: RunReceipt['test'];
  const selected =
    typeof state.selected === 'string' ? state.selected : undefined;
  for (const report of rows(state.reports)) {
    if (report.status !== 'succeeded') continue;
    const [receipt, ...others] = rows(report.receipts);
    if (
      !receipt ||
      others.length ||
      report.score !== receipt.score ||
      (report.split !== 'validation' && report.split !== 'test')
    )
      throw new Error('Invalid G3 assessment evidence');
    const verified = await score(string(receipt.measurementRef), {
      candidate: string(report.candidateRef),
      split: report.split,
      receipt,
    });
    if (report.split === 'validation') validations.push(verified);
    else if (
      test ||
      report.candidateRef !== selected ||
      state.completed !== true
    )
      throw new Error('Invalid held-out assignment');
    else test = verified;
  }
  let businessTaskCount = 0;
  const training: RunReceipt['training'] = [];
  for (const call of calls) {
    if (
      call.bindingId === 'evaluator' &&
      call.status === 'succeeded' &&
      call.contractId === 'contract.agentbench'
    ) {
      const ids = strings(object(call.input).taskIds);
      if (
        ids.some(
          (task) =>
            expected.validation.includes(task) || expected.test.includes(task),
        )
      )
        throw new Error('Hidden task reached search');
      businessTaskCount += ids.length;
      if (ids.every((task) => expected.train.includes(task)))
        training.push(await score(string(object(call.output).measurementRef)));
    }
  }
  const reads = await experiment.list('plugin-reads');
  function directedEvidence(
    call: JsonObject,
    consumer: JsonObject,
    candidate: string,
  ) {
    const train = calls.find(
      (c) =>
        !!consumer.sessionAttemptId &&
        c.sessionAttemptId === consumer.sessionAttemptId &&
        c.sessionAttemptId === call.sessionAttemptId &&
        c.status === 'succeeded' &&
        c.bindingId === 'evaluator' &&
        strings(object(c.input).taskIds).every((task) =>
          expected.train.includes(task),
        ),
    );
    const measurement = train && object(train.output).measurementRef;
    if (
      typeof measurement !== 'string' ||
      consumer.policyRevisionRef !== call.policyRevisionRef ||
      !train ||
      !strings(call.policySources ?? []).includes(string(train.path)) ||
      !reads.some(
        (r) =>
          r.callId === call.callId &&
          r.attempt === (call.recoveredFrom ?? call.callId) &&
          r.experimentId === id &&
          (r.view === 'training-summary' || r.view === 'training') &&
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
  const initialRevision = string(object(lock.strategyOrigin).revision);
  const initialBindings = object(object(lock.recipe).bindings ?? {});
  for (const call of calls) {
    if (
      !String(call.pluginId).startsWith('local.') ||
      call.status !== 'succeeded' ||
      call.policyRevisionRef === initialRevision ||
      call.pluginArtifactDigest !== call.policyRevisionRef
    )
      continue;
    const revision = string(call.policyRevisionRef),
      binding = string(call.bindingId);
    const consumer = calls.find((row) => {
      if (
        row.status !== 'succeeded' ||
        row.bindingId !== 'proposer' ||
        row.sessionAttemptId !== call.sessionAttemptId ||
        row.policyRevisionRef !== revision ||
        !strings(row.policySources ?? []).includes(string(call.path))
      )
        return false;
      const input = object(row.input);
      const analysis = object(
        object(input.observations ?? {}).trainingAnalysis ?? {},
      );
      return (
        analysis.sourceCallId === call.callId &&
        digest(analysis) ===
          digest(object(call.output).trainingAnalysis ?? null)
      );
    });
    const candidate = consumer && object(consumer.output).candidateRef;
    let plugin = plugins.find(
      (p) => p.revision === revision && p.binding === binding,
    );
    if (!plugin) {
      plugin = {
        revision,
        binding,
        artifact: string(call.pluginArtifactDigest),
        contract: string(call.contractId),
        implementation: string(call.pluginId),
        action: Object.hasOwn(initialBindings, binding) ? 'replace' : 'add',
        built: true,
        loaded: true,
        activated: true,
        attempts: [],
      };
      plugins.push(plugin);
    }
    plugin.attempts.push({
      id: string(call.callId),
      attemptId: attemptKey(call),
      path: string(call.path),
      ...(consumer
        ? {
            consumer: string(consumer.callId),
            consumerAttemptId: attemptKey(consumer),
            consumerPath: string(consumer.path),
            consumerBinding: string(consumer.bindingId),
            ...(typeof candidate === 'string'
              ? { candidate, ...directedEvidence(call, consumer, candidate) }
              : {}),
          }
        : {}),
    });
  }
  const run = await experiment.read('experiments', id);
  return {
    id,
    phase,
    protocol: digest(protocol),
    completed: run.status === 'succeeded',
    submissions,
    training,
    validations,
    selected,
    businessTaskCount,
    test,
    skills: [...skills],
    plugins,
    elapsedMs:
      Date.parse(string(run.finishedAt)) - Date.parse(string(run.startedAt)),
    usage: object(snapshot.usage),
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
