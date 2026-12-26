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

import type { JsonObject } from '../../../contracts/index.js';
import {
  operatorAttemptOutcomes,
  type OperatorAttemptOutcome,
} from '../../../contracts/plugin-types/summarizer-operator.js';
import { recordSchema } from '../../../contracts/models/measurement.js';
import {
  operatorProposerContract,
  type OperatorProposerOutput,
} from '../../../contracts/plugin-types/proposer-operator.js';

export type OperatorAgentStage =
  | 'diagnose'
  | 'diagnose-metrics'
  | 'generate'
  | 'repair'
  | 'summarize';

export const defaultModelRequestTimeoutMs = 120000;

export const staticIssueTypes = [
  'core_partition',
  'pass_merge',
  'loop_invariant_hoisting',
  'masked_accumulator',
  'work_decomposition',
  'dma_batching',
  'ub_staging',
  'pipeline_depth',
] as const;
export type StaticIssueType = (typeof staticIssueTypes)[number];
export type StaticIssue = {
  issue_type: StaticIssueType;
  issue_summary: string;
  problematic_code: string[];
  evidence: string[];
};

export type OperatorAnalysisIdentity = {
  entryCandidateRef: string;
  baselineMeasurementRef: string;
  sourceDigest: string;
  sourceBundleDigest: string;
  comparisonKey: string;
  taskDigest: string;
  contractDigest: string;
  environmentDigest: string;
  protocolDigest: string;
  resourcesDigest: string;
  embeddingDigest: string;
  retrievalDigest: string;
};
export type StaticKnowledgeMatch = {
  techniqueId: StaticIssueType;
  score: number;
  issueIndexes: number[];
  sourceReference: string;
  documentDigest: string;
  exampleDigest: string;
};
export type OperatorAnalysis = {
  previousAnalysisRef?: string;
  nonPromptResourcesDigest?: string;
  schemaVersion: 'rsi.operator-analysis/v1';
  diagnosisComplete: boolean;
  experimentId: string;
  identity: OperatorAnalysisIdentity;
  baselineMs: number;
  issues: StaticIssue[];
  matches: StaticKnowledgeMatch[];
  knowledgeContext: string;
};
type AttemptFacts = {
  outcome: OperatorAttemptOutcome;
  wasTransformCorrect: boolean | null;
  baselineMs: number;
  candidateMs: number | null;
  accepted: boolean;
};
type SummaryContent = {
  experimentId: string;
  analysisRef: string;
  candidateRefs: string[];
  measurementRefs: string[];
  decisionRef: string | null;
  actionSummary: string;
  explanation: string;
  lessons: OperatorInsight[];
  avoidPatterns: OperatorInsight[];
  tryPatterns: OperatorInsight[];
};
/** Only evaluation-backed observations may constrain later attempts as measured results. */
export type OperatorInsight = {
  text: string;
  basis: 'evaluation' | 'agent-report' | 'hypothesis';
};
export type OperatorSummary = SummaryContent & {
  schemaVersion: 'rsi.operator-summary/v1';
  summaryStatus: 'available' | 'unavailable';
  attempt: number;
  techniqueIds: StaticIssueType[];
  facts: AttemptFacts;
};
export type OperatorHistoryArtifact = {
  schemaVersion: 'rsi.operator-history/v1';
  experimentId: string;
  analysisRef: string;
  summaryRefs: string[];
};
/** Resolved summaries are derived by the reader; only summaryRefs are persisted. */
export type OperatorHistory = OperatorHistoryArtifact & {
  summaries: OperatorSummary[];
};
const ref: JsonObject = { type: 'string', minLength: 1 };
const hash: JsonObject = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const text: JsonObject = { type: 'string', minLength: 1 };
const submittedText: JsonObject = { ...text, pattern: '\\S' };
const positive: JsonObject = { type: 'number', exclusiveMinimum: 0 };
const strings = (): JsonObject => ({
  type: 'array',
  items: text,
});
const refs = (minimum: number): JsonObject => ({
  type: 'array',
  minItems: minimum,
  uniqueItems: true,
  items: ref,
});

