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

import type { JsonObject, JsonValue } from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';
import {
  GymHttpClient,
  GymHttpError,
  type GymHttpClientOptions,
  optionalObject,
  sleep,
} from '../internal/http.js';

/** The bounded slice of the Gym `eval_service` contract that ember-rsi consumes. */
export interface GymEvalRequest {
  candidateId: string;
  candidateDigest: string;
  /** Host path to a temporary Gym submission directory (directory transport). */
  candidateDir?: string;
  /** Content-addressed Gym store reference (upload transport). */
  candidateStoreRef?: string;
  adapter: string;
  benchmark: string;
  split: string;
  tier: string;
  seed: number;
  taskIds?: readonly string[];
  budget?: GymEvalBudget;
  harnessManifest?: string;
}

export interface GymEvalBudget {
  maxRollouts?: number;
  timeoutS?: number;
}

export type GymEvalStatus =
  | 'queued'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'budget_exhausted';

export interface GymEvalItemCheck {
  id: string;
  status: string;
  score: number | null;
  reason: string | null;
}

export interface GymEvalItemDiagnostic {
  kind: string;
  code: string | null;
  message: string;
  truncated: boolean;
}

export interface GymComponentAvailability {
  available: number;
  attempted: number;
}

export interface GymFieldComparison {
  field: string;
  reference: JsonValue;
  actual: JsonValue;
  status: string;
  matched: boolean | null;
  score: number | null;
  rawScore: number | null;
  weight: number | null;
  reason: string | null;
  rollout: number | null;
}

export interface GymEvalItem {
  taskId: string;
  rollouts: number;
  rewardMean: number | null;
  passRate: number | null;
  rolloutsFailed: number;
  componentMeans: Record<string, number>;
  componentAvailableMeans: Record<string, number>;
  componentAvailability: Record<string, GymComponentAvailability>;
  checks: readonly GymEvalItemCheck[];
  diagnostics: readonly GymEvalItemDiagnostic[];
  comparisons: readonly GymFieldComparison[];
  truncated: boolean;
}

export interface GymEvalOutcome {
  evalId: string;
  candidateDigest: string | null;
  status: GymEvalStatus;
  rewardMean: number | null;
  passRate: number | null;
  componentMeans: Record<string, number>;
  componentAvailableMeans: Record<string, number>;
  componentAvailability: Record<string, GymComponentAvailability>;
  rollouts: number;
  rolloutsFailed: number;
  rolloutsAttempted: number | null;
  trusted: boolean | null;
  experimentProfileId: string | null;
  datasetVersion: string | null;
  manifestSchemaVersion: number | null;
  harnessManifestDigest: string | null;
  environmentDigest: string | null;
  evaluationDigest: string | null;
  perRolloutRef: string | null;
  items: readonly GymEvalItem[];
  totalTokens: number;
  wallTimeS: number;
  errorCode: string | null;
  errorMessage: string | null;
  errorFixHint: string | null;
  warnings: readonly string[];
}

export interface GymClientOptions extends GymHttpClientOptions {
  intervalMs?: number;
  timeoutMs?: number;
}

export interface GymEvaluateOptions {
  /** Persist the eval id before polling so an interrupted run is recoverable. */
  onSubmitted?: (evalId: string) => Promise<void> | void;
  /** Reports queued results with their attempted-rollout count when provided. */
  onPending?: (evalId: string, rolloutsAttempted: number | null) => void;
}

export class GymEvaluationError extends Error {
  constructor(
    message: string,
    readonly details: {
      phase: 'submit' | 'poll';
      evalId: string | null;
      submitted: boolean;
      outcomeUnknown: boolean;
    },
  ) {
    super(message);
    this.name = 'GymEvaluationError';
  }
}

export class GymEvaluationClient {
  private readonly http: GymHttpClient;
  private readonly intervalMs: number;
  private readonly timeoutMs: number;

  constructor(options: GymClientOptions) {
    this.http = new GymHttpClient(options);
    this.intervalMs = options.intervalMs ?? 2000;
    this.timeoutMs = options.timeoutMs ?? 30 * 60 * 1000;
  }

