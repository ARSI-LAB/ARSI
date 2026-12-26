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

import type { HarnessStage, ViewPage } from '../../src/contracts/dashboard.js';
import type {
  AisbenchObservation,
  NativeDataTable,
} from '../../src/contracts/aisbench-observation.js';
import { connectionError, setDisconnected } from './connection-state.js';
import type { JsonValue } from '../../src/contracts/json.js';
import { isStructureRangePreviewBounds } from '../../src/shared/observation/policy-range-preview.js';
import { agentRecordRound } from '../../src/shared/observation/agent-round.js';
import type {
  PolicyStructure,
  StructureExpressionPreview,
} from '../../src/shared/observation/policy-structure.js';
export type {
  PolicyStructure,
  StructureDataEdge,
  StructureDataNode,
  StructureDetail,
  StructureFlowEdge,
  StructureStep,
} from '../../src/shared/observation/policy-structure.js';
import type {
  CallTrace,
  CallInstructions,
  ObservationSource,
} from '../../src/contracts/observation.js';
import type {
  ExperimentUpdates,
  ExperimentDetails,
  ArtifactPreview,
  CallDetail,
  CallSummary,
  AttemptSummary,
  CandidateSummary,
  ExperimentOverview,
  ExperimentSummary,
  ExperimentPage,
  JsonPreview,
  MeasurementSummary,
  MetricObservation,
  MetricRecord,
  Page,
} from '../../src/contracts/observation.js';
export type {
  ArtifactPreview,
  ExperimentDetails,
  MetricObservation,
  ResultReference,
  CallDetail,
  CallSummary,
  AttemptSummary,
  CandidateSummary,
  ExperimentOverview,
  ExperimentSummary,
  JsonPreview,
  MeasurementSummary,
  MetricRecord,
  ObservationSource,
  Page,
} from '../../src/contracts/observation.js';

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid observation response');
  return value as RecordValue;
}
function text(value: unknown): string {
  if (typeof value !== 'string')
    throw new Error('Invalid text in observation response');
  return value;
}
function nullable(value: unknown): string | null {
  return value === null ? null : text(value);
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error('Invalid number in observation response');
  return value;
}
function array<T>(value: unknown, parse: (raw: unknown) => T): T[] {
  if (!Array.isArray(value))
    throw new Error('Invalid list in observation response');
  return value.map(parse);
}
function numbers(value: unknown): Record<string, number> {
  return Object.fromEntries(
    Object.entries(record(value)).map(([key, item]) => [key, number(item)]),
  );
}
export function preview(value: unknown): JsonPreview | null {
  if (value === null) return null;
  const data = record(value);
  if (typeof data.truncated !== 'boolean')
    throw new Error('Invalid preview response');
  return { text: text(data.text), truncated: data.truncated };
}
export function parsePage<T>(
  parse: (raw: unknown) => T,
): (raw: unknown) => Page<T> {
  return (raw) => {
    const data = record(raw),
      total = number(data.total),
      nextOffset = data.nextOffset === null ? null : number(data.nextOffset);
    if (
      !Number.isInteger(total) ||
      total < 0 ||
      (nextOffset !== null && (!Number.isInteger(nextOffset) || nextOffset < 0))
    )
      throw new Error('Invalid pagination response');
    return { items: array(data.items, parse), total, nextOffset };
  };
}
export function parseExperiment(raw: unknown): ExperimentSummary {
  const data = record(raw);
  return {
    id: text(data.id),
    recipeId: nullable(data.recipeId),
    policyRef: nullable(data.policyRef ?? null),
    status: text(data.status),
    startedAt: nullable(data.startedAt),
    finishedAt: nullable(data.finishedAt),
    error: nullable(data.error),
  };
}
export function parseOverview(raw: unknown): ExperimentOverview {
  const data = record(raw);
  const official =
    data.official === undefined ? undefined : record(data.official);
  const config = data.watchdogConfig;
  const settings =
    config === undefined || config === false ? config : record(config);
  return {
    ...parseExperiment(data),
    ...(data.failedCall === undefined
      ? {}
      : {
          failedCall: {
            callId: text(record(data.failedCall).callId),
            attemptId: text(record(data.failedCall).attemptId),
          },
        }),
    ...(official &&
    typeof official.score === 'number' &&
    typeof official.adoptionCount === 'number' &&
    typeof official.pendingValidations === 'number'
      ? {
          official: {
            score: official.score,
            testScore:
              typeof official.testScore === 'number'
                ? official.testScore
                : null,
            adoptionCount: official.adoptionCount,
            pendingValidations: official.pendingValidations,
          },
        }
      : {}),
    ...(typeof data.reflectionEnabled === 'boolean' && {
      reflectionEnabled: data.reflectionEnabled,
    }),
    ...(data.memoryLibrary == null
      ? {}
      : { memoryLibrary: text(data.memoryLibrary) }),
    ...(settings === false && { watchdogConfig: false as const }),
    ...(settings && {
      watchdogConfig: {
        mode: text(settings.mode),
        agentRef: nullable(settings.agentRef),
        promptFile: nullable(settings.promptFile),
      },
    }),
    ...(data.watchdog === undefined
      ? {}
      : {
          watchdog: array(data.watchdog, (value) => {
            const item = record(value);
            return {
              id: text(item.id),
              at: text(item.at),
              mode: text(item.mode),
              trigger: text(item.trigger),
              detail: text(item.detail),
              decision: nullable(item.decision),
              reason: nullable(item.reason),
              actions: array(item.actions, text),
              changedFields: array(item.changedFields ?? [], text),
              replayProgress: nullable(item.replayProgress ?? null),
              evidence: array(item.evidence, text),
              outcome: text(item.outcome),
              error: nullable(item.error),
            };
          }),
        }),
    observedAt: text(data.observedAt),
    usage: data.usage === null ? null : numbers(data.usage),
    limits: numbers(data.limits),
  };
}
function parseCall(raw: unknown): CallSummary {
  const data = record(raw);
  const memory = data.memory == null ? undefined : record(data.memory);
  return {
    ...(memory
      ? {
          memory: {
            library: text(memory.library),
            status: text(memory.status),
            reason: text(memory.reason),
            durationMs: number(memory.durationMs),
            toolCalls: number(memory.toolCalls),
            injected: number(memory.injected),
          },
        }
      : {}),
    callId: text(data.callId),
    ...(data.attemptId === undefined
      ? {}
      : { attemptId: text(data.attemptId) }),
    parentCallId: nullable(data.parentCallId),
    bindingId: text(data.bindingId),
    memoryRef: data.memoryRef == null ? null : text(data.memoryRef),
    ...(data.policyRevisionRef == null
      ? {}
      : { policyRevisionRef: text(data.policyRevisionRef) }),
    revisionRef: data.revisionRef == null ? null : text(data.revisionRef),
    triggerPath: data.triggerPath == null ? null : text(data.triggerPath),
    pluginId: text(data.pluginId),
    contractId: nullable(data.contractId),
    path: nullable(data.path),
    status: text(data.status),
    startedAt: nullable(data.startedAt),
    finishedAt: nullable(data.finishedAt),
    error: nullable(data.error),
  };
}
export function parseAttempts(raw: unknown): AttemptSummary[] {
  return array(raw, (item) => {
    const data = record(item);
    return {
      ...parseCall(data),
      attemptId: text(data.attemptId),
      ownerAttemptId: text(data.ownerAttemptId),
      ...(data.reusedByAttemptIds === undefined
        ? {}
        : { reusedByAttemptIds: array(data.reusedByAttemptIds, text) }),
      retryOf: nullable(data.retryOf),
      parentAttemptId: nullable(data.parentAttemptId),
    };
  });
}
export function parseCallDetail(raw: unknown): CallDetail {
  const data = record(raw);
  return {
    ...parseCall(data),
    ...(data.memoryFindings
      ? {
          memoryFindings: array(data.memoryFindings, (raw) => {
            const item = record(raw);
            return {
              id: text(item.id),
              experienceId: text(item.experienceId),
              topic: text(item.topic),
              finding: text(item.finding),
              updatedAt: text(item.updatedAt),
              conditions: nullable(item.conditions),
              advice: nullable(item.advice),
              ...(item.total !== undefined
                ? { total: number(item.total), injected: number(item.injected) }
                : {}),
            };
          }),
        }
      : {}),
    ...(data.memoryQueries
      ? {
          memoryQueries: array(data.memoryQueries, (raw) => {
            const query = record(raw);
            return {
              name: text(query.name),
              status: text(query.status),
              input: text(query.input),
            };
          }),
        }
      : {}),
    input: preview(data.input),
    output: preview(data.output),
  };
}
function parseCandidate(raw: unknown): CandidateSummary {
  const data = record(raw);
  return {
    ref: text(data.ref),
    parentRef: nullable(data.parentRef),
    createdByAttemptId: nullable(data.createdByAttemptId ?? null),
    artifactRef: text(data.artifactRef),
    batchPosition:
      data.batchPosition == null ? undefined : number(data.batchPosition),
    originPath:
      data.originPath === undefined ? null : nullable(data.originPath),
  };
}
function parseMetric(raw: unknown): MetricObservation {
  const data = record(raw);
  return {
    name: text(data.name),
    definitionRef: text(data.definitionRef),
    unit: text(data.unit),
    description: text(data.description),
    status: text(data.status),
    reason: nullable(data.reason),
    values: Object.fromEntries(
      Object.entries(record(data.values)).map(([key, value]) => [
        key,
        value === null ? null : number(value),
      ]),
    ),
  };
}
export function parseMeasurement(raw: unknown): MeasurementSummary {
  const data = record(raw);
  return {
    profileSchemaId: nullable(data.profileSchemaId ?? null),
    diagnosticsRef:
      data.diagnosticsRef === undefined ? null : nullable(data.diagnosticsRef),
    ref: text(data.ref),
    candidateRef: text(data.candidateRef),
    callId: text(data.callId),
    ...(data.attemptId === undefined
      ? {}
      : { attemptId: text(data.attemptId) }),
    status: text(data.status),
    coverage: text(data.coverage),
    comparisonKey: nullable(data.comparisonKey),
    startedAt: nullable(data.startedAt),
    finishedAt: nullable(data.finishedAt),
    metrics: array(data.metrics, parseMetric),
  };
}
function parseMetricRecord(raw: unknown): MetricRecord {
  const data = record(raw);
  const item = data.item === null ? null : record(data.item);
  return {
    ...parseMeasurement(data),
    item: item
      ? {
          id: text(item.id),
          metricsPromoted: item.metricsPromoted === true,
          subjectKind: text(item.subjectKind),
          subjectId: text(item.subjectId),
          parametersRef: nullable(item.parametersRef),
        }
      : null,
  };
}
export const parseMetricRecords = parsePage(parseMetricRecord);
export function parseExperiments(raw: unknown): ExperimentPage {
  return {
    ...parsePage(parseExperiment)(raw),
    policies: array(record(raw).policies, text),
  };
}
export const parseCalls = parsePage(parseCall);
export const parseCandidates = parsePage(parseCandidate);
function nativeTable(raw: unknown): NativeDataTable {
  const data = record(raw);
  return {
    columns: array(data.columns, text),
    rows: array(data.rows, (row) => array(row, text)),
  };
}
export const parseAisbench = (raw: unknown): AisbenchObservation[] | null =>
  raw === null
    ? null
    : array(raw, (value) => {
        const data = record(value);
        return {
          source:
            data.source === 'local' || data.source === 'archive'
              ? data.source
              : undefined,
          hasEngine: data.hasEngine === true,
          measurementRef: text(data.measurementRef),
          workload: text(data.workload),
          report: text(data.report),
          reportId:
            typeof data.reportId === 'string' ? data.reportId : undefined,
          totals: Object.fromEntries(
            Object.entries(record(data.totals)).map(([k, v]) => [k, text(v)]),
          ),
          notes: array(data.notes, text),
          engineStatus: text(data.engineStatus),
          distribution: nativeTable(data.distribution),
          requests: nativeTable(data.requests),
          timings: array(data.timings, (raw) => {
            const row = record(raw);
            return {
              index: number(row.index),
              start: number(row.start),
              firstToken: number(row.firstToken),
              end: number(row.end),
            };
          }),
          engine: nativeTable(data.engine),
          samples: nativeTable(data.samples),
        };
      });
