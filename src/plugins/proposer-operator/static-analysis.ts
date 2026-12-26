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

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type OperatorProposerInput,
  type RuntimeContext,
} from '../../contracts/index.js';
import { canonical, digest, object, string } from '../../shared/json.js';
import { loadOperatorTask } from '../shared/operator-task.js';
import {
  type OperatorProposerConfig,
  type HardwareContext,
  type OperatorResources,
  type PreparedAttempt,
  type AnalysisReceipt,
} from './schema.js';
import {
  type OperatorAnalysis,
  diagnosisToolSchema,
} from '../shared/operator-attempt/schema.js';
import {
  readOperatorCandidate,
  readOperatorSource,
  readOperatorMeasurement,
  readAssessment,
  operatorScalar,
  parseStaticDiagnosis,
  canRefreshAnalysis,
  readAnalysis,
  readStaticHistory,
} from '../shared/operator-attempt/service.js';
import {
  OperatorModelOutputError,
  requestOperatorDiagnosis,
  sourceSnapshot,
} from '../shared/operator-attempt/agent.js';
import { sha, retrieveStaticKnowledge } from './resources.js';
import { operatorSnapshot } from './source-snapshot.js';

async function saveDiagnostic(
  context: RuntimeContext,
  name: string,
  value: unknown,
): Promise<void> {
  await mkdir(context.directory, { recursive: true });
  await writeFile(
    join(context.directory, name),
    JSON.stringify(value, null, 2) + '\n',
    { flag: 'wx' },
  );
}

