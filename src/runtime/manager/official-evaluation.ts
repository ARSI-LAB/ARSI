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
  ArtifactStore,
  EvaluationProtocol,
  JsonObject,
  JsonValue,
} from '../../contracts/index.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import type { ExperimentRecords } from '../storage/experiment-records.js';
import { callIdentity } from './calls.js';
import type { RecipeDeclaration } from '../../contracts/recipe.js';
import { PersistenceError } from '../storage/persistence-error.js';
import { pointerValue } from '../evolution/resources.js';

export const officialBinding = '_official';
type Split = 'validation' | 'test';
type Assignment = {
  experimentId: string;
  lock: string;
  candidateRef: string;
  artifactRef: string;
  split: Split;
  repeat: number;
  protocol: EvaluationProtocol;
};
type GraderResult = {
  measurement: JsonObject;
  call: JsonObject;
  items: JsonObject;
};
type Receipt = {
  score: number;
  assignment: string;
  callId: string;
  measurementRef: string;
  itemsRef: string;
  attempt: string;
};
function invocation(a: Assignment) {
  const input = {
    candidateRef: a.candidateRef,
    taskIds: a.protocol.splits[a.split],
  };
  const path = 'official/' + digest(a);
  return {
    input,
    path,
    callId: callIdentity(a.experimentId, officialBinding, path, input),
  };
}
function scalar(value: JsonValue | undefined): number {
  const metric = object(value, 'official metric'),
    item = object(metric.value, 'official value');
  if (
    metric.status !== 'available' ||
    item.kind !== 'scalar' ||
    typeof item.value !== 'number' ||
    !Number.isFinite(item.value)
  )
    throw new Error('Invalid official metric');
  return item.value;
}
export function verifyOfficialResult(
  a: Assignment,
  { measurement: m, call, items }: GraderResult,
): Receipt {
  const { protocol: p, candidateRef, experimentId } = a;
  const { input, path, callId } = invocation(a);
  const { ref, ...content } = m;
  const attempt =
    typeof call.recoveredFrom === 'string' ? call.recoveredFrom : callId;
  if (
    call.status !== 'succeeded' ||
    call.experimentId !== experimentId ||
    call.protocolDigest !== digest(p) ||
    call.callId !== callId ||
    call.bindingId !== officialBinding ||
    call.pluginId !== p.evaluator.plugin ||
    call.path !== path ||
    digest(call.input) !== digest(input) ||
    object(call.output).measurementRef !== ref ||
    m.callId !== callId ||
    m.experimentId !== experimentId ||
    m.candidateRef !== candidateRef ||
    object(m.evaluator).pluginId !== p.evaluator.plugin ||
    m.status !== 'succeeded' ||
    m.coverage !== 'complete' ||
    ref !== 'measurement-' + digest({ attempt, content }) ||
    m.itemsRef !== 'artifact:' + digest(items)
  )
    throw new Error('Invalid official assignment or uncommitted measurement');
  const remaining = new Set(input.taskIds);
  if (!Array.isArray(items.items)) throw new Error('Missing official items');
  const { metric, range } = p.scoring;
  let sum = 0;
  for (const raw of items.items) {
    const item = object(raw),
      id = string(item.id);
    if (
      !remaining.delete(id) ||
      object(item.subject).id !== id ||
      item.status !== 'succeeded' ||
      item.coverage !== 'complete'
    )
      throw new Error('Unexpected or incomplete official item');
    const metrics = object(item.metrics);
    const value = scalar(
      metric === 'meanReward'
        ? (metrics['reward.reward'] ?? metrics.score)
        : metrics[metric],
    );
    if (value < range[0] || value > range[1])
      throw new Error('Official score outside range');
    sum += value;
  }
  if (remaining.size) throw new Error('Missing official tasks');
  const score = sum / input.taskIds.length;
  if (
    !Number.isFinite(score) ||
    Math.abs(scalar(object(m.metrics)[metric]) - score) > 1e-12
  )
    throw new Error('Official aggregate conflicts with item scores');
  return {
    assignment: digest(a),
    score,
    callId,
    measurementRef: ref,
    itemsRef: string(m.itemsRef),
    attempt,
  };
}
type Report = {
  candidateRef: string;
  split: Split;
  status: 'failed' | 'succeeded';
  score?: number;
  receipts: Receipt[];
  reason?: string;
};
type State = {
  lock: string;
  experimentId: string;
  submitted: string[];
  reports: Report[];
  selected?: string;
  completed?: boolean;
  feedback: JsonObject[];
};
type OfficialOptions = {
  lock: string;
  protocol: EvaluationProtocol;
  records: ExperimentRecords;
  artifacts: ArtifactStore;
  invoke: (input: JsonObject, path: string) => Promise<JsonValue>;
};