export const parseMeasurements = parsePage(parseMeasurement);

/** This client has no mutation methods. Validate network data before rendering. */
export async function readObservation<T>(
  path: string,
  parse: (raw: unknown) => T,
  signal?: AbortSignal,
): Promise<T> {
  return readProjection('api/observation/experiments' + path, parse, signal);
}
export async function readObservationSource(
  signal?: AbortSignal,
): Promise<ObservationSource> {
  return readProjection(
    'api/observation/source',
    (raw) => {
      const { directory, tracerUrl } = record(raw);
      return {
        directory: nullable(directory),
        ...(tracerUrl === undefined ? {} : { tracerUrl: text(tracerUrl) }),
      };
    },
    signal,
  );
}
export async function readProjection<T>(
  url: string,
  parse: (raw: unknown) => T,
  signal?: AbortSignal,
): Promise<T> {
  const timeout = AbortSignal.timeout(15000);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeout.aborted) throw new Error('The data request timed out.');
    setDisconnected(true);
    throw new Error(connectionError);
  }
  setDisconnected(false);
  if ([502, 503, 504].includes(response.status))
    throw new Error(`Data temporarily unavailable (HTTP ${response.status}).`);
  const value: unknown = await response.json();
  if (!response.ok)
    throw new Error(
      typeof record(value).error === 'string'
        ? text(record(value).error)
        : `Request failed (${response.status})`,
    );
  return parse(value);
}

