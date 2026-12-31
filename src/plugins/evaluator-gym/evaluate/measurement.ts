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
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../../contracts/index.js';
import {
  evaluationFeedbackSchema,
  measurementEvidenceSchema,
  measurementItemsSchema,
  recordSchema,
  type Measurement,
  validateMeasurement,
} from '../../../contracts/index.js';
import { digest } from '../../../shared/json.js';
import { validate } from '../../../shared/schema.js';
import { sourceIdentity } from '../../shared/evaluator-adapter/identity.js';
import { typed } from '../../shared/evaluator-adapter/measurement.js';
import { definition } from '../../shared/evaluator-adapter/metric.js';
import type {
  GymComponentAvailability,
  GymEvalOutcome,
} from './client.js';
import type { GymConfig } from './schema.js';

let implementationIdentity: Promise<string> | undefined;
function adapterIdentity(): Promise<string> {
  return (implementationIdentity ??= sourceIdentity(import.meta.url, [
    '../index',
    '../service',
    './service',
    './client',
    './measurement',
    './submission',
    './schema',
    '../internal/config',
    '../internal/http',
    '../../shared/evaluator-adapter/identity',
    '../../shared/evaluator-adapter/measurement',
    '../../shared/evaluator-adapter/metric',
  ]));
}

const text = { type: 'string', minLength: 1 };
const nullableText = { anyOf: [text, { type: 'null' }] } as JsonObject;
const jsonData = {
  type: ['object', 'array', 'string', 'number', 'boolean', 'null'],
} as JsonObject;

function availabilityJson(
  value: Readonly<Record<string, GymComponentAvailability>>,
): JsonObject {
  const result: JsonObject = {};
  for (const [name, item] of Object.entries(value).sort(
    ([left], [right]) => left.localeCompare(right),
  ))
    result[name] = {
      available: item.available,
      attempted: item.attempted,
    };
  return result;
}

const identitySchema: JsonObject = recordSchema({
  evaluator: recordSchema({ name: text, version: text }),
  runtime: recordSchema({ node: text, platform: text, arch: text }),
});

const conditionsSchema: JsonObject = recordSchema({
  protocol: { const: 1 },
  kind: { const: 'gym' },
  known: { type: 'boolean' },
  reasons: { type: 'array', items: text },
  fixed: recordSchema({
    config: jsonData,
    source: { type: 'null' },
    identity: identitySchema,
    solver: { type: 'null' },
    taskIds: { type: 'array', items: text },
    serviceResources: recordSchema({ baseUrl: text }),
    environments: { type: 'array', items: { type: 'object' } },
  }),
  candidateFactors: { type: 'array', items: text },
});

const provenanceSchema: JsonObject = recordSchema({
  nativeResult: recordSchema({
    kind: { const: 'gym-eval' },
    exitCode: { type: ['integer', 'null'] },
    runId: nullableText,
    jobId: nullableText,
    resultRef: text,
  }),
  snapshotDigest: { type: 'null' },
  runIdentity: identitySchema,
  solverProvenance: { type: 'null' },
  source: { type: 'null' },
  configuration: recordSchema({
    baseUrl: text,
    requestDefaults: { type: 'object' },
  }),
  collectedAt: text,
  metricsRevision: { type: 'null' },
  usageKnown: { type: 'boolean' },
});

const gymProfileSchema: JsonObject = recordSchema({
  evalId: nullableText,
  candidateDigest: nullableText,
  benchmark: text,
  split: text,
  tier: text,
  seed: { type: 'integer' },
  status: text,
  requestedTaskIds: { type: 'array', items: text },
  rewardMean: { anyOf: [{ type: 'number' }, { type: 'null' }] },
  passRate: { anyOf: [{ type: 'number' }, { type: 'null' }] },
  componentMeans: { type: 'object', additionalProperties: { type: 'number' } },
  componentAvailableMeans: { type: 'object', additionalProperties: { type: 'number' } },
  componentAvailability: { type: 'object' },
  rollouts: { type: 'integer', minimum: 0 },
  rolloutsFailed: { type: 'integer', minimum: 0 },
  rolloutsAttempted: {
    anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }],
  },
  trusted: { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
  manifestSchemaVersion: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
  environmentDigest: nullableText,
  harnessManifestDigest: nullableText,
  evaluationDigest: nullableText,
  perRolloutRef: nullableText,
  warnings: { type: 'array', items: text },
  failureReason: nullableText,
});