function mean(receipts: Receipt[]): number {
  return receipts.reduce((sum, r) => sum + r.score, 0) / receipts.length;
}

/** A grader records independent evidence and never selects or rewrites a Policy output. */
export class OfficialEvaluation {
  private state: State;
  private tail = Promise.resolve();
  constructor(private readonly options: OfficialOptions) {
    this.state = {
      lock: options.lock,
      experimentId: options.records.id,
      submitted: [],
      reports: [],
      feedback: [],
    };
  }

  get summary(): JsonObject {
    const { reports, selected, completed } = this.state;
    const validation = reports.find(
      (row) => row.candidateRef === selected && row.split === 'validation',
    );
    const test = reports.find(
      (row) => row.candidateRef === selected && row.split === 'test',
    );
    const status =
      !completed || !selected
        ? 'not-run'
        : validation?.status === 'succeeded' &&
            (!this.options.protocol.splits.test.length ||
              test?.status === 'succeeded')
          ? 'succeeded'
          : 'failed';
    return {
      status,
      reports,
      protocolDigest: digest(this.options.protocol),
      ...(selected ? { candidateRef: selected } : {}),
      ...(validation?.score !== undefined ? { score: validation.score } : {}),
      ...(test?.score !== undefined ? { testScore: test.score } : {}),
    };
  }

  private serialize(job: () => Promise<void>): Promise<void> {
    const work = this.tail.then(job);
    this.tail = work.catch(() => {});
    return work;
  }

  private allowed(reports: Report[]): JsonObject[] {
    const fields = this.options.protocol.feedback ?? [];
    if (!fields.length) return [];
    return reports.flatMap((report) =>
      report.split === 'validation' && report.status === 'succeeded'
        ? [
            {
              ref: 'feedback-' + digest(report),
              ...(fields.includes('score') ? { score: report.score! } : {}),
              ...(fields.includes('candidateRef')
                ? { candidateRef: report.candidateRef }
                : {}),
            },
          ]
        : [],
    );
  }

  private async save(next: State): Promise<void> {
    const { records } = this.options;
    const state = { ...next, feedback: this.allowed(next.reports) };
    await records.store.write('official', records.id, {
      ...state,
      digest: digest(state),
    });
    this.state = state;
  }

  async restore(): Promise<void> {
    const { records, lock } = this.options;
    const stored = await optionalFact(records.store, 'official', records.id);
    if (stored) {
      const { digest: ref, ...state } = stored;
      if (
        state.experimentId !== records.id ||
        state.lock !== lock ||
        digest(state) !== ref ||
        !Array.isArray(state.reports)
      )
        throw new Error('Official protocol state mismatch');
      const submitted = strings(state.submitted);
      const reports: Report[] = [];
      for (const entry of state.reports) {
        const report = object(entry);
        const { candidateRef, split } = report;
        if (
          typeof candidateRef !== 'string' ||
          (split !== 'validation' && split !== 'test') ||
          reports.some(
            (row) => row.candidateRef === candidateRef && row.split === split,
          )
        )
          throw new Error('Invalid acceptance report');
        const verified: Report =
          report.status === 'failed'
            ? {
                candidateRef,
                split,
                status: 'failed' as const,
                reason: string(report.reason),
                receipts: [],
              }
            : await this.completedReport(candidateRef, split, false);
        if (digest(verified) !== digest(report))
          throw new Error(
            'Acceptance report conflicts with committed evidence',
          );
        reports.push(verified);
      }
      if (digest(this.allowed(reports)) !== digest(state.feedback))
        throw new Error('Acceptance feedback does not match authorization');
      this.state = {
        ...this.state,
        submitted,
        reports,
        feedback: this.allowed(reports),
        ...(typeof state.selected === 'string'
          ? { selected: state.selected }
          : {}),
        ...(state.completed === true ? { completed: true } : {}),
      };
    }
    // Reconcile a crash between candidate publication and interval scheduling.
    if (typeof this.options.protocol.schedule === 'object') {
      const index = await records.store.index?.();
      const publications = index?.objects.get('candidates');
      if (publications)
        for (const ref of publications.keys()) await this.submit(ref);
    }
  }