export function parseDetails(raw: unknown): ExperimentDetails {
  const data = record(raw);
  return {
    configuration: preview(data.configuration),
    result: preview(data.result),
    outputUnavailableReason: nullable(data.outputUnavailableReason ?? null),
    partialOutput: preview(data.partialOutput ?? null),
    resultReferences: array(data.resultReferences, (raw) => {
      const reference = record(raw);
      if (reference.kind !== 'candidate' && reference.kind !== 'measurement')
        throw new Error('Invalid result reference kind');
      return {
        kind: reference.kind,
        ref: text(reference.ref),
        path: text(reference.path),
      };
    }),
  };
}
export function parseArtifact(raw: unknown): ArtifactPreview {
  const data = record(raw);
  if (data.kind !== 'json' && data.kind !== 'file-tree')
    throw new Error('Invalid artifact kind');
  return {
    ref: text(data.ref),
    kind: data.kind,
    content: preview(data.content),
    unavailable: nullable(data.unavailable),
    files:
      data.files === null
        ? null
        : parsePage((raw) => {
            const file = record(raw);
            return {
              path: text(file.path),
              bytes: number(file.bytes),
              ...(file.digest === undefined
                ? {}
                : { digest: text(file.digest) }),
            };
          })(data.files),
  };
}

export function parseCallTrace(raw: unknown): CallTrace {
  const data = record(raw);
  if (
    !Array.isArray(data.items) ||
    typeof data.incomplete !== 'boolean' ||
    typeof data.total !== 'number' ||
    (data.nextOffset !== null && typeof data.nextOffset !== 'number')
  )
    throw new Error('Invalid trace response');
  return {
    total: data.total,
    nextOffset: data.nextOffset,
    incomplete: data.incomplete,
    finalResponses: array(data.finalResponses, (raw) => {
      const response = record(raw);
      return {
        runId: text(response.runId),
        sequence: number(response.sequence),
      };
    }),
    recording: choice(data.recording, [
      'open',
      'closed',
      'interrupted',
      'unavailable',
    ]),
    unavailable: nullable(data.unavailable),
    items: data.items.map((raw) => {
      const item = record(raw);
      if (typeof item.sequence !== 'number')
        throw new Error('Invalid trace sequence');
      return {
        sequence: item.sequence,
        round: agentRecordRound(item.round),
        at: nullable(item.at),
        type: text(item.type),
        runId: text(item.runId),
        native: jsonValue(item.native),
        event: jsonValue(item.event),
        payloadRef: nullable(item.payloadRef),
      };
    }),
  };
}