export const staticDiagnosisSchema: JsonObject = {
  type: 'array',
  uniqueItems: true,
  items: recordSchema({
    issue_type: { enum: [...staticIssueTypes] },
    issue_summary: text,
    problematic_code: {
      type: 'array',
      minItems: 1,
      uniqueItems: true,
      items: { type: 'string', minLength: 1 },
    },
    evidence: { ...strings(), minItems: 1 },
  }),
};
export const diagnosisResponseSchema = recordSchema({
  issues: staticDiagnosisSchema,
});

/** Wire schema shared by every native Agent backend; Runtime validates diagnosisResponseSchema. */
export const diagnosisToolSchema: JsonObject = recordSchema({
  issues: {
    type: 'array',
    items: recordSchema({
      issue_type: { type: 'string', enum: [...staticIssueTypes] },
      issue_summary: text,
      problematic_code: {
        type: 'array',
        minItems: 1,
        items: { type: 'string', minLength: 1 },
      },
      evidence: { type: 'array', minItems: 1, items: text },
    }),
  },
});

export const analysisIdentitySchema = recordSchema({
  entryCandidateRef: ref,
  baselineMeasurementRef: ref,
  sourceDigest: hash,
  sourceBundleDigest: hash,
  comparisonKey: hash,
  taskDigest: hash,
  contractDigest: hash,
  environmentDigest: hash,
  protocolDigest: hash,
  resourcesDigest: hash,
  embeddingDigest: hash,
  retrievalDigest: hash,
});
const requiredAnalysis = {
  schemaVersion: { const: 'rsi.operator-analysis/v1' },
  diagnosisComplete: { type: 'boolean' },
  experimentId: ref,
  identity: analysisIdentitySchema,
  baselineMs: positive,
  issues: staticDiagnosisSchema,
  matches: {
    type: 'array',
    items: recordSchema({
      techniqueId: { enum: [...staticIssueTypes] },
      score: { type: 'number', minimum: -1, maximum: 1 },
      issueIndexes: {
        type: 'array',
        minItems: 1,
        uniqueItems: true,
        items: { type: 'integer', minimum: 0 },
      },
      sourceReference: text,
      documentDigest: hash,
      exampleDigest: hash,
    }),
  },
  knowledgeContext: { type: 'string' },
};
export const analysisSchema = recordSchema(
  {
    ...requiredAnalysis,
    previousAnalysisRef: ref,
    nonPromptResourcesDigest: hash,
  },
  Object.keys(requiredAnalysis),
);
const assessmentFactProperties = {
  outcome: { enum: [...operatorAttemptOutcomes] },
  wasTransformCorrect: { type: ['boolean', 'null'] },
  baselineMs: positive,
  candidateMs: { anyOf: [positive, { type: 'null' }] },
};
const summaryReferenceProperties = {
  measurementRefs: refs(0),
  decisionRef: { anyOf: [ref, { type: 'null' }] },
};
const insightProperties = {
  text,
  basis: { enum: ['evaluation', 'agent-report', 'hypothesis'] },
};
const insights = {
  type: 'array',
  items: recordSchema(insightProperties),
};
export const registerInsightSchema = recordSchema({
  category: { enum: ['lesson', 'avoid', 'try'] },
  ...insightProperties,
  text: submittedText,
});
const summaryResponseProperties: JsonObject = {
  explanation: { type: 'string' },
  lessons: insights,
  avoidPatterns: insights,
  tryPatterns: insights,
};
export const summarySchema = recordSchema({
  schemaVersion: { const: 'rsi.operator-summary/v1' },
  summaryStatus: { enum: ['available', 'unavailable'] },
  experimentId: ref,
  analysisRef: ref,
  attempt: { type: 'integer', minimum: 1 },
  candidateRefs: refs(1),
  ...summaryReferenceProperties,
  techniqueIds: {
    type: 'array',
    uniqueItems: true,
    items: { enum: [...staticIssueTypes] },
  },
  actionSummary: { type: 'string' },
  facts: recordSchema({
    ...assessmentFactProperties,
    accepted: { type: 'boolean' },
  }),
  ...summaryResponseProperties,
});
export const historySchema = recordSchema({
  schemaVersion: { const: 'rsi.operator-history/v1' },
  experimentId: ref,
  analysisRef: ref,
  summaryRefs: refs(0),
});

