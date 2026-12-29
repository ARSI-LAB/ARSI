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

import { createStrategyView } from './strategy-facts.js';
import { FileArtifacts } from '../storage/index.js';
import type { ExperimentRecords } from '../storage/experiment-records.js';
import { executionEvidenceValue } from '../../shared/evidence-redaction.js';
import type {
  ArtifactStore,
  Candidate,
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import { digest, object, string, strings } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import {
  validateMeasurement,
  measurementItemsSchema,
  measurementEvidenceSchema,
  metricDefinitionSchema,
  type Measurement,
} from '../../contracts/models/measurement.js';
import type { Registry } from '../registry/index.js';
import { projectEvidence } from '../services/facts/evidence.js';
import { projectEvidenceFiles } from '../services/facts/evidence-files.js';

/** A measurement ref identifies its publishing attempt even if the call never returned. */
export function measurementReference(
  attempt: string,
  measurement: JsonObject,
): string {
  const { ref: _priorRef, ...content } = measurement;
  return 'measurement-' + digest({ attempt, content });
}

/** Owns candidate and measurement facts and authorizes their evidence views. */
export class ExperimentFacts {
  constructor(
    private readonly records: ExperimentRecords,
    private readonly artifacts: ArtifactStore,
    private readonly registry: Registry,
    private readonly plugin: (bindingId: string) => string | undefined,
  ) {}

  strategyView(
    ctx: RuntimeContext,
    delivered: () => readonly string[],
    dataset?: JsonObject,
  ): ReturnType<typeof createStrategyView> {
    return createStrategyView(ctx, delivered, dataset, this.records);
  }

  async readCandidate(ref: string, ctx: RuntimeContext): Promise<Candidate> {
    const candidate = await this.records.candidate(ref);
    if (candidate.experimentId !== ctx.experimentId)
      throw new Error('Candidate belongs to another experiment');
    return {
      ref,
      artifactRef: string(candidate.artifactRef),
      parentRef:
        candidate.parentRef === null ? null : string(candidate.parentRef),
      experimentId: this.records.id,
    };
  }

  private async verifyPayload(ref: string): Promise<void> {
    if (this.artifacts instanceof FileArtifacts)
      await this.artifacts.verify(ref);
    else await this.artifacts.readJson(ref);
  }

  async recordCandidate(
    artifactRef: string,
    parentRef: string | null,
    ctx: RuntimeContext,
  ): Promise<string> {
    if (parentRef) await this.readCandidate(parentRef, ctx);
    await this.verifyPayload(artifactRef);
    const ref =
      'candidate-' +
      digest({ id: this.records.id, artifactRef, parentRef }).slice(0, 32);
    const candidate = {
      ref,
      artifactRef,
      parentRef,
      experimentId: this.records.id,
    };
    await this.records.publishCandidate(candidate, ctx.callId);
    return ref;
  }

  async readMeasurement(
    ref: string,
    ctx: RuntimeContext,
  ): Promise<Measurement> {
    const measurement = await this.records.measurement(ref);
    if (measurement.experimentId !== ctx.experimentId)
      throw new Error('Measurement belongs to another experiment');
    validateMeasurement(measurement);
    return measurement;
  }

  async recordMeasurement(
    input: JsonObject,
    ctx: RuntimeContext,
  ): Promise<string> {
    const measurement = structuredClone(input);
    if (
      measurement.experimentId !== this.records.id ||
      measurement.callId !== ctx.callId
    )
      throw new Error('Invalid measurement ownership');
    const evaluator = object(measurement.evaluator);
    const pluginId = this.plugin(ctx.bindingId) ?? string(evaluator.pluginId);
    const adapter = evaluator.implementationDigest;
    const registration = this.registry.identity(pluginId);
    measurement.evaluator = {
      ...evaluator,
      pluginId,
      implementationDigest:
        adapter === undefined
          ? registration
          : digest({ adapter, registration }),
    };
    const ref = measurementReference(ctx.idempotencyKey, measurement);
    measurement.ref = ref;
    validateMeasurement(measurement);
    const itemCount = await this.validateArtifacts(measurement);
    let prior: JsonObject | undefined;
    try {
      prior = await this.records.measurement(ref);
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      )
        throw error;
    }
    if (prior && digest(prior) !== digest(measurement))
      throw new Error('Immutable Measurement cannot be overwritten');
    if (!prior) await this.records.recordMeasurement(measurement, itemCount);
    return ref;
  }

  async readEvidence(
    refs: string[],
    options: Parameters<RuntimeContext['readEvidence']>[1],
    ctx: RuntimeContext,
  ): Promise<JsonValue> {
    const requestedBytes = options?.maxBytes;
    if (
      requestedBytes !== undefined &&
      (!Number.isSafeInteger(requestedBytes) || requestedBytes <= 0)
    )
      throw new Error('readEvidence.maxBytes must be a positive safe integer');
    const fileMode = options?.format === 'files';
    if (fileMode && options.itemIds !== undefined)
      throw new Error('readEvidence.itemIds requires a JSON training summary');
    const evidenceLimit = Math.min(
      requestedBytes ?? Number.POSITIVE_INFINITY,
      ctx.scope?.limits.evidenceBytes ?? Number.POSITIVE_INFINITY,
    );
    const view = options?.view ?? 'execution';
    const measurements: JsonObject[] = [];
    const summaries: JsonValue[] = [];
    for (const ref of refs) {
      if (ref.startsWith('artifact:'))
        throw new Error(
          'Evidence requires an authorized reference, not an artifact',
        );
      const references = ref.startsWith('evidence-')
        ? await this.records.store.read('evidence-views', ref)
        : null;
      if (references && references.experimentId !== this.records.id)
        throw new Error('Evidence belongs to another experiment');
      if (references?.view === 'evolution-observations/v1')
        throw new Error(
          'Evolution snapshots are restricted to their prepared evidence files',
        );
      if (view !== 'delivery' && references?.summary)
        summaries.push(executionEvidenceValue(references.summary));
      for (const measurementRef of references
        ? strings(references.measurementRefs)
        : [ref]) {
        const m = await this.readMeasurement(measurementRef, ctx);
        measurements.push(m);
      }
    }
    if (fileMode) {
      const result = await projectEvidenceFiles({
        measurements,
        artifacts: this.artifacts,
        view,
        maxBytes: Number.isFinite(evidenceLimit) ? evidenceLimit : undefined,
      });
      if (summaries.length) {
        result.summaries = summaries;
        if (
          Number.isFinite(evidenceLimit) &&
          Buffer.byteLength(JSON.stringify(result)) > evidenceLimit
        )
          throw new Error('Full evidence context exceeds byte limit');
      }
      return result;
    }
    const maxBytes = Math.min(evidenceLimit, requestedBytes ?? 60000);
    const result = await projectEvidence({
      measurements,
      artifacts: this.artifacts,
      view,
      itemIds: options?.itemIds,
      maxBytes: summaries.length
        ? Math.max(1, Math.floor(maxBytes * 0.7))
        : maxBytes,
    });
    const output = object(result);
    if (summaries.length) {
      const accepted: JsonValue[] = [];
      for (const summary of summaries) {
        if (
          Buffer.byteLength(
            JSON.stringify({ ...output, context: [...accepted, summary] }),
          ) > maxBytes
        ) {
          output.truncated = true;
          break;
        }
        accepted.push(summary);
      }
      output.context = accepted;
    }
    if (Buffer.byteLength(JSON.stringify(output)) > maxBytes)
      throw new Error('Evidence context exceeds byte limit');
    return output;
  }

  private async validateArtifacts(measurement: Measurement): Promise<number> {
    // A measurement and its items can share the same sources and evidence.
    const payloads = new Set<string>();
    const checkPayload = async (ref: string): Promise<void> => {
      if (payloads.has(ref)) return;
      await this.verifyPayload(ref);
      payloads.add(ref);
    };
    const checkTypedArtifact = (value: JsonValue): Promise<void> =>
      checkPayload(string(object(value).artifactRef));
    const indexes = new Set<string>();
    const checkEvidence = async (ref: string, label: string): Promise<void> => {
      if (indexes.has(ref)) return;
      const index = await this.artifacts.readJson(ref);
      validate(measurementEvidenceSchema, index, label);
      const entries = object(index).entries;
      if (!Array.isArray(entries)) throw new Error('Missing evidence entries');
      for (const entry of entries) {
        const artifact = object(entry).artifactRef;
        if (artifact !== null) await checkPayload(string(artifact));
      }
      indexes.add(ref);
    };
    const definitions = new Set<string>();
    const metrics = async (value: JsonValue): Promise<void> => {
      for (const raw of Object.values(object(value))) {
        const observation = object(raw),
          ref = string(observation.definitionRef);
        if (observation.source !== null)
          await checkTypedArtifact(observation.source!);
        if (!definitions.has(ref)) {
          validate(
            metricDefinitionSchema,
            await this.artifacts.readJson(ref),
            'metric definition',
          );
          definitions.add(ref);
        }
      }
    };
    for (const field of ['conditions', 'provenance', 'profile'])
      await checkTypedArtifact(measurement[field]!);
    if (measurement.diagnosticsRef !== null)
      await checkPayload(measurement.diagnosticsRef);
    if (Array.isArray(measurement.extensions))
      for (const value of measurement.extensions)
        await checkTypedArtifact(value);
    const items = await this.artifacts.readJson(string(measurement.itemsRef));
    validate(measurementItemsSchema, items, 'Measurement items');
    const entries = object(items).items;
    if (!Array.isArray(entries)) throw new Error('Measurement items missing');
    for (const raw of entries) {
      const item = object(raw);
      await checkTypedArtifact(item.details!);
      if (item.evaluation !== null) await checkTypedArtifact(item.evaluation!);
      const subject = object(item.subject);
      if (subject.parameters !== null)
        await checkTypedArtifact(subject.parameters!);
      await metrics(item.metrics!);
      await checkEvidence(string(item.evidenceIndexRef), 'Item evidence');
    }
    await metrics(measurement.metrics!);
    await checkEvidence(measurement.evidenceIndexRef, 'Measurement evidence');
    return entries.length;
  }
}