export function parseCallInstructions(raw: unknown): CallInstructions {
  const data = record(raw);
  const delegation = data.delegation === null ? null : record(data.delegation);
  return {
    submittedTask: preview(data.submittedTask),
    delegation: delegation
      ? {
          parentRunId: text(delegation.parentRunId),
          sequence: number(delegation.sequence),
          message: preview(delegation.message),
        }
      : null,
    workspaceInstructions: array(data.workspaceInstructions, (entry) => {
      const file = record(entry);
      const content = preview(file.content);
      if (!content) throw new Error('Invalid workspace instructions');
      return { path: text(file.path), content };
    }),
  };
}

function choice<T extends string>(value: unknown, values: readonly T[]): T {
  const result = values.find((candidate) => candidate === value);
  if (result === undefined) throw new Error('Invalid Policy structure value');
  return result;
}

export const parseAgentPayload = jsonValue;

function jsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return value;
  if (typeof value === 'number') return number(value);
  if (Array.isArray(value)) return value.map(jsonValue);
  return Object.fromEntries(
    Object.entries(record(value)).map(([key, item]) => [key, jsonValue(item)]),
  );
}

function parseStructureExpressionPreview(
  raw: unknown,
): StructureExpressionPreview {
  const item = record(raw);
  const location = text(item.location);
  const kind = choice(item.kind, ['config', 'value', 'range']);
  if (kind === 'config')
    return { location, kind, path: array(item.path, text) };
  if (kind === 'value') return { location, kind, value: jsonValue(item.value) };
  const start = number(item.start);
  const end = number(item.end);
  if (!isStructureRangePreviewBounds(start, end))
    throw new Error('Invalid Policy range preview bounds');
  return { location, kind, start, end };
}