  async submit(candidateRef: string): Promise<void> {
    const schedule = this.options.protocol.schedule;
    if (typeof schedule !== 'object') return;
    await this.serialize(async () => {
      if (!this.state.submitted.includes(candidateRef)) {
        await this.save({
          ...this.state,
          submitted: [...this.state.submitted, candidateRef],
        });
      }
      if (
        (this.state.submitted.indexOf(candidateRef) + 1) % schedule.every ===
        0
      )
        await this.check(candidateRef, 'validation');
    });
  }

  async assess(
    output: JsonValue,
    delivery?: RecipeDeclaration['delivery'],
  ): Promise<void> {
    await this.serialize(async () => {
      const value =
        output && typeof output === 'object' && !Array.isArray(output)
          ? output
          : {};
      const selected = delivery
        ? pointerValue(value, delivery.candidateRef)
        : value.candidateRef;
      if (typeof selected === 'string' && selected) {
        await this.check(selected, 'validation');
        if (this.options.protocol.splits.test.length)
          await this.check(selected, 'test');
        await this.save({ ...this.state, selected, completed: true });
      } else {
        const { selected: _selected, ...rest } = this.state;
        await this.save({ ...rest, completed: true });
      }
    });
  }

  private async check(candidateRef: string, split: Split): Promise<void> {
    if (
      this.state.reports.some(
        (row) => row.candidateRef === candidateRef && row.split === split,
      )
    )
      return;
    let report: Report;
    try {
      report = await this.completedReport(candidateRef, split, true);
    } catch (error) {
      if (
        error instanceof PersistenceError ||
        (error instanceof Error &&
          (error.name === 'AbortError' ||
            ('status' in error &&
              ['unknown', 'cancelled'].includes(String(error.status)))))
      )
        throw error;
      report = {
        candidateRef,
        split,
        status: 'failed',
        receipts: [],
        reason: this.options.records.describeError(error),
      };
    }
    await this.save({
      ...this.state,
      reports: [...this.state.reports, report],
    });
  }

  private async completedReport(
    candidateRef: string,
    split: Split,
    dispatch: boolean,
  ): Promise<Report> {
    const receipts = await this.evaluate(candidateRef, split, dispatch);
    return {
      candidateRef,
      split,
      status: 'succeeded',
      score: mean(receipts),
      receipts,
    };
  }

  private async evaluate(
    candidateRef: string,
    split: Split,
    dispatch = true,
  ): Promise<Receipt[]> {
    const { records, artifacts, protocol, lock } = this.options;
    const candidate = await records.candidate(candidateRef);
    const artifactRef = string(candidate.artifactRef);
    if (
      candidate.experimentId !== records.id ||
      candidate.ref !== candidateRef ||
      artifactRef !==
        'artifact:' + digest(await artifacts.readJson(artifactRef))
    )
      throw new Error('Official candidate identity mismatch');
    const receipts: Receipt[] = [];
    for (let repeat = 0; repeat < protocol.coverage.repeats; repeat++) {
      const assignment = {
        candidateRef,
        artifactRef,
        split,
        repeat,
        experimentId: records.id,
        protocol,
        lock,
      };
      const { input, path, callId } = invocation(assignment);
      let call = await records.call(callId);
      if (!call && dispatch) {
        await this.options.invoke(input, path);
        call = await records.call(callId);
      }
      if (call?.status !== 'succeeded')
        throw new Error('Official assignment has no confirmed successful call');
      const measurement = await records.measurement(
        string(object(call.output).measurementRef),
      );
      const items = object(
        await artifacts.readJson(string(measurement.itemsRef)),
      );
      receipts.push(
        verifyOfficialResult(assignment, { call, measurement, items }),
      );
    }
    return receipts;
  }
}
