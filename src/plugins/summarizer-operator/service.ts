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

import { readFile } from 'node:fs/promises';
import {
  AgentDeliveryIncompleteError,
  OperationRejectedError,
  type JsonObject,
  type OperationDefinition,
  type OperatorSummarizerInput,
  type OperatorSummarizerOutput,
  type RuntimeContext,
} from '../../contracts/index.js';
import { strings } from '../../shared/json.js';
import { parseConfig, validate } from '../../shared/schema.js';
import {
  requestOperatorAgent,
  sourceSnapshot,
  type OperatorStageInput,
} from '../shared/operator-attempt/agent.js';
import {
  describeAttemptActions,
  operatorExperience,
  readMetricsAnalysis,
  priorHistory,
  profile,
  readAnalysis,
  readAssessment,
  readAttemptFacts,
  readCaseMetrics,
  readOperatorMeasurement,
  readStaticHistory,
  readOperatorCandidate,
  readOperatorSource,
  staticFacts,
  assertInsightEvidence,
} from '../shared/operator-attempt/service.js';
import {
  metricsSummarySchema,
  registerInsightSchema,
  type OperatorInsight,
  summarySchema,
  type MetricsHistory,
  type MetricsSummary,
  type OperatorHistoryArtifact,
  type OperatorSummary,
} from '../shared/operator-attempt/schema.js';
import type { OperatorSummarizerConfig } from './schema.js';
import { operatorSummarizerDoctorRules } from './doctor.js';
import {
  candidateMetricFeedback,
  projectMetricProfile,
} from '../shared/operator-attempt/metric-evidence.js';

async function summaryExplanation(
  agentRef: string,
  request: OperatorStageInput,
  context: RuntimeContext,
  timeoutMs: number | undefined,
): Promise<
  Pick<
    MetricsSummary,
    | 'summaryStatus'
    | 'explanation'
    | 'lessons'
    | 'avoidPatterns'
    | 'tryPatterns'
  >
> {
  const refs = strings(request.input.measurementRefs);
  const response = await requestOperatorAgent(
    'summarize',
    agentRef,
    request,
    context,
    timeoutMs,
    [
      {
        name: 'register_insight',
        description:
          'Record one lesson, specific change to avoid, or next experiment, with its evidence basis.',
        inputSchema: registerInsightSchema,
      },
    ],
    {
      validateTool(name, input, accepted) {
        assertInsightEvidence(input.basis, refs);
        if (
          accepted.some(
            (call) =>
              call.name === name &&
              call.input.category === input.category &&
              call.input.text === input.text &&
              call.input.basis === input.basis,
          )
        )
          return 'already-accepted';
      },
      missingDelivery: (_accepted, text) =>
        text.trim()
          ? undefined
          : 'Write the attempt summary in your final reply.',
    },
  ).catch((error: unknown) => {
    if (!(error instanceof AgentDeliveryIncompleteError)) throw error;
    throw new OperationRejectedError(
      `Operator summary unavailable. ${error.message}`,
      {
        cause: error,
      },
    );
  });
  const insights: Record<'lesson' | 'avoid' | 'try', OperatorInsight[]> = {
    lesson: [],
    avoid: [],
    try: [],
  };
  for (const call of response.toolCalls ?? []) {
    if (call.name !== 'register_insight') continue;
    const { category, text, basis } = parseConfig<
      OperatorInsight & { category: keyof typeof insights }
    >(registerInsightSchema, call.input, 'Registered operator insight');
    insights[category].push({ text, basis });
  }
  return {
    summaryStatus: 'available',
    explanation: response.text,
    lessons: insights.lesson,
    avoidPatterns: insights.avoid,
    tryPatterns: insights.try,
  };
}