/** Validate the single saved-definition response before graph layout or rendering. */
export function parsePolicyStructure(raw: unknown): PolicyStructure {
  const value = record(raw);
  const source = record(value.source);
  const availability = record(value.availability);
  const flow = record(value.flow);
  const data = record(value.data);
  const states = ['complete', 'partial', 'unavailable'] as const;
  const endpoint = (raw: unknown): { nodeId: string; portId: string } => {
    const item = record(raw);
    return { nodeId: text(item.nodeId), portId: text(item.portId) };
  };
  const model: PolicyStructure = {
    source: {
      experimentId: text(source.experimentId),
      policyId: nullable(source.policyId),
      definitionDigest: nullable(source.definitionDigest),
      snapshot: choice(source.snapshot, ['initial', 'revision']),
    },
    availability: {
      overall: choice(availability.overall, states),
      flow: choice(availability.flow, states),
      data: choice(availability.data, states),
      details: choice(availability.details, states),
    },
    steps: array(value.steps, (raw) => {
      const item = record(raw);
      return {
        id: text(item.id),
        localId: text(item.localId),
        label: text(item.label),
        type: choice(item.type, [
          'invoke',
          'state',
          'if',
          'loop',
          'foreach',
          'control',
        ]),
        location: text(item.location),
        scopeId: text(item.scopeId),
        childScopeIds: array(item.childScopeIds, text),
        detailId: text(item.detailId),
      };
    }),
    scopes: array(value.scopes, (raw) => {
      const item = record(raw);
      return {
        id: text(item.id),
        parentStepId: nullable(item.parentStepId),
        region: choice(item.region, [
          'root',
          'then',
          'else',
          'iteration',
          'item',
        ]),
        location: text(item.location),
        stepIds: array(item.stepIds, text),
        entryId: text(item.entryId),
        exitId: text(item.exitId),
      };
    }),
    flow: {
      nodes: array(flow.nodes, (raw) => {
        const item = record(raw);
        return {
          id: text(item.id),
          kind: choice(item.kind, ['step', 'entry', 'exit', 'failure']),
          stepId: nullable(item.stepId),
          scopeId: text(item.scopeId),
          label: text(item.label),
        };
      }),
      edges: array(flow.edges, (raw) => {
        const item = record(raw);
        return {
          id: text(item.id),
          source: text(item.source),
          target: text(item.target),
          kind: choice(item.kind, [
            'sequence',
            'branch',
            'repetition',
            'break',
            'continue',
            'fail',
          ]),
          label: nullable(item.label),
          location: text(item.location),
        };
      }),
    },
    data: {
      nodes: array(data.nodes, (raw) => {
        const item = record(raw);
        return {
          id: text(item.id),
          kind: choice(item.kind, [
            'step',
            'input',
            'config',
            'state',
            'output',
            'application',
            'loop',
            'item',
          ]),
          stepId: nullable(item.stepId),
          label: text(item.label),
          scopeId: text(item.scopeId),
          detailId: text(item.detailId),
          ports: array(item.ports, (raw) => {
            const port = record(raw);
            return {
              id: text(port.id),
              label: text(port.label),
              role: choice(port.role, [
                'field',
                'input',
                'output',
                'expression',
              ]),
              path: array(port.path, text),
              location: text(port.location),
            };
          }),
        };
      }),
      edges: array(data.edges, (raw) => {
        const item = record(raw);
        if (typeof item.dynamic !== 'boolean')
          throw new Error('Invalid Policy dynamic reference');
        return {
          id: text(item.id),
          source: endpoint(item.source),
          target: endpoint(item.target),
          kind: choice(item.kind, [
            'reference',
            'state-write',
            'item-binding',
            'output-mapping',
          ]),
          dynamic: item.dynamic,
          label: nullable(item.label),
          location: text(item.location),
        };
      }),
    },
    details: array(value.details, (raw) => {
      const item = record(raw);
      return {
        id: text(item.id),
        declaration: jsonValue(item.declaration),
        configuration: jsonValue(item.configuration),
        bindingId: nullable(item.bindingId),
        ...(item.expressionPreviews === undefined
          ? {}
          : {
              expressionPreviews: array(
                item.expressionPreviews,
                parseStructureExpressionPreview,
              ),
            }),
      };
    }),
    bindings: array(value.bindings, (raw) => {
      const item = record(raw);
      return {
        id: text(item.id),
        name: text(item.name),
        contract: nullable(item.contract),
        plugin: nullable(item.plugin),
        ...(item.pluginDescription === undefined
          ? {}
          : { pluginDescription: text(item.pluginDescription) }),
        configuration: jsonValue(item.configuration),
      };
    }),
    diagnostics: array(value.diagnostics, (raw) => {
      const item = record(raw);
      return {
        category: choice(item.category, [
          'missing-source',
          'unsupported-source',
          'invalid-source',
          'analysis',
          'oversized',
        ]),
        view: choice(item.view, ['all', 'flow', 'data', 'details']),
        nodeId: nullable(item.nodeId),
        location: nullable(item.location),
        message: text(item.message),
      };
    }),
  };
  validateStructureLinks(model);
  return model;
}