const gymItemSchema: JsonObject = recordSchema({
  evalId: nullableText,
  taskId: text,
  status: text,
  perRolloutRef: nullableText,
  rewardMean: { anyOf: [{ type: 'number' }, { type: 'null' }] },
  passRate: { anyOf: [{ type: 'number' }, { type: 'null' }] },
  componentMeans: { type: 'object', additionalProperties: { type: 'number' } },
  componentAvailableMeans: { type: 'object', additionalProperties: { type: 'number' } },
  componentAvailability: { type: 'object' },
  rollouts: { type: 'integer', minimum: 0 },
  rolloutsFailed: { type: 'integer', minimum: 0 },
  truncated: { type: 'boolean' },
});

export interface GymMeasurementInput {
  candidateRef: string;
  candidateDigest: string;
  baseUrl: string;
  config: GymConfig;
  taskIds: string[];
  outcome: GymEvalOutcome | null;
  failure: JsonObject | null;
  startedAt: string;
}

export interface GymMeasurementResult {
  measurementRef: string;
  status: Measurement['status'];
  comparable: boolean;
  reason: string | null;
}

export async function recordGymMeasurement(
  context: RuntimeContext,
  input: GymMeasurementInput,
): Promise<GymMeasurementResult> {
  const { outcome, config, failure } = input;
  const request = config.requestDefaults;
  const taskIds = [...input.taskIds];
  const finishedAt = new Date().toISOString();
  const identity = {
    evaluator: {
      name: 'gym-eval-service',
      version: outcome?.experimentProfileId ?? 'unknown',
    },
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
  };
  const reasons = conditionReasons(outcome);
  if (failure !== null)
    reasons.push(
      typeof failure.message === 'string' && failure.message.length > 0
        ? failure.message
        : 'Gym evaluation failed',
    );
  const known = reasons.length === 0;
  const nativeResultRef = await context.artifacts.putJson({
    outcome,
    failure,
    candidateDigest: input.candidateDigest,
  });
  const comparisonKey =
    known && outcome !== null
      ? digest({
          baseUrl: input.baseUrl,
          adapter: request.adapter,
          benchmark: request.benchmark,
          split: request.split,
          tier: request.tier,
          seed: request.seed,
          taskIds: [...taskIds].sort(),
          maxRollouts: config.budget?.maxRollouts ?? null,
          timeoutS: config.budget?.timeoutS ?? null,
          manifestSchemaVersion: outcome.manifestSchemaVersion,
          harnessManifestDigest: outcome.harnessManifestDigest,
          environmentDigest: outcome.environmentDigest,
          evaluationDigest: outcome.evaluationDigest,
          datasetVersion: outcome.datasetVersion,
          experimentProfileId: outcome.experimentProfileId,
        })
      : null;
  const status = measurementStatus(outcome, failure);
  const successfulRollouts = outcome?.rollouts ?? 0;
  const failedRollouts = outcome?.rolloutsFailed ?? 0;
  const attemptedRollouts = successfulRollouts + failedRollouts;
  const effectiveRewardMean = effectiveMetric(
    outcome,
    outcome?.rewardMean,
    successfulRollouts,
    attemptedRollouts,
  );
  const effectivePassRate = effectiveMetric(
    outcome,
    outcome?.passRate,
    successfulRollouts,
    attemptedRollouts,
  );
  const coverage = measurementCoverage(outcome, taskIds);
  const source = { artifactRef: nativeResultRef, pointer: '/outcome/metrics' };
  const definitions = await Promise.all([
    definition(
      context.artifacts,
      'meanReward',
      'score',
      'scalar',
      'gym.metrics.reward_mean',
      'Gym mean reward; current Gym already counts infrastructure-failed attempts as zero',
    ),
    definition(
      context.artifacts,
      'successRate',
      'ratio',
      'scalar',
      'gym.metrics.pass_rate',
      'Gym pass rate; current Gym already counts infrastructure-failed attempts as zero',
    ),
    definition(
      context.artifacts,
      'rollouts',
      'count',
      'scalar',
      'gym.metrics.rollouts',
      'native Gym rollout count',
    ),
    definition(
      context.artifacts,
      'rolloutsFailed',
      'count',
      'scalar',
      'gym.metrics.rollouts_failed',
      'native Gym infrastructure-failure sidecar count',
    ),
  ]);
  const componentKeys = Object.keys(outcome?.componentMeans ?? {}).sort();
  const componentDefinitions = await Promise.all(
    componentKeys.map((name) =>
      definition(
        context.artifacts,
        `reward.${name}`,
        'native',
        'scalar',
        `gym.metrics.component_means.${name}`,
        'Gym mean native reward component across attempted rollouts; no scenario semantics applied',
      ),
    ),
  );
  const componentAvailabilityDefinitions = await Promise.all(
    componentKeys.map((name) =>
      definition(
        context.artifacts,
        `reward.${name}.availability`,
        'ratio',
        'scalar',
        `gym.metrics.component_availability.${name}`,
        'Fraction of attempted rollouts that supplied a valid native component value',
      ),
    ),
  );
  const componentAvailableMeanDefinitions = await Promise.all(
    componentKeys.map((name) =>
      definition(
        context.artifacts,
        `reward.${name}.availableMean`,
        'native',
        'scalar',
        `gym.metrics.component_available_means.${name}`,
        'Mean native reward component across valid observations only; missing values are not zero-filled',
      ),
    ),
  );
  const metrics: JsonObject = {
    meanReward: scalarMetric(
      definitions[0]!,
      effectiveRewardMean,
      source,
      'Gym reported no reward mean',
    ),
    successRate: scalarMetric(
      definitions[1]!,
      effectivePassRate,
      source,
      'Gym reported no pass rate',
    ),
    rollouts: scalarMetric(
      definitions[2]!,
      outcome?.rollouts ?? null,
      source,
      'Gym reported no rollout count',
    ),
    rolloutsFailed: scalarMetric(
      definitions[3]!,
      outcome?.rolloutsFailed ?? null,
      source,
      'Gym reported no failed rollout count',
    ),
  };
  componentKeys.forEach((name, index) => {
    const value = effectiveMetric(
      outcome,
      outcome?.componentMeans[name] ?? null,
      successfulRollouts,
      attemptedRollouts,
    );
    metrics[`reward.${name}`] = scalarMetric(
      componentDefinitions[index]!,
      value,
      source,
      `Gym reported no reward component ${name}`,
    );
    const availability = outcome?.componentAvailability[name];
    const availabilityValue =
      availability && availability.attempted > 0
        ? availability.available / availability.attempted
        : null;
    metrics[`reward.${name}.availability`] = scalarMetric(
      componentAvailabilityDefinitions[index]!,
      availabilityValue,
      source,
      `Gym reported no component availability for ${name}`,
    );
    const availableMean = outcome?.componentAvailableMeans[name] ?? null;
    metrics[`reward.${name}.availableMean`] = scalarMetric(
      componentAvailableMeanDefinitions[index]!,
      availableMean,
      source,
      `Gym reported no available-only component mean for ${name}`,
    );
  });
  const evidence = [
    {
      id: 'native-result',
      kind: 'native-result',
      artifactRef: nativeResultRef,
      mediaType: 'application/json',
      sizeBytes: null,
      itemId: null,
      attemptId: null,
      access: 'private' as const,
      integrity:
        outcome === null ? ('missing' as const) : ('complete' as const),
    },
  ];
  const items: JsonValue[] = [];
  const nativeItems = outcome?.items ?? [];
  if (
    taskIds.length &&
    outcome !== null &&
    outcome.rollouts + outcome.rolloutsFailed > 0
  ) {
    const itemDefinitions = await Promise.all([
      definition(
        context.artifacts,
        'score',
        'score',
        'scalar',
        'gym.items.reward_mean',
        'Gym per-item mean reward; infrastructure-failed attempts count as zero',
      ),
      definition(
        context.artifacts,
        'successRate',
        'ratio',
        'scalar',
        'gym.items.pass_rate',
        'Gym per-item pass rate; infrastructure-failed attempts count as zero',
      ),
    ]);
    for (const taskId of taskIds) {
      const nativeItemIndex = nativeItems.findIndex(
        (item) => item.taskId === taskId,
      );
      const nativeItem =
        nativeItemIndex >= 0 ? nativeItems[nativeItemIndex]! : null;
      const comparisonPayload =
        nativeItem?.comparisons
          .filter((comparison) => comparison.matched !== true)
          .map((comparison) => ({
            field: comparison.field,
            reference: comparison.reference,
            actual: comparison.actual,
            status: comparison.status,
            matched: comparison.matched,
            score: comparison.score,
            raw_score: comparison.rawScore,
            weight: comparison.weight,
            reason: comparison.reason,
            rollout: comparison.rollout,
          })) ?? [];
      const comparisonMessage = JSON.stringify(comparisonPayload);
      const comparisonDiagnostics =
        comparisonPayload.length === 0
          ? []
          : [
              {
                kind: 'optimizer-comparison',
                code: 'field-comparisons',
                message:
                  comparisonMessage.length <= 8000
                    ? comparisonMessage
                    : JSON.stringify({
                        comparisons: comparisonPayload.slice(0, 16),
                        truncated: true,
                        omitted: Math.max(
                          0,
                          comparisonPayload.length - 16,
                        ),
                      }),
                source: {
                  artifactRef: nativeResultRef,
                  pointer: `/outcome/items/${nativeItemIndex}/comparisons`,
                },
                truncated: comparisonMessage.length > 8000,
              },
            ];
      const sparseAvailability =
        nativeItem &&
        Object.values(nativeItem.componentAvailability).some(
          (entry) => entry.available < entry.attempted,
        );
      const availabilityDiagnostics =
        nativeItem && sparseAvailability
          ? [
              {
                kind: 'optimizer-availability',
                code: 'component-availability',
                message: JSON.stringify(
                  {
                    availability: nativeItem.componentAvailability,
                    attemptMeans: nativeItem.componentMeans,
                    availableMeans: nativeItem.componentAvailableMeans,
                  },
                ),
                source: {
                  artifactRef: nativeResultRef,
                  pointer: `/outcome/items/${nativeItemIndex}/component_availability`,
                },
                truncated: false,
              },
            ]
          : [];
      const nativeDiagnostics =
        nativeItem?.diagnostics
          .map((diagnostic, index) => ({ diagnostic, index }))
          .filter(
            ({ diagnostic }) =>
              diagnostic.code !== 'extracted_answer',
          )
          .map(({ diagnostic, index }) => ({
            kind: diagnostic.kind,
            code: diagnostic.code,
            message: diagnostic.message,
            source: {
              artifactRef: nativeResultRef,
              pointer: `/outcome/items/${nativeItemIndex}/diagnostics/${index}`,
            },
            truncated: diagnostic.truncated,
          })) ?? [];
      const evaluationDiagnostics = [
        ...comparisonDiagnostics,
        ...availabilityDiagnostics,
        ...nativeDiagnostics,
      ];
      const evaluation =
        nativeItem === null
          ? null
          : await typed(
              context,
              'rsi.evaluation-feedback/v1',
              evaluationFeedbackSchema,
              {
                schemaVersion: 'rsi.evaluation-feedback/v1',
                itemId: taskId,
                attemptId: null,
                executionStatus: outcome.status,
                scoreStatus:
                  nativeItem.rewardMean === null ? 'unknown' : 'valid',
                passed:
                  nativeItem.passRate === null
                    ? null
                    : nativeItem.passRate >= 1,
                primaryReward: 'reward',
                passThreshold: 1,
                checks: nativeItem.checks.flatMap((check, index) =>
                  check.id.startsWith('answer-match/') ||
                  check.status === 'failed' ||
                  (check.score ?? 1) < 1
                    ? [
                        {
                          id: check.id,
                          status: check.status,
                          score: check.score,
                          reason: check.reason,
                          source: {
                            artifactRef: nativeResultRef,
                            pointer: `/outcome/items/${nativeItemIndex}/checks/${index}`,
                          },
                        },
                      ]
                    : [],
                ),
                checksComplete: nativeItem.rollouts > 0,
                diagnostics: evaluationDiagnostics.slice(0, 32),
                truncated:
                  nativeItem.truncated ||
                  evaluationDiagnostics.length > 32,
                source: {
                  artifactRef: nativeResultRef,
                  pointer: `/outcome/items/${nativeItemIndex}`,
                },
              },
            );
      const details = await typed(
        context,
        'measurement.gym/item/v1',
        gymItemSchema,
        {
          evalId: outcome.evalId,
          taskId,
          status: outcome.status,
          perRolloutRef: outcome.perRolloutRef,
          rewardMean: nativeItem?.rewardMean ?? null,
          passRate: nativeItem?.passRate ?? null,
          componentMeans: nativeItem?.componentMeans ?? {},
          componentAvailableMeans:
            nativeItem?.componentAvailableMeans ?? {},
          componentAvailability: availabilityJson(
            nativeItem?.componentAvailability ?? {},
          ),
          rollouts: nativeItem?.rollouts ?? 0,
          rolloutsFailed: nativeItem?.rolloutsFailed ?? 0,
          truncated: nativeItem?.truncated ?? false,
        },
      );
      const itemEvidence = {
        schemaVersion: 'rsi.measurement-evidence/v1',
        entries: [
          {
            id: `${taskId}/native-result`,
            kind: 'native-result',
            artifactRef: nativeResultRef,
            mediaType: 'application/json',
            sizeBytes: null,
            itemId: taskId,
            attemptId: null,
            access: 'private',
            integrity: 'partial',
          },
        ],
      };
      validate(measurementEvidenceSchema, itemEvidence, 'item evidence');
      const itemAttempted =
        (nativeItem?.rollouts ?? 0) + (nativeItem?.rolloutsFailed ?? 0);
      const itemRewardMean = effectiveMetric(
        outcome,
        nativeItem?.rewardMean ?? null,
        nativeItem?.rollouts ?? 0,
        itemAttempted,
      );
      const itemPassRate = effectiveMetric(
        outcome,
        nativeItem?.passRate ?? null,
        nativeItem?.rollouts ?? 0,
        itemAttempted,
      );
      const itemSource = {
        artifactRef: nativeResultRef,
        pointer:
          nativeItemIndex >= 0
            ? `/outcome/items/${nativeItemIndex}`
            : '/outcome/items',
      };
      const itemMetrics: JsonObject = {
        score: scalarMetric(
          itemDefinitions[0]!,
          itemRewardMean,
          itemSource,
          'Gym reported no item reward',
        ),
        successRate: scalarMetric(
          itemDefinitions[1]!,
          itemPassRate,
          itemSource,
          'Gym reported no item pass rate',
        ),
      };
      items.push({
        id: taskId,
        subject: { kind: 'task', id: taskId, parameters: null },
        status: nativeItem === null ? 'unknown' : status,
        coverage:
          nativeItem === null || itemAttempted === 0 ? 'none' : 'complete',
        comparisonKey,
        metrics: itemMetrics,
        evaluation,
        evidenceIndexRef: await context.artifacts.putJson(itemEvidence),
        details,
      });
    }
  }
  const itemList = { schemaVersion: 'rsi.measurement-items/v1', items };
  validate(measurementItemsSchema, itemList, 'measurement items');
  const itemsRef = await context.artifacts.putJson(itemList);
  const evidenceList = {
    schemaVersion: 'rsi.measurement-evidence/v1',
    entries: evidence,
  };
  validate(measurementEvidenceSchema, evidenceList, 'measurement evidence');
  const evidenceIndexRef = await context.artifacts.putJson(evidenceList);
  const condition = {
    protocol: 1,
    kind: 'gym',
    known,
    reasons,
    fixed: {
      config: {
        adapter: request.adapter,
        benchmark: request.benchmark,
        split: request.split,
        tier: request.tier,
        seed: request.seed,
        tasks: taskIds,
        harnessManifest: request.harnessManifest ?? null,
      },
      source: null,
      identity,
      solver: null,
      taskIds,
      serviceResources: { baseUrl: input.baseUrl },
      environments: [],
    },
    candidateFactors: ['candidateRef', 'candidateDigest'],
  };
  const provenance = {
    nativeResult: {
      kind: 'gym-eval',
      exitCode: null,
      runId: outcome?.evalId ?? null,
      jobId: null,
      resultRef: nativeResultRef,
    },
    snapshotDigest: null,
    runIdentity: identity,
    solverProvenance: null,
    source: null,
    configuration: { baseUrl: input.baseUrl, requestDefaults: request },
    collectedAt: finishedAt,
    metricsRevision: null,
    usageKnown: outcome !== null,
  };
  const diagnostic =
    failure !== null
      ? failure
      : outcome !== null && outcome.errorCode !== null
        ? {
            code: outcome.errorCode,
            message: outcome.errorMessage,
            fixHint: outcome.errorFixHint,
          }
        : null;
  const measurement: JsonObject = {
    schemaVersion: 'rsi.measurement/v1',
    ref: `measurement-${context.callId}`,
    experimentId: context.experimentId,
    callId: context.callId,
    candidateRef: input.candidateRef,
    evaluator: {
      pluginId: 'evaluator.gym',
      implementationDigest: await adapterIdentity(),
    },
    startedAt: input.startedAt,
    finishedAt,
    status,
    coverage,
    comparisonKey,
    conditions: await typed(
      context,
      'measurement.conditions/v1',
      conditionsSchema,
      condition,
    ),
    provenance: await typed(
      context,
      'measurement.provenance/v1',
      provenanceSchema,
      provenance,
    ),
    metrics,
    itemsRef,
    evidenceIndexRef,
    profile: await typed(context, 'measurement.gym/v1', gymProfileSchema, {
      evalId: outcome?.evalId ?? null,
      candidateDigest: outcome?.candidateDigest ?? null,
      benchmark: request.benchmark,
      split: request.split,
      tier: request.tier,
      seed: request.seed,
      status: outcome?.status ?? 'unknown',
      requestedTaskIds: taskIds,
      rewardMean: outcome?.rewardMean ?? null,
      passRate: outcome?.passRate ?? null,
      componentMeans: outcome?.componentMeans ?? {},
      componentAvailableMeans: outcome?.componentAvailableMeans ?? {},
      componentAvailability: availabilityJson(
        outcome?.componentAvailability ?? {},
      ),
      rollouts: outcome?.rollouts ?? 0,
      rolloutsFailed: outcome?.rolloutsFailed ?? 0,
      rolloutsAttempted: outcome?.rolloutsAttempted ?? null,
      trusted: outcome?.trusted ?? null,
      manifestSchemaVersion: outcome?.manifestSchemaVersion ?? null,
      environmentDigest: outcome?.environmentDigest ?? null,
      harnessManifestDigest: outcome?.harnessManifestDigest ?? null,
      evaluationDigest: outcome?.evaluationDigest ?? null,
      perRolloutRef: outcome?.perRolloutRef ?? null,
      warnings: [...(outcome?.warnings ?? [])],
      failureReason: known ? null : reasons.join('; '),
    }),
    diagnosticsRef:
      diagnostic === null ? null : await context.artifacts.putJson(diagnostic),
    extensions: [],
  };
  validateMeasurement(measurement);
  const measurementRef = await context.recordMeasurement(measurement);
  const comparable =
    status === 'succeeded' && coverage === 'complete' && comparisonKey !== null;
  return {
    measurementRef,
    status,
    comparable,
    reason: comparableReason(outcome, failure, comparisonKey, coverage, status),
  };
}

