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

import type { JsonObject, RuntimeContext } from '../../contracts/index.js';
import {
  evaluationFeedbackSchema,
  measurementEvidenceSchema,
  measurementItemsSchema,
  validateMeasurement,
} from '../../contracts/models/measurement.js';
import { digest, object } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { typed } from '../shared/evaluator-adapter/measurement.js';
import { definition } from '../shared/evaluator-adapter/metric.js';
import {
  sdkConditionsSchema,
  sdkProvenanceSchema,
  sdkDetailsSchema,
  sdkCaseSummarySchema,
} from './measurement-schema.js';
import { projectMetricProfile } from '../shared/operator-attempt/metric-evidence.js';
import { caseConditions, caseSummary, type CaseRun } from './case-summary.js';
import type { OperatorbenchInput } from '../../contracts/plugin-types/operatorbench.js';

type Source = {
  artifactRef: string;
  sourceDigest: string;
  sourceBundleDigest: string;
};

function metricWriter(
  context: RuntimeContext,
  rawRef: string,
  isFullCall: boolean,
  grouped = false,
) {
  return async (
    id: string,
    unit: string,
    value: number | null,
    pointer: string,
  ): Promise<JsonObject> => {
    const definitionRef = await definition(
      context.artifacts,
      id,
      unit,
      'scalar',
      `${isFullCall ? 'kernel-full-call/v1' : 'kernel-v1'} ${id}`,
      grouped
        ? id === 'candidateValid'
          ? 'all selected cases passed'
          : isFullCall
            ? 'geometric mean over all selected cases'
            : 'geometric mean over scoring cases'
        : 'single fixed case; native mean',
    );
    return value === null
      ? {
          definitionRef,
          status: 'unavailable',
          value: null,
          reason: 'No confirmed measurement',
          source: { artifactRef: rawRef, pointer },
        }
      : {
          definitionRef,
          status: 'available',
          value: { kind: 'scalar', value },
          source: { artifactRef: rawRef, pointer },
        };
  };
}

async function caseItem(
  { result, selected, entries }: CaseRun,
  source: Source,
  conditions: JsonObject,
  context: RuntimeContext,
  operation: OperatorbenchInput['action'],
): Promise<{ item: JsonObject; rawRef: string }> {
  const caseId = selected.id;
  const rawRef = await context.artifacts.putJson(result.native);
  const completed =
    result.status === 'completed' && result.cleanup === 'confirmed';
  const isProfile = operation === 'profile';
  const isFullCall = operation === 'full-call';
  const valid =
    completed &&
    (isProfile
      ? result.profile?.status === 'completed'
      : result.valid === true);
  const comparisonKey = valid ? digest(conditions) : null;
  const status =
    result.cleanup === 'unknown'
      ? 'unknown'
      : completed
        ? 'succeeded'
        : result.status;
  const scalar = metricWriter(context, rawRef, isFullCall);
  const pointer = '/snapshot/records/0/result/payload/details';
  const metrics = isProfile
    ? {}
    : {
        candidateValid: await scalar(
          'candidateValid',
          'boolean',
          completed && result.valid !== null ? Number(result.valid) : null,
          pointer +
            (isFullCall ? '/fullCall/precisionPassed' : '/assessment/checks'),
        ),
        ...(isFullCall
          ? {
              fullCallMeanMs: await scalar(
                'fullCallMeanMs',
                'ms',
                valid ? result.candidateMs : null,
                pointer + '/fullCall/meanMs',
              ),
            }
          : {
              latencyMeanMs: await scalar(
                'latencyMeanMs',
                'ms',
                valid ? result.candidateMs : null,
                pointer + '/candidateMs',
              ),
              referenceMeanMs: await scalar(
                'referenceMeanMs',
                'ms',
                valid ? result.referenceMs : null,
                pointer + '/referenceMs',
              ),
              speedupVsReference: await scalar(
                'speedupVsReference',
                'ratio',
                valid ? result.speedup : null,
                pointer + '/speedup',
              ),
            }),
      };
  entries.push({
    id: caseId + '/native-sdk',
    kind: 'operator-sdk-result',
    artifactRef: rawRef,
    mediaType: 'application/json',
    sizeBytes: null,
    itemId: caseId,
    attemptId: result.attemptId,
    access: 'execution',
    integrity: completed ? 'complete' : 'partial',
  });
  const evidenceIndexRef = await context.artifacts.putJson({
    schemaVersion: 'rsi.measurement-evidence/v1',
    entries,
  });
  const diagnostics = result.diagnostics.map((d) => ({
    kind: 'operator',
    code: d.code,
    message: d.message,
    source: {
      artifactRef: rawRef,
      pointer: d.sourcePointer ?? '/snapshot/records/0',
    },
    truncated: d.truncated ?? false,
  }));
  // Normalized training feedback carries public profile observations without exposing native SDK internals.
  if (completed && result.profile !== null)
    diagnostics.unshift({
      kind: 'operator',
      code: 'OPERATOR_PROFILE',
      message: JSON.stringify({
        ...projectMetricProfile(result.profile),
        error: result.profile.error ?? null,
      }),
      source: { artifactRef: rawRef, pointer: pointer + '/profiling' },
      truncated: false,
    });
  const feedback = object({
    schemaVersion: 'rsi.evaluation-feedback/v1',
    itemId: caseId,
    attemptId: result.attemptId,
    executionStatus: result.status,
    scoreStatus: completed ? 'valid' : 'unknown',
    passed: completed ? result.valid : null,
    primaryReward: isProfile
      ? null
      : isFullCall
        ? 'fullCallMeanMs'
        : 'latencyMeanMs',
    passThreshold: null,
    checks: (result.assessment?.checks ?? []).map((c, i) => ({
      id: `${c.id}/seed-${c.seed}/call-${c.call}`,
      status: c.status,
      score: c.status === 'not-run' ? null : c.status === 'passed' ? 1 : 0,
      reason: c.message || null,
      source: {
        artifactRef: rawRef,
        pointer: `${pointer}/assessment/checks/${i}`,
      },
    })),
    checksComplete: completed && result.valid === true,
    diagnostics: diagnostics.slice(0, 32),
    truncated: diagnostics.length > 32,
    source: { artifactRef: rawRef, pointer },
  });
  const details = object({
    mode: 'sdk',
    operation,
    ...(result.fullCall && { fullCall: result.fullCall }),
    sourceDigest: source.sourceDigest,
    sourceBundleDigest: source.sourceBundleDigest,
    caseId,
    assessment: result.assessment,
    profile: result.profile,
    ...(result.hotspots && { hotspots: result.hotspots }),
  });
  const detailRef = await typed(
    context,
    'rsi.operator-sdk-details/v1',
    sdkDetailsSchema,
    details,
  );
  const evaluation = await typed(
    context,
    'rsi.evaluation-feedback/v1',
    evaluationFeedbackSchema,
    feedback,
  );
  return {
    rawRef,
    item: {
      id: caseId,
      subject: { kind: 'operator-case', id: caseId, parameters: null },
      status,
      coverage: valid ? 'complete' : 'partial',
      comparisonKey,
      metrics,
      evaluation,
      evidenceIndexRef,
      details: detailRef,
    },
  };
}