function validateStructureLinks(model: PolicyStructure): void {
  const index = <T extends { id: string }>(items: T[]): Map<string, T> => {
    const result = new Map(items.map((item) => [item.id, item]));
    if (result.size !== items.length)
      throw new Error('Duplicate Policy structure identity');
    return result;
  };
  const steps = index(model.steps),
    scopes = index(model.scopes),
    flow = index(model.flow.nodes),
    data = index(model.data.nodes);
  const ports = new Map(
    model.data.nodes.map((node) => [node.id, index(node.ports)]),
  );
  index(model.flow.edges);
  index(model.data.edges);
  index(model.details);
  index(model.bindings);
  const invalid = (): never => {
    throw new Error('Invalid Policy structure relationship');
  };
  for (const step of steps.values()) {
    if (!scopes.get(step.scopeId)?.stepIds.includes(step.id)) invalid();
    for (const scopeId of step.childScopeIds)
      if (scopes.get(scopeId)?.parentStepId !== step.id) invalid();
    const ancestors = new Set<string>();
    let parent: string | null = scopes.get(step.scopeId)?.parentStepId ?? null;
    while (parent !== null) {
      if (parent === step.id || ancestors.has(parent)) invalid();
      ancestors.add(parent);
      const owner = steps.get(parent);
      if (!owner) throw new Error('Invalid Policy scope owner');
      parent = scopes.get(owner.scopeId)?.parentStepId ?? null;
    }
  }
  for (const scope of scopes.values()) {
    if (
      (scope.parentStepId !== null && !steps.has(scope.parentStepId)) ||
      scope.stepIds.some((id) => steps.get(id)?.scopeId !== scope.id)
    )
      invalid();
  }
  for (const edge of model.flow.edges)
    if (!flow.has(edge.source) || !flow.has(edge.target)) invalid();
  for (const edge of model.data.edges) {
    for (const endpoint of [edge.source, edge.target])
      if (
        !data.has(endpoint.nodeId) ||
        !ports.get(endpoint.nodeId)?.has(endpoint.portId)
      )
        invalid();
  }
}