  async evaluate(
    request: GymEvalRequest,
    signal: AbortSignal,
    options: GymEvaluateOptions = {},
  ): Promise<GymEvalOutcome> {
    let evalId: string | null = null;
    let submitted = false;
    let requestDispatched = false;
    try {
      requestDispatched = true;
      const first = await this.post('/gym_evaluate', body(request), signal);
      evalId = stringOf(first.eval_id, 'eval_id');
      if (statusOf(first.status) === 'rejected')
        throw new GymEvaluationError(
          `Gym rejected the evaluation: ${errorMessage(first)}`,
          { phase: 'submit', evalId, submitted: false, outcomeUnknown: false },
        );
      submitted = true;
      const warnings: string[] = [];
      try {
        await options.onSubmitted?.(evalId);
      } catch (error) {
        warnings.push(
          `Gym eval id ${evalId} was accepted but not persisted: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      const result = await this.finish(
        first,
        evalId,
        signal,
        options.onPending,
      );
      return warnings.length === 0
        ? result
        : { ...result, warnings: [...result.warnings, ...warnings] };
    } catch (error) {
      if (error instanceof GymEvaluationError) throw error;
      const httpError = error instanceof GymHttpError ? error : null;
      const knownRejection =
        httpError !== null &&
        httpError.path === '/gym_evaluate' &&
        httpError.statusCode < 500;
      const outcomeUnknown =
        submitted || (requestDispatched && !knownRejection);
      throw new GymEvaluationError(
        error instanceof Error ? error.message : String(error),
        {
          phase: submitted ? 'poll' : 'submit',
          evalId,
          submitted: submitted || outcomeUnknown,
          outcomeUnknown,
        },
      );
    }
  }

  /** Resume polling for an eval id persisted by a previous attempt. */
  async awaitResult(
    evalId: string,
    signal: AbortSignal,
    onPending?: GymEvaluateOptions['onPending'],
  ): Promise<GymEvalOutcome> {
    try {
      return await this.finish(null, evalId, signal, onPending);
    } catch (error) {
      if (error instanceof GymEvaluationError) throw error;
      throw new GymEvaluationError(
        error instanceof Error ? error.message : String(error),
        { phase: 'poll', evalId, submitted: true, outcomeUnknown: true },
      );
    }
  }

  private async finish(
    raw: JsonObject | null,
    evalId: string,
    signal: AbortSignal,
    onPending?: GymEvaluateOptions['onPending'],
  ): Promise<GymEvalOutcome> {
    const deadline = Date.now() + this.timeoutMs;
    let current = raw;
    while (current === null || statusOf(current.status) === 'queued') {
      if (Date.now() >= deadline)
        throw new GymEvaluationError(
          `Gym evaluation ${evalId} did not finish within ${this.timeoutMs}ms`,
          { phase: 'poll', evalId, submitted: true, outcomeUnknown: true },
        );
      if (current && onPending) {
        const metrics = current.metrics;
        const attempted =
          metrics && typeof metrics === 'object' && !Array.isArray(metrics)
            ? integerOrNull(metrics.rollouts_attempted)
            : null;
        onPending(evalId, attempted);
      }
      await sleep(this.intervalMs, signal);
      current = await this.resultOrNull(evalId, signal);
    }
    return outcome(current);
  }
  async result(evalId: string, signal: AbortSignal): Promise<JsonObject> {
    const value = await this.resultOrNull(evalId, signal);
    if (value !== null) return value;
    throw new GymEvaluationError(`Gym has no result for ${evalId}`, {
      phase: 'poll',
      evalId,
      submitted: true,
      outcomeUnknown: true,
    });
  }
  private async resultOrNull(
    evalId: string,
    signal: AbortSignal,
  ): Promise<JsonObject | null> {
    const body = await this.post('/results', { eval_id: evalId }, signal);
    return body.found === true ? object(body.result, 'result') : null;
  }

  private async post(
    path: string,
    body: JsonObject,
    signal: AbortSignal,
  ): Promise<JsonObject> {
    return this.http.post(path, body, signal);
  }
}

function body(request: GymEvalRequest): JsonObject {
  return {
    candidate_id: request.candidateId,
    candidate_digest: request.candidateDigest,
    ...candidateLocation(request),
    adapter: request.adapter,
    benchmark: request.benchmark,
    split: request.split,
    tier: request.tier,
    seed: request.seed,
    ...(request.taskIds === undefined
      ? {}
      : { task_ids: [...request.taskIds] }),
    ...(request.budget === undefined
      ? {}
      : {
          budget: {
            ...(request.budget.maxRollouts === undefined
              ? {}
              : { max_rollouts: request.budget.maxRollouts }),
            ...(request.budget.timeoutS === undefined
              ? {}
              : { timeout_s: request.budget.timeoutS }),
          },
        }),
    ...(request.harnessManifest === undefined
      ? {}
      : { harness_manifest: request.harnessManifest }),
  };
}

function candidateLocation(request: GymEvalRequest): JsonObject {
  if (
    request.candidateDir !== undefined &&
    request.candidateStoreRef !== undefined
  )
    throw new Error(
      'Gym evaluation requires exactly one of candidateDir or candidateStoreRef',
    );
  if (request.candidateStoreRef !== undefined)
    return { candidate_store_ref: request.candidateStoreRef };
  if (request.candidateDir !== undefined)
    return { candidate_dir: request.candidateDir };
  throw new Error(
    'Gym evaluation requires exactly one of candidateDir or candidateStoreRef',
  );
}

function outcome(raw: JsonObject): GymEvalOutcome {
  const metrics = optionalObject(raw.metrics);
  const cost = optionalObject(raw.cost);
  const guard = optionalObject(raw.overfit_guard);
  const error = optionalObject(raw.error);
  return {
    evalId: stringOf(raw.eval_id, 'eval_id'),
    candidateDigest: stringOrNull(raw.candidate_digest),
    status: statusOf(raw.status),
    rewardMean: numberOrNull(metrics?.reward_mean),
    passRate: numberOrNull(metrics?.pass_rate),
    componentMeans: numericRecord(metrics?.component_means),
    componentAvailableMeans: numericRecord(
      metrics?.component_available_means,
    ),
    componentAvailability: availabilityRecord(metrics?.component_availability),
    rollouts: integerOf(metrics?.rollouts),
    rolloutsFailed: integerOf(metrics?.rollouts_failed),
    rolloutsAttempted: integerOrNull(metrics?.rollouts_attempted),
    trusted: booleanOrNull(guard?.trusted),
    experimentProfileId: stringOrNull(raw.experiment_profile_id),
    datasetVersion: stringOrNull(raw.dataset_version),
    manifestSchemaVersion: integerOrNull(raw.manifest_schema_version),
    harnessManifestDigest: stringOrNull(raw.harness_manifest_digest),
    environmentDigest: stringOrNull(raw.environment_digest),
    evaluationDigest: stringOrNull(raw.evaluation_digest),
    perRolloutRef: stringOrNull(raw.per_rollout_ref),
    items: Array.isArray(raw.items)
      ? raw.items
          .map(itemOf)
          .filter((item): item is GymEvalItem => item !== null)
      : [],
    totalTokens: integerOf(cost?.total_tokens),
    wallTimeS: numberOrNull(cost?.wall_time_s) ?? 0,
    errorCode: stringOrNull(error?.code),
    errorMessage: stringOrNull(error?.message),
    errorFixHint: stringOrNull(error?.fix_hint),
    warnings: Array.isArray(raw.warnings)
      ? raw.warnings.map((value) => String(value))
      : [],
  };
}

function itemOf(value: JsonValue): GymEvalItem | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null;
  const raw = value as JsonObject;
  const taskId = stringOrNull(raw.task_id);
  if (taskId === null || taskId.length === 0) return null;
  return {
    taskId,
    rollouts: integerOf(raw.rollouts),
    rewardMean: numberOrNull(raw.reward_mean),
    passRate: numberOrNull(raw.pass_rate),
    rolloutsFailed: integerOf(raw.rollouts_failed),
    componentMeans: numericRecord(raw.component_means),
    componentAvailableMeans: numericRecord(
      raw.component_available_means,
    ),
    componentAvailability: availabilityRecord(raw.component_availability),
    checks: Array.isArray(raw.checks)
      ? raw.checks
          .map(checkOf)
          .filter((check): check is GymEvalItemCheck => check !== null)
      : [],
    diagnostics: Array.isArray(raw.diagnostics)
      ? raw.diagnostics
          .map(diagnosticOf)
          .filter(
            (diagnostic): diagnostic is GymEvalItemDiagnostic =>
              diagnostic !== null,
          )
      : [],
    comparisons: Array.isArray(raw.comparisons)
      ? raw.comparisons
          .map(comparisonOf)
          .filter(
            (comparison): comparison is GymFieldComparison =>
              comparison !== null,
          )
      : [],
    truncated: raw.truncated === true,
  };
}

function checkOf(value: JsonValue): GymEvalItemCheck | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null;
  const raw = value as JsonObject;
  const id = stringOrNull(raw.id);
  const status = stringOrNull(raw.status);
  if (id === null || status === null) return null;
  return {
    id,
    status,
    score: numberOrNull(raw.score),
    reason: stringOrNull(raw.reason),
  };
}

function diagnosticOf(value: JsonValue): GymEvalItemDiagnostic | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null;
  const raw = value as JsonObject;
  const kind = stringOrNull(raw.kind);
  const message = stringOrNull(raw.message);
  if (kind === null || message === null) return null;
  return {
    kind,
    code: stringOrNull(raw.code),
    message,
    truncated: raw.truncated === true,
  };
}

function comparisonOf(value: JsonValue): GymFieldComparison | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null;
  const raw = value as JsonObject;
  const field = stringOrNull(raw.field);
  const status = stringOrNull(raw.status);
  if (field === null || status === null) return null;
  return {
    field,
    reference: raw.reference ?? null,
    actual: raw.actual ?? null,
    status,
    matched: booleanOrNull(raw.matched),
    score: numberOrNull(raw.score),
    rawScore: numberOrNull(raw.raw_score),
    weight: numberOrNull(raw.weight),
    reason: stringOrNull(raw.reason),
    rollout: integerOrNull(raw.rollout),
  };
}

function errorMessage(raw: JsonObject): string {
  const error = optionalObject(raw.error);
  return stringOrNull(error?.message) ?? 'no error payload';
}

function statusOf(value: JsonValue | undefined): GymEvalStatus {
  if (
    value === 'queued' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'rejected' ||
    value === 'budget_exhausted'
  )
    return value;
  throw new Error(`Gym returned an unknown status: ${String(value)}`);
}

function stringOf(value: JsonValue | undefined, label: string): string {
  return string(value, label);
}

function stringOrNull(value: JsonValue | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

function numberOrNull(value: JsonValue | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function numericRecord(value: JsonValue | undefined): Record<string, number> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return {};
  const result: Record<string, number> = {};
  for (const [name, item] of Object.entries(value as JsonObject).sort(
    ([left], [right]) => left.localeCompare(right),
  ))
    if (typeof item === 'number' && Number.isFinite(item)) result[name] = item;
  return result;
}

function availabilityRecord(
  value: JsonValue | undefined,
): Record<string, GymComponentAvailability> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return {};
  const result: Record<string, GymComponentAvailability> = {};
  for (const [name, raw] of Object.entries(value as JsonObject).sort(
    ([left], [right]) => left.localeCompare(right),
  )) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as JsonObject;
    result[name] = {
      available: integerOf(record.available),
      attempted: integerOf(record.attempted),
    };
  }
  return result;
}

function integerOf(value: JsonValue | undefined): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : 0;
}

function integerOrNull(value: JsonValue | undefined): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : null;
}

function booleanOrNull(value: JsonValue | undefined): boolean | null {
  return typeof value === 'boolean' ? value : null;
}
