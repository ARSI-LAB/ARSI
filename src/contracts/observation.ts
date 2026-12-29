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

/** Read-only Web projections of recorded facts and current execution ownership. */
export interface Page<T> {
  items: T[];
  total: number;
  nextOffset: number | null;
}
export interface ExperimentSummary {
  id: string;
  recipeId: string | null;
  policyRef: string | null;
  /** Recorded status, with running projected as unconfirmed without a fresh execution lock. */
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}
export interface ExperimentPage extends Page<ExperimentSummary> {
  policies: string[];
}
export interface JsonPreview {
  text: string;
  truncated: boolean;
}
export interface WatchdogIncident {
  id: string;
  at: string;
  mode: string;
  trigger: string;
  detail: string;
  decision: string | null;
  reason: string | null;
  actions: string[];
  changedFields: string[];
  replayProgress: string | null;
  evidence: string[];
  outcome: string;
  error: string | null;
}
export interface ExperimentOverview extends ExperimentSummary {
  /** Only requested by explicit summaries. Count each recorded measurement once, including retries. */
  measurementCounts?: {
    total: number;
    complete: number;
    incomplete: number;
    failed: number;
    cancelled: number;
    unknown: number;
  };
  outputPreview?: JsonPreview | null;
  partialOutputPreview?: JsonPreview;
  finalMeasurement?: 'verified' | 'unmet';
  failedCall?: { callId: string; attemptId: string };
  official?: {
    score: number;
    testScore: number | null;
    adoptionCount: number;
    pendingValidations: number;
  };
  /** Absent when the experiment predates explicit Reflection switch recording. */
  reflectionEnabled?: boolean;
  memoryLibrary?: string | null;
  watchdog?: WatchdogIncident[];
  /** Experiment-local mode and optional overrides recorded at run time. Older runs can omit this. */
  watchdogConfig?:
    | false
    | { mode: string; agentRef: string | null; promptFile: string | null };
  observedAt: string;
  usage: Record<string, number> | null;
  limits: Record<string, number>;
}
export interface CallSummary {
  /** Full history key for the attempt currently represented by this row. */
  attemptId?: string;
  revisionRef?: string | null;
  policyRevisionRef?: string;
  memoryRef?: string | null;
  memory?: { library: string; version: string | null; sessionId: string };
  /** Persisted runtime evolution trigger location, separate from the call execution path. */
  triggerPath?: string | null;
  callId: string;
  parentCallId: string | null;
  bindingId: string;
  pluginId: string;
  contractId?: string | null;
  path: string | null;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}
export interface AttemptSummary extends CallSummary {
  attemptId: string;
  retryOf: string | null;
  parentAttemptId: string | null;
  ownerAttemptId: string;
  reusedByAttemptIds?: string[];
}
export interface CallDetail extends CallSummary {
  memoryQueries?: {
    name: string;
    bytes: number;
    status: string;
    input: string;
  }[];
  input: JsonPreview | null;
  output: JsonPreview | null;
}
export interface CandidateSummary {
  createdByAttemptId?: string | null;
  /** One-based position in a recorded multi-candidate proposal. */
  batchPosition?: number;
  originPath?: string | null;
  ref: string;
  parentRef: string | null;
  artifactRef: string;
}
export interface MetricObservation {
  name: string;
  definitionRef: string;
  unit: string;
  description: string;
  status: string;
  reason: string | null;
  values: Record<string, number | null>;
}
export interface MeasurementSummary {
  /** Full ID of the publishing attempt when the store records this relationship. */
  attemptId?: string;
  profileSchemaId?: string | null;
  /** Immutable diagnostics for this evaluation, even if its call later resumes. */
  diagnosticsRef?: string | null;
  ref: string;
  candidateRef: string;
  callId: string;
  status: string;
  coverage: string;
  comparisonKey: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  metrics: MetricObservation[];
}

/** A recorded aggregate or item observation; item conditions never inherit aggregate comparability. */
export interface MetricRecord extends MeasurementSummary {
  item: {
    id: string;
    subjectKind: string;
    subjectId: string;
    metricsPromoted?: boolean;
    parametersRef: string | null;
  } | null;
}

/** Saved experiment content only; no live configuration or host filesystem reads. */
export interface ExperimentDetails {
  configuration: JsonPreview | null;
  result: JsonPreview | null;
  outputUnavailableReason: string | null;
  partialOutput: JsonPreview | null;
  resultReferences: ResultReference[];
}
export interface ResultReference {
  kind: 'candidate' | 'measurement';
  ref: string;
  path: string;
}
export interface ArtifactPreview {
  ref: string;
  kind: 'json' | 'file-tree';
  files: Page<{ path: string; bytes: number; digest?: string }> | null;
  content: JsonPreview | null;
  unavailable: string | null;
}

/** Ordered structured Agent events; large content is referenced separately. */
export interface CallTrace
  extends Page<{
    sequence: number;
    round: number;
    at: string | null;
    type: string;
    runId: string;
    native: import('./json.js').JsonValue | null;
    event: import('./json.js').JsonValue | null;
    payloadRef: string | null;
  }> {
  unavailable: string | null;
  recording: 'open' | 'closed' | 'interrupted' | 'unavailable';
  incomplete: boolean;
  finalResponses: { runId: string; sequence: number }[];
}

export interface ObservationSource {
  directory: string | null;
  tracerUrl?: string;
}

export interface CallInstructions {
  submittedTask: JsonPreview | null;
  delegation: {
    parentRunId: string;
    sequence: number;
    message: JsonPreview | null;
  } | null;
  workspaceInstructions: { path: string; content: JsonPreview }[];
}

/** Ordered changes only. Payloads and private recovery state never cross this boundary. */
export interface HistoryChange {
  seq: number;
  at: string;
  type: string;
  callId?: string;
  attemptId?: string;
  parentAttemptId?: string;
  retryOf?: string;
  parentRef?: string;
  candidateRef?: string;
  ref?: string;
  status?: string;
  metric?: string;
  amount?: number;
}
export interface HistoryPage {
  after: number;
  through: number;
  committedSeq: number;
  changes: HistoryChange[];
}
/** Current rows in stable first-publication order. A null cursor requires full refreshes. */
export interface ExperimentUpdates {
  candidateError?: string;
  measurementError?: string;
  seq: number | null;
  nextOffset: number | null;
  calls: CallSummary[];
  candidates: CandidateSummary[];
  measurements: MeasurementSummary[];
}