export function parseUpdates(raw: unknown): ExperimentUpdates {
  const data = record(raw);
  const cursor = (value: unknown): number | null => {
    if (value === null) return null;
    const position = number(value);
    if (!Number.isSafeInteger(position) || position < 0)
      throw new Error('Invalid experiment records cursor');
    return position;
  };
  return {
    ...(data.candidateError === undefined
      ? {}
      : { candidateError: text(data.candidateError) }),
    ...(data.measurementError === undefined
      ? {}
      : { measurementError: text(data.measurementError) }),
    seq: cursor(data.seq),
    nextOffset: cursor(data.nextOffset),
    calls: array(data.calls, parseCall),
    candidates: array(data.candidates, parseCandidate),
    measurements: array(data.measurements, parseMeasurement),
  };
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Invalid Dashboard flag');
  return value;
}
function parseStage(raw: unknown): HarnessStage | null {
  if (raw === null) return null;
  const data = record(raw);
  const variant = text(data.variant);
  if (
    variant !== 'Base' &&
    variant !== 'Invariant' &&
    variant !== 'Domain' &&
    variant !== 'Composed'
  )
    throw new Error('Invalid version');
  return { variant, round: text(data.round) };
}
export function parseView(raw: unknown): ViewPage {
  const data = record(raw);
  const group = data.scoreGroup === null ? null : record(data.scoreGroup);
  const delivery = record(data.delivery);
  return {
    ...parseUpdates(raw),
    delivery: {
      candidates: array(delivery.candidates, text),
      measurementRefs: array(delivery.measurementRefs, text),
      missingMeasurements: array(delivery.missingMeasurements, text),
      conflict:
        delivery.conflict === undefined ? undefined : flag(delivery.conflict),
      noFeasible:
        delivery.noFeasible === undefined
          ? undefined
          : flag(delivery.noFeasible),
      finalFeasible:
        delivery.finalFeasible === undefined
          ? undefined
          : flag(delivery.finalFeasible),
      confirmation:
        delivery.confirmation === undefined
          ? undefined
          : text(delivery.confirmation),
      baselineRef:
        delivery.baselineRef === undefined
          ? undefined
          : text(delivery.baselineRef),
      searchBest:
        delivery.searchBest === undefined
          ? undefined
          : text(delivery.searchBest),
      retestRef:
        delivery.retestRef === undefined ? undefined : text(delivery.retestRef),
    },
    generated: number(data.generated),
    total: number(data.total),
    offset: number(data.offset),
    visible: array(data.visible, text),
    components: array(data.components, text),
    rounds: array(data.rounds, text),
    statuses: array(data.statuses, text),
    stages: array(data.stages, text),
    isHarness: flag(data.isHarness),
    columns: array(data.columns, parseMetric),
    scoreGroup: group && {
      name: text(group.name),
      unit: text(group.unit),
      comparable: flag(group.comparable),
    },
    candidateNames: array(data.candidateNames, (value) => {
      const row = record(value);
      return {
        ref: text(row.ref),
        name: text(row.name),
        score: row.score === null ? null : number(row.score),
        scoreRef: row.scoreRef === undefined ? undefined : text(row.scoreRef),
        harness: parseStage(row.harness),
      };
    }),
    evaluationNames: array(data.evaluationNames, (value) => {
      const row = record(value);
      return {
        ref: text(row.ref),
        name: text(row.name),
        task: nullable(row.task),
        stage: text(row.stage),
        harness: parseStage(row.harness),
      };
    }),
    details:
      data.details === undefined ? undefined : parseDetails(data.details),
    metrics:
      data.metrics === undefined
        ? undefined
        : array(data.metrics, parseMetricRecord),
    warning: data.warning === undefined ? undefined : text(data.warning),
  };
}