async function baseAnalysis(
  config: OperatorProposerConfig,
  entryRef: string,
  baselineRef: string,
  context: RuntimeContext,
  loaded: OperatorResources,
): Promise<OperatorAnalysis> {
  const entry = await readOperatorCandidate(entryRef, context),
    baseline = await readAssessment(baselineRef, entryRef, context);
  const source = await readOperatorSource(entry, baseline, context);
  const conditions = object(
    await context.artifacts.readJson(
      string(object(baseline.conditions).artifactRef),
    ),
  );
  const evaluation = object(conditions.evaluation);
  const task = await loadOperatorTask(config.task.directory);
  if (conditions.taskDigest !== task.taskDigest)
    throw new Error('Operator task differs from baseline measurement');
  const mean = operatorScalar(baseline, 'latencyMeanMs');
  if (mean === null || mean <= 0)
    throw new Error('Operator baseline latency unavailable');
  return {
    schemaVersion: 'rsi.operator-analysis/v1',
    diagnosisComplete: false,
    nonPromptResourcesDigest: loaded.nonPromptDigest,
    experimentId: context.experimentId,
    identity: {
      entryCandidateRef: entryRef,
      baselineMeasurementRef: baselineRef,
      ...source.identity,
      comparisonKey: string(baseline.comparisonKey),
      taskDigest: task.taskDigest,
      contractDigest: digest(object(evaluation.contract)),
      environmentDigest: digest(object(evaluation.environment)),
      protocolDigest: digest(object(evaluation.protocol)),
      resourcesDigest: loaded.digest,
      embeddingDigest: sha(await readFile(config.embedding.identityFile)),
      retrievalDigest: digest({
        device: config.embedding.device,
        similarityThreshold: config.embedding.similarityThreshold,
      }),
    },
    baselineMs: mean,
    issues: [],
    matches: [],
    knowledgeContext: '',
  };
}
export async function prepareStatic(
  config: OperatorProposerConfig,
  hardware: HardwareContext | null,
  input: Extract<OperatorProposerInput, { phase: 'static' }>,
  context: RuntimeContext,
  loaded: OperatorResources,
  receipt: AnalysisReceipt,
): Promise<PreparedAttempt> {
  let analysis: OperatorAnalysis;
  let analysisRef: string;
  const stored =
    input.analysisRef === null
      ? null
      : await readAnalysis(input.analysisRef, null, context);
  if (
    !stored &&
    (input.action !== 'propose' ||
      input.attempt !== 1 ||
      input.historyRef !== null)
  )
    throw new Error('Initial operator analysis requires the first attempt');
  const entryRef =
    input.action === 'propose'
      ? input.entryCandidateRef
      : stored!.identity.entryCandidateRef;
  const baselineRef =
    input.action === 'propose'
      ? input.baselineMeasurementRef
      : stored!.identity.baselineMeasurementRef;
  const base = await baseAnalysis(
    config,
    entryRef,
    baselineRef,
    context,
    loaded,
  );
  const sameIdentity =
    stored !== null && canonical(stored.identity) === canonical(base.identity);
  const refresh =
    stored !== null &&
    input.action === 'propose' &&
    input.attempt > 1 &&
    (!sameIdentity || !stored.diagnosisComplete) &&
    canRefreshAnalysis(stored, base);
  if (stored && !sameIdentity && !refresh)
    throw new Error('Operator analysis identity mismatch');
  const prior =
    input.analysisRef === null
      ? null
      : await readStaticHistory(
          input.historyRef,
          input.analysisRef,
          input.attempt,
          context,
        );
  if (input.action === 'propose' && (!stored || refresh)) {
    if (refresh) base.previousAnalysisRef = input.analysisRef!;
    analysisRef = await context.artifacts.putJson(base);
    receipt.analysisRef = analysisRef;
    await readAnalysis(analysisRef, base.identity, context);
    await saveDiagnostic(context, 'analysis-draft.json', {
      analysisRef,
    });
    const entry = await readOperatorCandidate(input.entryCandidateRef, context);
    const baseline = await readOperatorMeasurement(
      input.baselineMeasurementRef,
      context,
    );
    const snapshot = await operatorSnapshot(entry, config, baseline, context);
    receipt.diagnosisIncomplete = true;
    const issues = await requestOperatorDiagnosis(
      'diagnose',
      config.agentRef,
      {
        goal: input.goal,
        skills: config.skills,
        taskMessage: {
          templates: config.messageTemplates,
          fallback: `Diagnose the operator source for this objective:\n\n${input.goal}`,
          stage: {
            name: 'diagnose',
            variables: { attempt: input.attempt, baselineMs: base.baselineMs },
          },
        },
        prompt: loaded.prompts.diagnose,
        ...snapshot,
        input: {
          stage: 'diagnose',
          baseline: base,
          task: (await loadOperatorTask(config.task.directory)).definition,
        },
      },
      context,
      config.modelRequestTimeoutMs,
      diagnosisToolSchema,
      (input) =>
        parseStaticDiagnosis(
          input.issues,
          snapshot.files[sourceSnapshot + snapshot.sourcePath]!,
        ),
    );
    receipt.diagnosisIncomplete = false;
    analysis = { ...base, diagnosisComplete: true, issues };
    // A diagnosis can use techniques the configured knowledge bundle does not cover.
    const covered = issues
      .map((issue, index) => ({ issue, index }))
      .filter(({ issue }) => loaded.staticTechniqueIds.has(issue.issue_type));
    if (covered.length) {
      const retrieved = await retrieveStaticKnowledge(
        covered.map(({ issue }) => issue),
        config.embedding,
        context,
      );
      if (
        retrieved.embeddingDigest !== base.identity.embeddingDigest ||
        retrieved.resourcesDigest !== loaded.knowledgeDigest ||
        retrieved.workerDigest !== loaded.workerDigest
      )
        throw new Error('Operator retrieval identity changed');
      analysis.matches = retrieved.matches.map((match) => ({
        ...match,
        issueIndexes: match.issueIndexes.map((index) => covered[index]!.index),
      }));
      analysis.knowledgeContext = retrieved.knowledgeContext;
    }
    analysisRef = await context.artifacts.putJson(analysis);
    receipt.analysisRef = analysisRef;
    await readAnalysis(analysisRef, base.identity, context);
    await saveDiagnostic(context, 'analysis.json', { analysisRef });
  } else {
    if (!stored || input.analysisRef === null)
      throw new Error('Operator analysis missing');
    analysis = stored;
    analysisRef = input.analysisRef;
  }
  const identity = analysis.identity;
  if (input.action === 'propose' && !analysis.diagnosisComplete) {
    receipt.diagnosisIncomplete = true;
    throw new OperatorModelOutputError(
      'Static diagnosis did not produce a valid result; no empty-diagnosis claim is available',
    );
  }
  const history =
    config.historyWindow === 0
      ? []
      : (prior?.summaries ?? []).slice(-(config.historyWindow ?? 5));
  context.reportRevisionUse?.('/historyWindow');
  return {
    parent: await readOperatorCandidate(identity.entryCandidateRef, context),
    baseline: await readAssessment(
      identity.baselineMeasurementRef,
      identity.entryCandidateRef,
      context,
    ),
    analysisRef,
    generationContext: {
      analysis,
      history,
      hardwareContext: hardware?.text ?? null,
    },
    generatePrompt: loaded.prompts.generate,
    generationVariables: {
      diagnosisSummary: analysis.issues
        .map(({ issue_summary }) => `- ${issue_summary}`)
        .join('\n'),
    },
    noChange: analysis.issues.length
      ? null
      : {
          reasonCode: 'no-static-issues',
          rationale: 'No supported static issues were diagnosed.',
        },
  };
}