export type MetricsDiagnosis =
  | {
      status: 'hypothesis';
      category:
        | 'scalar'
        | 'vector'
        | 'mte2'
        | 'mte3'
        | 'underutilized'
        | 'tiling';
      summary: string;
      reasoning: string;
      rootCause: string;
      recommendedFix: string;
      evidence: { path: string; value: number }[];
    }
  | { status: 'no-new-hypothesis'; reason: string };
export type MetricsAnalysis = {
  schemaVersion: 'rsi.operator-metrics-analysis/v1';
  experimentId: string;
  round: number;
  parentCandidateRef: string;
  incumbentMeasurementRef: string;
  diagnosticMeasurementRef: string;
  sourceDigest: string;
  sourceBundleDigest: string;
  resourcesDigest: string;
  embeddingDigest: string;
  hardwareDigest: string | null;
  diagnosis: MetricsDiagnosis | null;
  knowledgeContext: string;
  retrievalRef: string | null;
  retrievalStatus: 'skipped' | 'available' | 'unavailable';
};
type MetricsAttemptFacts = AttemptFacts & {
  improvement: number | null;
  selectedCandidateRef: string;
};
export type OperatorActionReport = { actions: OperatorProposerOutput[] };
export const operatorActionReportSchema = recordSchema({
  actions: {
    type: 'array',
    minItems: 1,
    items: operatorProposerContract.output_schema,
  },
});
export type CaseGroup = {
  group: string | null;
  cases: {
    id: string;
    validationOnly: boolean;
    incumbentMs: number;
    candidateMs: number | null;
    passed: boolean;
  }[];
};
export type MetricsExperience = {
  condition: {
    comparisonKey: string;
    parentCandidateRef: string;
    incumbentMeasurementRef: string;
    diagnosticMeasurementRef: string;
  };
  action: {
    basis: 'agent-report';
    description: string;
    candidateRefs: string[];
  };
  result: MetricsAttemptFacts;
  evidence: Pick<SummaryContent, 'measurementRefs' | 'decisionRef'> & {
    caseGroups?: CaseGroup[];
  };
};
export type MetricsSummary = SummaryContent & {
  schemaVersion: 'rsi.operator-metrics-summary/v1';
  round: number;
  parentCandidateRef: string;
  incumbentMeasurementRef: string;
  candidateDiagnosticMeasurementRef: string | null;
  candidateProfileFeedback?: JsonObject;
  actionReportRef?: string;
  experience?: MetricsExperience;
  facts: MetricsAttemptFacts;
  summaryStatus: 'available' | 'unavailable';
};
export type MetricsHistory = {
  schemaVersion: 'rsi.operator-metrics-history/v1';
  experimentId: string;
  summaryRefs: string[];
};
export const metricsDiagnosisSchema: JsonObject = {
  type: 'object',
  oneOf: [
    recordSchema({
      status: { const: 'hypothesis' },
      category: {
        enum: ['scalar', 'vector', 'mte2', 'mte3', 'underutilized', 'tiling'],
      },
      summary: submittedText,
      reasoning: submittedText,
      rootCause: submittedText,
      recommendedFix: submittedText,
      evidence: {
        type: 'array',
        minItems: 1,
        items: recordSchema({ path: ref, value: { type: 'number' } }),
      },
    }),
    recordSchema({
      status: { const: 'no-new-hypothesis' },
      reason: submittedText,
    }),
  ],
};
/** Wire schema shared by every native Agent backend; Runtime validates metricsDiagnosisSchema. */
export const metricsDiagnosisToolSchema: JsonObject = recordSchema(
  {
    status: {
      type: 'string',
      enum: ['hypothesis', 'no-new-hypothesis'],
      description:
        'hypothesis with a measured bottleneck, or no-new-hypothesis with a reason.',
    },
    category: {
      type: 'string',
      enum: ['scalar', 'vector', 'mte2', 'mte3', 'underutilized', 'tiling'],
      description: 'Bottleneck category for a hypothesis.',
    },
    summary: submittedText,
    reasoning: submittedText,
    rootCause: submittedText,
    recommendedFix: submittedText,
    reason: {
      ...submittedText,
      description: 'Required only for no-new-hypothesis.',
    },
    evidence: {
      type: 'array',
      minItems: 1,
      description: 'Observed kernel metric paths and values.',
      items: recordSchema({ path: ref, value: { type: 'number' } }),
    },
  },
  ['status'],
);
export const metricsAnalysisSchema = recordSchema({
  schemaVersion: { const: 'rsi.operator-metrics-analysis/v1' },
  experimentId: ref,
  round: { type: 'integer', minimum: 1 },
  parentCandidateRef: ref,
  incumbentMeasurementRef: ref,
  diagnosticMeasurementRef: ref,
  sourceDigest: hash,
  sourceBundleDigest: hash,
  resourcesDigest: hash,
  embeddingDigest: hash,
  hardwareDigest: { anyOf: [hash, { type: 'null' }] },
  diagnosis: { anyOf: [metricsDiagnosisSchema, { type: 'null' }] },
  knowledgeContext: { type: 'string' },
  retrievalRef: { anyOf: [ref, { type: 'null' }] },
  retrievalStatus: { enum: ['skipped', 'available', 'unavailable'] },
});
const metricsFactsSchema = recordSchema({
  ...assessmentFactProperties,
  improvement: { type: ['number', 'null'] },
  accepted: { type: 'boolean' },
  selectedCandidateRef: ref,
});
const metricsSummaryProperties: JsonObject = {
  schemaVersion: { const: 'rsi.operator-metrics-summary/v1' },
  actionSummary: { type: 'string' },
  experimentId: ref,
  round: { type: 'integer', minimum: 1 },
  analysisRef: ref,
  parentCandidateRef: ref,
  incumbentMeasurementRef: ref,
  candidateRefs: refs(0),
  ...summaryReferenceProperties,
  candidateDiagnosticMeasurementRef: { anyOf: [ref, { type: 'null' }] },
  candidateProfileFeedback: { type: 'object' },
  actionReportRef: ref,
  experience: recordSchema({
    condition: recordSchema({
      comparisonKey: hash,
      parentCandidateRef: ref,
      incumbentMeasurementRef: ref,
      diagnosticMeasurementRef: ref,
    }),
    action: recordSchema({
      basis: { const: 'agent-report' },
      description: { type: 'string' },
      candidateRefs: refs(0),
    }),
    result: metricsFactsSchema,
    evidence: recordSchema(
      {
        ...summaryReferenceProperties,
        caseGroups: {
          type: 'array',
          minItems: 1,
          items: recordSchema({
            group: { anyOf: [text, { type: 'null' }] },
            cases: {
              type: 'array',
              minItems: 1,
              items: recordSchema({
                id: text,
                validationOnly: { type: 'boolean' },
                incumbentMs: positive,
                candidateMs: { anyOf: [positive, { type: 'null' }] },
                passed: { type: 'boolean' },
              }),
            },
          }),
        },
      },
      Object.keys(summaryReferenceProperties),
    ),
  }),
  facts: metricsFactsSchema,
  summaryStatus: { enum: ['available', 'unavailable'] },
  ...summaryResponseProperties,
};
export const metricsSummarySchema = recordSchema(
  metricsSummaryProperties,
  Object.keys(metricsSummaryProperties).filter(
    (key) =>
      !['candidateProfileFeedback', 'actionReportRef', 'experience'].includes(
        key,
      ),
  ),
);
export const metricsHistorySchema = recordSchema({
  schemaVersion: { const: 'rsi.operator-metrics-history/v1' },
  experimentId: ref,
  summaryRefs: refs(0),
});

export type OperatorAttempt = {
  phase: 'static' | 'metrics';
  rootCandidateRef: string;
  baselineMeasurementRef: string;
  candidateRefs: string[];
  measurementRefs: string[];
  decisionRef: string | null;
  outcome: OperatorAttemptOutcome;
};