export async function recordSdkMeasurement(
  runs: CaseRun[],
  candidateRef: string,
  source: Source,
  identity: JsonObject,
  context: RuntimeContext,
  operation: OperatorbenchInput['action'],
  grouped: boolean,
): Promise<string> {
  const items: JsonObject[] = [];
  let rawRef = '';
  for (const run of runs) {
    const built = await caseItem(
      run,
      source,
      { ...identity, evaluation: run.result.conditions },
      context,
      operation,
    );
    items.push(built.item);
    rawRef = built.rawRef;
  }
  const catalog = { schemaVersion: 'rsi.measurement-items/v1', items };
  const first = items[0]!;
  const result = runs.at(-1)!.result;
  const status = items.at(-1)!.status;
  const valid = items.every((item) => item.coverage === 'complete');
  const conditions = {
    ...identity,
    evaluation: grouped ? caseConditions(runs, operation) : result.conditions,
  };
  const comparisonKey = valid ? digest(conditions) : null;
  const entries = runs.flatMap((r) => r.entries);
  const evidenceIndexRef = await context.artifacts.putJson({
    schemaVersion: 'rsi.measurement-evidence/v1',
    entries,
  });
  let metrics = object(first.metrics);
  let detailRef = object(first.details);
  if (grouped) {
    const summary = caseSummary(runs, operation);
    detailRef = await typed(
      context,
      'rsi.operator-case-summary/v1',
      sdkCaseSummarySchema,
      summary,
    );
    rawRef = String(detailRef.artifactRef);
    const scalar = metricWriter(
      context,
      rawRef,
      operation === 'full-call',
      true,
    );
    metrics = {};
    for (const [id, value] of Object.entries(object(summary.metrics))) {
      const unit =
        id === 'candidateValid'
          ? 'boolean'
          : id.endsWith('Ms')
            ? 'ms'
            : 'ratio';
      metrics[id] = await scalar(
        id,
        unit,
        typeof value === 'number' ? value : null,
        '/metrics/' + id,
      );
    }
  }
  const now = new Date().toISOString();
  const measurement = object({
    schemaVersion: 'rsi.measurement/v1',
    ref: 'pending',
    experimentId: context.experimentId,
    callId: context.callId,
    candidateRef,
    evaluator: {
      pluginId: 'evaluator.operatorbench',
      implementationDigest: identity.adapterDigest,
    },
    startedAt: now,
    finishedAt: status === 'unknown' ? null : now,
    status,
    coverage: valid ? 'complete' : 'partial',
    comparisonKey,
    conditions: await typed(
      context,
      'rsi.operator-sdk-conditions/v1',
      sdkConditionsSchema,
      conditions,
    ),
    provenance: await typed(
      context,
      'rsi.operator-sdk-provenance/v1',
      sdkProvenanceSchema,
      {
        mode: 'sdk',
        sourceDigest: source.sourceDigest,
        sourceBundleDigest: source.sourceBundleDigest,
        artifactRef: source.artifactRef,
        runId: grouped ? null : result.runId,
        attemptId: grouped ? null : result.attemptId,
        realNpuRuns: null,
        cleanup: result.cleanup,
      },
    ),
    metrics,
    itemsRef: await context.artifacts.putJson(catalog),
    evidenceIndexRef,
    profile: detailRef,
    diagnosticsRef: rawRef,
    extensions: [],
  });
  // These are the same public boundaries used by every evaluator.
  validate(measurementEvidenceSchema, {
    schemaVersion: 'rsi.measurement-evidence/v1',
    entries,
  });
  validate(measurementItemsSchema, catalog);
  validateMeasurement(measurement);
  return context.recordMeasurement(measurement);
}