async function storeSummary(
  summary: OperatorSummary | MetricsSummary,
  history: OperatorHistoryArtifact | MetricsHistory,
  context: RuntimeContext,
): Promise<OperatorSummarizerOutput> {
  context.signal.throwIfAborted();
  validate(
    summary.schemaVersion === 'rsi.operator-summary/v1'
      ? summarySchema
      : metricsSummarySchema,
    summary,
    'Operator summary',
  );
  const summaryRef = await context.artifacts.putJson(summary);
  context.signal.throwIfAborted();
  const historyRef = await context.artifacts.putJson({
    ...history,
    summaryRefs: [...history.summaryRefs, summaryRef],
  });
  context.signal.throwIfAborted();
  return { action: 'summarize', summaryRef, historyRef };
}

export async function readSummaryPrompt(
  path: string,
  signal: AbortSignal,
): Promise<string> {
  const prompt = await readFile(path, { encoding: 'utf8', signal });
  if (!prompt.trim())
    throw new Error('Operator summary promptFile must not be empty');
  return prompt;
}

export const createOperatorSummarizer: OperationDefinition<
  OperatorSummarizerInput,
  OperatorSummarizerOutput,
  OperatorSummarizerConfig
>['create'] = async (config, services) => {
  services.event?.on('rsi/doctor', operatorSummarizerDoctorRules);

  async function explain(
    prompt: string,
    input: OperatorSummarizerInput,
    parentRef: string,
    baselineMeasurementRef: string,
    actionSummary: string,
    details: JsonObject & { facts: { baselineMs: number } },
    context: RuntimeContext,
  ) {
    const candidate = await readOperatorCandidate(
      input.candidateRefs.at(-1) ?? parentRef,
      context,
    );
    const measurement = await readAssessment(
      input.measurementRefs.at(-1) ?? baselineMeasurementRef,
      candidate.ref,
      context,
    );
    const source = await readOperatorSource(candidate, measurement, context);
    const evidence = input.measurementRefs.length
      ? await context.readEvidence(input.measurementRefs, {
          view: 'training-summary',
        })
      : null;
    const cases = await readCaseMetrics(measurement, context);
    const caseMetrics = cases
      ? {
          incumbent: await readCaseMetrics(
            await readOperatorMeasurement(baselineMeasurementRef, context),
            context,
          ),
          candidate: cases,
        }
      : null;
    const goal =
      'Summarize the completed operator optimization attempt using confirmed facts. Treat proposed causes as hypotheses.' +
      (caseMetrics
        ? ' Compare caseMetrics by case ID. Name the affected groups in each insight and flag measured regressions separately.'
        : '');
    const explanation = await summaryExplanation(
      config.agentRef,
      {
        goal,
        taskMessage: {
          templates: config.messageTemplates,
          fallback: goal,
          variables: {
            outcome: input.outcome,
            actionSummary,
            baselineMs: details.facts.baselineMs,
          },
          stage:
            input.phase === 'static'
              ? { name: 'summarize', variables: { attempt: input.attempt } }
              : {
                  name: 'summarize-metrics',
                  variables: { round: input.round },
                },
        },
        prompt,
        sourcePath: source.sourcePath,
        sourceFiles: Object.keys(source.files),
        editablePaths: [],
        files: Object.fromEntries(
          Object.entries(source.files).map(([path, content]) => [
            sourceSnapshot + path,
            content,
          ]),
        ),
        input: {
          stage: 'summarize',
          phase: input.phase,
          actions: input.actions,
          actionSummary,
          ...(caseMetrics && { caseMetrics }),
          evidence,
          candidateRefs: input.candidateRefs,
          measurementRefs: input.measurementRefs,
          decisionRef: input.decisionRef,
          ...details,
        },
      },
      context,
      config.modelRequestTimeoutMs,
    );
    return {
      experimentId: context.experimentId,
      analysisRef: input.analysisRef,
      candidateRefs: input.candidateRefs,
      measurementRefs: input.measurementRefs,
      decisionRef: input.decisionRef,
      actionSummary,
      ...explanation,
    };
  }

  return {
    async execute(input, context) {
      context.signal.throwIfAborted();
      const prompt = await readSummaryPrompt(config.promptFile, context.signal);
      const actionSummary = describeAttemptActions(
        input,
        input.phase === 'static'
          ? input.entryCandidateRef
          : input.parentCandidateRef,
      );
      if (input.phase === 'static') {
        const analysis = await readAnalysis(input.analysisRef, null, context);
        if (input.entryCandidateRef !== analysis.identity.entryCandidateRef)
          throw new Error('Operator summary entry mismatch');
        const prior = await readStaticHistory(
          input.historyRef,
          input.analysisRef,
          input.attempt,
          context,
        );
        const baselineMeasurementRef = analysis.identity.baselineMeasurementRef;
        const facts = staticFacts(
          await readAttemptFacts(
            {
              ...input,
              rootCandidateRef: input.entryCandidateRef,
              baselineMeasurementRef,
            },
            context,
          ),
        );
        const content = await explain(
          prompt,
          input,
          input.entryCandidateRef,
          baselineMeasurementRef,
          actionSummary,
          {
            analysis,
            facts,
          },
          context,
        );
        return storeSummary(
          {
            schemaVersion: 'rsi.operator-summary/v1',
            ...content,
            facts,
            attempt: input.attempt,
            techniqueIds: [
              ...new Set(analysis.issues.map((issue) => issue.issue_type)),
            ],
          },
          {
            schemaVersion: 'rsi.operator-history/v1',
            experimentId: context.experimentId,
            analysisRef: input.analysisRef,
            summaryRefs: prior?.summaryRefs ?? [],
          },
          context,
        );
      }
      const { analysis, parent, baseline, diagnostic } =
        await readMetricsAnalysis(input.analysisRef, input.round, context);
      if (
        analysis.parentCandidateRef !== input.parentCandidateRef ||
        analysis.incumbentMeasurementRef !== input.incumbentMeasurementRef
      )
        throw new Error('Metric summary analysis identity mismatch');
      const prior = await priorHistory(
        input.historyRef,
        input.round,
        parent.ref,
        context,
      );
      const facts = await readAttemptFacts(
        {
          ...input,
          rootCandidateRef: parent.ref,
          baselineMeasurementRef: input.incumbentMeasurementRef,
        },
        context,
      );
      let candidateProfile: JsonObject | null = null;
      if (input.candidateDiagnosticMeasurementRef !== null) {
        if (facts.wasTransformCorrect !== true)
          throw new Error(
            'Metric candidate diagnostics require a verified correct attempt',
          );
        const measured = await readOperatorCandidate(
          input.candidateRefs.at(-1)!,
          context,
        );
        candidateProfile = await profile(
          input.candidateDiagnosticMeasurementRef,
          measured,
          await readAssessment(
            input.measurementRefs.at(-1)!,
            measured.ref,
            context,
          ),
          context,
          false,
        );
      }
      const feedback =
        candidateProfile === null
          ? null
          : candidateMetricFeedback(diagnostic, candidateProfile);
      const content = await explain(
        prompt,
        input,
        parent.ref,
        input.incumbentMeasurementRef,
        actionSummary,
        {
          analysis,
          facts,
          profile: projectMetricProfile(diagnostic),
          candidateProfile: feedback,
        },
        context,
      );
      const summary: MetricsSummary = {
        schemaVersion: 'rsi.operator-metrics-summary/v1',
        ...content,
        facts,
        round: input.round,
        actionReportRef: await context.artifacts.putJson({
          actions: input.actions,
        }),
        parentCandidateRef: parent.ref,
        incumbentMeasurementRef: input.incumbentMeasurementRef,
        candidateDiagnosticMeasurementRef:
          input.candidateDiagnosticMeasurementRef,
        ...(feedback === null ? {} : { candidateProfileFeedback: feedback }),
      };
      summary.experience = await operatorExperience(
        summary,
        baseline,
        analysis.diagnosticMeasurementRef,
        context,
      );
      return storeSummary(summary, prior.history, context);
    },
    async dispose() {},
  };
};