function conditionReasons(outcome: GymEvalOutcome | null): string[] {
  if (outcome === null) return ['No Gym result was recorded'];
  const reasons: string[] = [];
  if (outcome.status !== 'completed')
    reasons.push(`Gym status is ${outcome.status}`);
  if (outcome.trusted !== true)
    reasons.push(
      outcome.trusted === false
        ? 'Gym marked the result untrusted (overfit guard)'
        : 'Gym reported no overfit-guard trust decision',
    );
  if (outcome.candidateDigest === null)
    reasons.push('Gym reported no candidate digest');
  if (outcome.environmentDigest === null)
    reasons.push('Gym reported no environment digest');
  if (outcome.harnessManifestDigest === null)
    reasons.push('Gym reported no harness manifest digest');
  if (outcome.manifestSchemaVersion === null)
    reasons.push('Gym reported no manifest schema version');
  if (outcome.evaluationDigest === null)
    reasons.push('Gym reported no evaluation digest');
  if (outcome.datasetVersion === null)
    reasons.push('Gym reported no dataset version');
  if (outcome.experimentProfileId === null)
    reasons.push('Gym reported no experiment profile identity');
  return reasons;
}

function scalarMetric(
  definitionRef: string,
  value: number | null,
  source: { artifactRef: string; pointer: string },
  reason: string,
): JsonObject {
  if (value === null)
    return {
      definitionRef,
      status: 'unavailable',
      value: null,
      reason,
      source: null,
    };
  return {
    definitionRef,
    status: 'available',
    value: { kind: 'scalar', value },
    source,
  };
}

