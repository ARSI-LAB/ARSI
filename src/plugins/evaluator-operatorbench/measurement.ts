import type {
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import {
  evaluationFeedbackSchema,
  measurementEvidenceSchema,
  measurementItemsSchema,
  validateMeasurement,
} from '../../contracts/models/measurement.js';
import {
  pairedScalarId,
  pairedScalarSchema,
} from '../shared/metric-decision/paired.js';
import { digest, object } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { typed } from '../shared/evaluator-adapter/measurement.js';
import { definition } from '../shared/evaluator-adapter/metric.js';
import {
  sdkConditionsSchema,
  sdkProvenanceSchema,
  sdkDetailsSchema,
} from './measurement-schema.js';
import { projectMetricProfile } from '../shared/operator-attempt/metric-evidence.js';
import type { SdkOperatorResult } from './result.js';

export async function recordSdkMeasurement(
  result: SdkOperatorResult,
  candidateRef: string,
  caseId: string,
  source: {
    artifactRef: string;
    sourceDigest: string;
    sourceBundleDigest: string;
  },
  conditions: JsonObject,
  entries: JsonValue[],
  context: RuntimeContext,
  operation: 'evaluate' | 'profile' | 'full-call',
): Promise<string> {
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
  const scalar = async (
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
      result.fullCall && !isFullCall && id === 'latencyMeanMs'
        ? 'recorded invocations; complete replay mean'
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
  const pointer = '/snapshot/records/0/verdict/details';
  const metrics = isProfile
    ? {}
    : {
        candidateValid: await scalar(
          'candidateValid',
          'boolean',
          completed && result.valid !== null ? Number(result.valid) : null,
          pointer +
            (isFullCall
              ? '/fullCall/precisionPassed'
              : result.fullCall
                ? '/recordedTiming/fullCall/precisionPassed'
                : '/assessment/checks'),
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
                pointer +
                  (result.fullCall
                    ? '/recordedTiming/fullCall/meanMs'
                    : '/candidateMs'),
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
    id: 'native-sdk',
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
    result.fullCall?.layouts
      ? 'rsi.operator-recorded-details/v1'
      : 'rsi.operator-sdk-details/v1',
    sdkDetailsSchema,
    details,
  );
  const evaluation = await typed(
    context,
    'rsi.evaluation-feedback/v1',
    evaluationFeedbackSchema,
    feedback,
  );
  const catalog = {
    schemaVersion: 'rsi.measurement-items/v1',
    items: [
      {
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
    ],
  };
  const now = new Date().toISOString();
  const extensions: JsonObject[] = [];
  if (valid && result.fullCall?.paired) {
    const control = object(result.fullCall.paired);
    extensions.push(
      await typed(context, pairedScalarId, pairedScalarSchema, {
        metric: isFullCall ? 'fullCallMeanMs' : 'latencyMeanMs',
        measurementRef: control.measurementRef,
        candidateRef: control.candidateRef,
        controlSamples: control.samplesMs,
        candidateSamples: result.fullCall.samplesMs,
      }),
    );
  }
  const measurement = object({
    schemaVersion: 'rsi.measurement/v1',
    ref: 'pending',
    experimentId: context.experimentId,
    callId: context.callId,
    candidateRef,
    evaluator: {
      pluginId: 'evaluator.operatorbench',
      implementationDigest: conditions.adapterDigest,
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
        runId: result.runId,
        attemptId: result.attemptId,
        realNpuRuns: null,
        cleanup: result.cleanup,
      },
    ),
    metrics,
    itemsRef: await context.artifacts.putJson(catalog),
    evidenceIndexRef,
    profile: detailRef,
    diagnosticsRef: rawRef,
    extensions,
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
