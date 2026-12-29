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
import { pointerValue, assignPointer } from '../evolution/resources.js';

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
type Decision = {
  candidateRef: string;
  prior: string | null;
  incumbentRef: string;
  score: number;
  receipts: Receipt[];
};
type State = {
  lock: string;
  experimentId: string;
  submitted: string[];
  decisions: Decision[];
  frozen: boolean;
  test: Receipt[];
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
export class OfficialEvaluation {
  private state: State;
  private tail = Promise.resolve();
  constructor(private readonly options: OfficialOptions) {
    this.state = {
      lock: options.lock,
      experimentId: options.records.id,
      submitted: [],
      decisions: [],
      frozen: false,
      test: [],
    };
  }
  private get online(): boolean {
    return this.options.protocol.feedback.includes('incumbentRef');
  }
  private get incumbent(): Decision | undefined {
    const ref = this.state.decisions.at(-1)?.incumbentRef;
    return this.state.decisions.find((d) => d.candidateRef === ref);
  }
  get summary(): JsonObject {
    const { decisions, submitted, frozen, test } = this.state;
    return {
      incumbentRef: this.incumbent?.candidateRef ?? null,
      score: this.incumbent?.score ?? null,
      adoptionCount: decisions.filter(
        (d) => d.prior !== null && d.incumbentRef === d.candidateRef,
      ).length,
      pendingValidations: submitted.length - decisions.length,
      frozen,
      testScore: test.length ? mean(test) : null,
      receipts: decisions.flatMap((d) =>
        d.receipts.map((r) => r.measurementRef),
      ),
      testReceipts: test.map((r) => r.measurementRef),
    };
  }
  private serialize(job: () => Promise<void>): Promise<void> {
    const work = this.tail.then(job);
    this.tail = work.catch(() => {});
    return work;
  }
  private async save(state: State): Promise<void> {
    const { records } = this.options;
    await records.store.write('official', records.id, {
      ...state,
      digest: digest(state),
    });
    this.state = state;
  }
  async restore(): Promise<void> {
    const { records, lock } = this.options;
    const stored = await optionalFact(records.store, 'official', records.id);
    const published = new Set(
      (await records.store.list('candidates'))
        .filter((c) => c.experimentId === records.id)
        .map((c) => string(c.ref)),
    );
    const journal = published.size
      ? (await records.store.index?.())?.objects.get('candidates')
      : undefined;
    if (!stored) {
      if (published.size) {
        if (
          !journal ||
          journal.size !== published.size ||
          [...journal.keys()].some((ref) => !published.has(ref))
        )
          throw new Error('Official submission ledger missing');
        await this.save({ ...this.state, submitted: [...journal.keys()] });
      }
      return;
    }
    const { digest: ref, ...state } = stored;
    if (
      state.experimentId !== records.id ||
      state.lock !== lock ||
      digest(state) !== ref
    )
      throw new Error('Official protocol state mismatch');
    const submitted = strings(state.submitted, 'Official submissions');
    if (
      !Array.isArray(state.decisions) ||
      !Array.isArray(state.test) ||
      typeof state.frozen !== 'boolean' ||
      (submitted.length !== published.size && (state.frozen || !journal)) ||
      submitted.some((ref) => !published.delete(ref)) ||
      state.decisions.length > submitted.length ||
      (!state.frozen && !this.online && state.decisions.length) ||
      (state.test.length &&
        (!state.frozen ||
          !this.options.protocol.splits.test.length ||
          state.decisions.length !== submitted.length))
    )
      throw new Error('Official submission ledger mismatch');
    // Only a published Candidate whose obligation was not yet written may be
    // reconciled. Never reconstruct a decision, a score or a frozen pool.
    const pending = [...(journal?.keys() ?? [])].filter((ref) =>
      published.has(ref),
    );
    if (pending.length !== published.size)
      throw new Error('Official publication order unavailable');
    const decisions: Decision[] = [];
    let current: Decision | undefined;
    for (const [index, record] of state.decisions.entries()) {
      const candidateRef = submitted[index]!;
      const receipts = await this.evaluate(candidateRef, 'validation', false);
      const expected = this.decide(candidateRef, receipts, current);
      if (digest(expected) !== digest(record))
        throw new Error('Official adoption or validation receipt mismatch');
      decisions.push(expected);
      if (expected.incumbentRef === candidateRef) current = expected;
    }
    const test =
      state.test.length && current
        ? await this.evaluate(current.candidateRef, 'test', false)
        : [];
    if (digest(state.test) !== digest(test))
      throw new Error('Official test receipt mismatch');
    this.state = {
      lock,
      experimentId: records.id,
      submitted,
      decisions,
      test,
      frozen: state.frozen,
    };
    if (pending.length)
      await this.save({ ...this.state, submitted: [...submitted, ...pending] });
  }
  submit(candidateRef: string): Promise<void> {
    return this.serialize(async () => {
      if (this.state.submitted.includes(candidateRef)) return;
      if (this.state.frozen) throw new Error('Official pool already frozen');
      await this.save({
        ...this.state,
        submitted: [...this.state.submitted, candidateRef],
      });
    });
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
  private decide(
    candidateRef: string,
    receipts: Receipt[],
    current?: Decision,
  ): Decision {
    const score = mean(receipts);
    const accept =
      !current ||
      (this.options.protocol.acceptance.direction === 'maximize'
        ? score > current.score
        : score < current.score);
    return {
      candidateRef,
      prior: current?.candidateRef ?? null,
      score,
      receipts,
      incumbentRef: accept ? candidateRef : current.candidateRef,
    };
  }
  settle(): Promise<void> {
    return this.serialize(async () => {
      if (!this.online && !this.state.frozen) return;
      for (const candidateRef of this.state.submitted.slice(
        this.state.decisions.length,
      )) {
        const receipts = await this.evaluate(candidateRef, 'validation');
        const decision = this.decide(candidateRef, receipts, this.incumbent);
        await this.save({
          ...this.state,
          decisions: [...this.state.decisions, decision],
        });
      }
    });
  }
  private token(ref: string): string {
    return 'projection-' + digest({ ref, lock: this.state.lock });
  }
  /** Only training jobs reach mutable evaluators. Projection handles cannot resolve through evidence APIs. */
  project(contract: string, input: JsonValue): JsonObject | undefined {
    const p = this.options.protocol;
    if (contract === 'contract.agentbench') {
      const data = object(input),
        ids = strings(data.taskIds),
        ref = string(data.candidateRef);
      if (ids.length && ids.every((id) => p.splits.train.includes(id))) return;
      if (!this.state.submitted.includes(ref))
        throw new Error('Unknown official submission');
      if (digest(ids) === digest(p.splits.validation))
        return { measurementRef: this.token(ref) };
      if (ids.length && digest(ids) === digest(p.splits.test))
        return { measurementRef: 'pending-official-test' };
      throw new Error('Unauthorized evaluation assignment');
    }
    if (contract === 'contract.selector-metrics') {
      const { candidateMeasurementRef, incumbentMeasurementRef } =
        object(input);
      const match = (v: JsonValue) =>
        this.state.submitted.find((r) => this.token(r) === v);
      const proposed = match(candidateMeasurementRef),
        previous = match(incumbentMeasurementRef);
      if (!proposed && !previous) return;
      if (!previous || !proposed)
        throw new Error('Cannot mix official and internal results');
      const selected = this.online ? this.incumbent!.candidateRef : previous;
      return {
        selectedCandidateRef: selected,
        selectedValue: null,
        accepted: proposed === selected && previous !== selected,
        measurementRef: this.token(selected),
      };
    }
  }
  checkProjection(
    output: JsonValue,
    delivery: NonNullable<RecipeDeclaration['delivery']>,
  ): void {
    const value = object(output, 'Official delivery');
    const ref = string(pointerValue(value, delivery.candidateRef));
    if (
      !this.state.submitted.includes(ref) ||
      (this.online && ref !== this.incumbent?.candidateRef)
    )
      throw new Error('Official delivery candidate mismatch');
    if (pointerValue(value, delivery.measurementRef) !== this.token(ref))
      throw new Error('Official delivery measurement mismatch');
    if (
      delivery.baselineMeasurementRef &&
      pointerValue(value, delivery.baselineMeasurementRef) !==
        this.token(this.state.submitted[0]!)
    )
      throw new Error('Official delivery baseline mismatch');
  }
  async finish(
    output: JsonValue,
    delivery?: RecipeDeclaration['delivery'],
  ): Promise<JsonValue> {
    await this.serialize(async () => {
      if (!this.state.frozen) await this.save({ ...this.state, frozen: true });
    });
    await this.settle();
    const current = this.incumbent;
    if (!current || this.state.decisions.length !== this.state.submitted.length)
      throw new Error('Official validation incomplete');
    if (delivery) this.checkProjection(output, delivery);
    const data =
      output && typeof output === 'object' && !Array.isArray(output)
        ? structuredClone(output)
        : undefined;
    if (
      data?.candidateRef !== undefined &&
      this.online &&
      data.candidateRef !== current.candidateRef
    )
      throw new Error('Official delivery candidate mismatch');
    if (
      data?.measurementRef !== undefined &&
      data.measurementRef !==
        this.token(
          string(
            data.candidateRef ??
              (delivery
                ? pointerValue(data, delivery.candidateRef)
                : undefined),
          ),
        )
    )
      throw new Error('Official delivery measurement mismatch');
    if (
      data?.testMeasurementRef != null &&
      data.testMeasurementRef !== 'pending-official-test'
    )
      throw new Error('Official delivery test mismatch');
    if (this.options.protocol.splits.test.length && !this.state.test.length) {
      const test = await this.evaluate(current.candidateRef, 'test');
      await this.save({ ...this.state, test });
    }
    if (!data) return output;
    if (delivery) {
      assignPointer(data, delivery.candidateRef, current.candidateRef);
      assignPointer(
        data,
        delivery.measurementRef,
        current.receipts[0]!.measurementRef,
      );
      if (delivery.baselineMeasurementRef)
        assignPointer(
          data,
          delivery.baselineMeasurementRef,
          this.state.decisions[0]!.receipts[0]!.measurementRef,
        );
    }
    if ('candidateRef' in data) data.candidateRef = current.candidateRef;
    if ('measurementRef' in data)
      data.measurementRef = current.receipts[0]!.measurementRef;
    if ('testMeasurementRef' in data)
      data.testMeasurementRef = this.state.test[0]?.measurementRef ?? null;
    return data;
  }
}