function measurementStatus(
  outcome: GymEvalOutcome | null,
  failure: JsonObject | null,
): Measurement['status'] {
  if (failure !== null || outcome === null) return 'failed';
  if (outcome.status === 'completed' && outcome.trusted === true)
    return 'succeeded';
  if (outcome.status === 'failed' || outcome.status === 'budget_exhausted')
    return 'failed';
  return 'unknown';
}

function measurementCoverage(
  outcome: GymEvalOutcome | null,
  taskIds: readonly string[],
): Measurement['coverage'] {
  if (outcome === null) return 'unknown';
  const attempted = new Set(
    outcome.items
      .filter((item) => item.rollouts + item.rolloutsFailed > 0)
      .map((item) => item.taskId),
  );
  const covered = taskIds.filter((taskId) => attempted.has(taskId)).length;
  if (covered === 0) return 'none';
  return covered === taskIds.length ? 'complete' : 'partial';
}

function comparableReason(
  outcome: GymEvalOutcome | null,
  failure: JsonObject | null,
  comparisonKey: string | null,
  coverage: Measurement['coverage'],
  status: Measurement['status'],
): string | null {
  if (failure !== null) return 'Gym evaluation failed before a usable result';
  if (outcome === null) return 'No Gym result was recorded';
  if (outcome.trusted !== true)
    return outcome.trusted === false
      ? 'Gym marked the result untrusted (overfit guard)'
      : 'Gym reported no overfit-guard trust decision';
  if (status !== 'succeeded') return `Gym result status is ${outcome.status}`;
  if (comparisonKey === null) return 'Conditions are not fully known';
  if (coverage !== 'complete') return 'Rollout coverage is incomplete';
  return null;
}

function effectiveMetric(
  outcome: GymEvalOutcome | null,
  value: number | null | undefined,
  successful: number,
  attempted: number,
): number | null {
  if (outcome === null || value === null || value === undefined) return null;
  if (outcome.rolloutsAttempted !== null) return value;
  if (attempted === 0) return null;
  return (value * successful) / attempted;
}
