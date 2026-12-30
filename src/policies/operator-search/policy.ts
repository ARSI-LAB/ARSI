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

import {
  definePolicy,
  jsonArray,
  jsonObject,
  type JsonObject,
  type JsonValue,
  type PolicyContext,
} from 'arsi/policy';
import { configSchema, outputSchema } from './schemas.js';
import { assess, measure, profile } from './assessment.js';

async function initialize(ctx: PolicyContext, initial: string): Promise<void> {
  const { state } = ctx;
  if (!state.baseline) {
    const baseline = await measure(ctx, 'evaluate_baseline', initial);
    const check = await ctx.invoke(
      'selector',
      {
        incumbentMeasurementRef: baseline.measurementRef,
        candidateMeasurementRef: baseline.measurementRef,
      },
      { step: 'check_baseline' },
    );
    Object.assign(state, {
      baseline: baseline.measurementRef,
      bestCandidateRef: initial,
      bestMeasurementRef: baseline.measurementRef,
      attempts: [],
      staticHistoryRef: null,
      metricHistoryRef: null,
      analysisRef: null,
      diagnosticRefs: [],
      metricsRounds: [],
      rejectedProfiles: [],
      exploration: null,
      noImprovementCount: 0,
      consecutiveNoChangeCount: 0,
      phase: 'static',
      stopReason: 'max-attempts',
    });
    if (check.candidateFeasible) {
      state.partialOutput = {
        bestCandidateRef: initial,
        bestMeasurementRef: baseline.measurementRef,
        finalMeasurementRef: null,
        finalDecisionRef: null,
        finalValidity: null,
      };
    }
    await ctx.checkpoint('baseline');
  }
  if (state.invalidBaseline)
    throw new Error(
      'Baseline full-call replay failed precision checks. Search cannot start.',
    );
  const replay = await measure(ctx, 'full_call_baseline', initial, 'full-call');
  if (!replay.precisionPassed) {
    state.invalidBaseline = true;
    delete state.partialOutput;
    await ctx.checkpoint('invalid-baseline');
    throw new Error(
      'Baseline full-call replay failed precision checks. Search cannot start.',
    );
  }
  state.fullBaseline = replay.measurementRef;
  if (state.partialOutput)
    jsonObject(state.partialOutput).bestMeasurementRef = replay.measurementRef;
  await ctx.checkpoint('full-call-baseline');
}

async function staticAttempt(
  ctx: PolicyContext,
  initial: string,
): Promise<void> {
  const { state, config } = ctx;
  const attempts = jsonArray(state.attempts);
  const attempt = attempts.length + 1;
  const phase = 'static';
  const historyRef = state.staticHistoryRef;
  const measured = await ctx.once('static/' + attempt, async () => {
    const proposal = await ctx.invoke(
      'proposer',
      {
        action: 'propose',
        entryCandidateRef: initial,
        baselineMeasurementRef: state.baseline,
        attempt,
        goal: config.goal,
        analysisRef: state.analysisRef,
        historyRef,
        phase,
      },
      { step: 'propose' },
    );
    state.analysisRef = proposal.analysisRef;
    if (proposal.reasonCode === 'no-static-issues') {
      return null;
    }
    const result = await assess(ctx, proposal, state.baseline, {
      phase,
      historyRef,
      attempt,
    });
    return { proposal, result };
  });
  if (!measured) {
    state.stopReason = 'no-static-issues';
    return;
  }
  const { proposal, result } = measured;
  const summary = await ctx.invoke(
    'summarizer',
    {
      action: 'summarize',
      phase,
      attempt,
      entryCandidateRef: initial,
      historyRef,
      actions: result.actions,
      analysisRef: proposal.analysisRef,
      ...result.summary,
    },
    { step: 'summarize' },
  );
  state.staticHistoryRef = summary.historyRef;
  attempts.push({
    attempt,
    ...result.summary,
    summaryRef: summary.summaryRef,
    historyRef: summary.historyRef,
    accepted: result.accepted,
    repairCount: result.actions.length - 1,
  });
  if (result.accepted) {
    state.bestCandidateRef = result.candidateRef;
    state.bestMeasurementRef = result.measurementRef;
    state.stopReason = 'accepted';
  } else if (proposal.reasonCode === 'diagnosis-unavailable') {
    state.stopReason = 'diagnosis-unavailable';
  } else if (
    config.metricsEnabled &&
    state.kernelFormat === 'ascendc' &&
    result.latency &&
    result.ratio !== null &&
    result.ratio > 1.05
  ) {
    state.staticExploration = {
      candidateRef: result.candidateRef,
      assessmentMeasurementRef: result.measurementRef,
    };
  }
  ctx.reportProgress({
    name: 'attempts',
    current: attempt,
    total: Number(config.maxAttempts),
  });
}

function keepProfile(state: JsonObject, result: JsonObject): void {
  if (result.collectionStatus === 'completed')
    state.diagnosticMeasurementRef = result.measurementRef;
  else state.stopReason = 'profiling-unavailable';
}

async function prepareMetrics(ctx: PolicyContext): Promise<void> {
  const { state } = ctx;
  state.phase = 'metrics';
  state.stopReason = 'max-rounds';
  const initial = await profile(
    ctx,
    'profile_initial',
    state.bestCandidateRef,
    state.bestMeasurementRef,
  );
  keepProfile(state, initial);
  if (initial.collectionStatus === 'completed' && state.staticExploration) {
    const source = jsonObject(state.staticExploration);
    if (source.candidateRef !== state.bestCandidateRef) {
      const diagnostic = await profile(
        ctx,
        'profile_static_exploration',
        source.candidateRef,
        source.assessmentMeasurementRef,
      );
      jsonArray(state.rejectedProfiles).push(source.candidateRef);
      if (diagnostic.collectionStatus === 'completed')
        state.exploration = {
          ...source,
          diagnosticMeasurementRef: diagnostic.measurementRef,
        };
    }
  }
  await ctx.checkpoint('metrics-ready');
}

async function metricsRound(ctx: PolicyContext): Promise<void> {
  const { state, config } = ctx;
  const rounds = jsonArray(state.metricsRounds);
  const round = rounds.length + 1;
  const phase = 'metrics';
  const historyRef = state.metricHistoryRef;
  const staticHistoryRef = state.staticHistoryRef;
  const parentCandidateRef = state.bestCandidateRef;
  const incumbentMeasurementRef = state.bestMeasurementRef;
  const diagnosticMeasurementRef = state.diagnosticMeasurementRef;
  const { proposal, result } = await ctx.once('metrics/' + round, async () => {
    const proposal = await ctx.invoke(
      'proposer',
      {
        action: 'propose',
        phase,
        parentCandidateRef,
        incumbentMeasurementRef,
        diagnosticMeasurementRef,
        exploration: state.exploration,
        round,
        historyRef,
        staticHistoryRef,
        goal: config.goal,
      },
      { step: 'metrics_propose' },
    );
    state.analysisRef = proposal.analysisRef;
    state.exploration = null;
    const result = await assess(ctx, proposal, incumbentMeasurementRef, {
      phase,
      round,
      historyRef,
      staticHistoryRef,
    });
    return { proposal, result };
  });
  const { candidateRef, measurementRef, ratio, accepted } = result;
  const rejected = jsonArray(state.rejectedProfiles);
  const noImprovement = Number(state.noImprovementCount);
  const plateau = Number(config.maxNoImprovement);
  let candidateDiagnosticMeasurementRef: JsonValue = null;
  if (accepted) {
    const winner = await profile(
      ctx,
      'profile_winner',
      candidateRef,
      measurementRef,
    );
    candidateDiagnosticMeasurementRef = winner.measurementRef;
    keepProfile(state, winner);
    state.bestCandidateRef = candidateRef;
    state.bestMeasurementRef = measurementRef;
    state.noImprovementCount = 0;
  } else if (ratio !== null) {
    state.noImprovementCount = noImprovement + 1;
    // Ascend C can use one slower but structurally different profile to inform
    // the next proposal without promoting it to incumbent.
    const explore =
      state.kernelFormat === 'ascendc' && result.latency && ratio > 1.05;
    const near =
      ratio <= 1.05 &&
      (config.fixedMetricsRounds || noImprovement + 1 < plateau);
    if (
      (near || explore) &&
      round < Number(config.maxRounds) &&
      !rejected.includes(candidateRef)
    ) {
      const diagnostic = await profile(
        ctx,
        'collect_near_miss',
        candidateRef,
        measurementRef,
      );
      candidateDiagnosticMeasurementRef = diagnostic.measurementRef;
      rejected.push(candidateRef);
      if (explore && diagnostic.collectionStatus === 'completed')
        state.exploration = {
          candidateRef,
          assessmentMeasurementRef: measurementRef,
          diagnosticMeasurementRef: diagnostic.measurementRef,
        };
    }
  } else if (result.summary.outcome === 'verified-no-gain')
    state.noImprovementCount = noImprovement + 1;

  const summary = await ctx.invoke(
    'summarizer',
    {
      action: 'summarize',
      actions: result.actions,
      analysisRef: proposal.analysisRef,
      phase,
      parentCandidateRef,
      incumbentMeasurementRef,
      historyRef,
      round,
      ...result.summary,
      candidateDiagnosticMeasurementRef,
    },
    { step: 'metrics_summarize' },
  );
  state.metricHistoryRef = summary.historyRef;
  rounds.push({
    round,
    parentCandidateRef,
    ...result.summary,
    summaryRef: summary.summaryRef,
    historyRef: summary.historyRef,
    diagnosticMeasurementRef,
    candidateDiagnosticMeasurementRef,
    accepted,
    repairCount: result.actions.length - 1,
  });
  state.consecutiveNoChangeCount =
    result.summary.outcome === 'no-change'
      ? Number(state.consecutiveNoChangeCount) + 1
      : 0;
  if (!config.fixedMetricsRounds) {
    if (proposal.reasonCode === 'no-new-hypothesis')
      state.stopReason = 'no-new-hypothesis';
    else if (
      state.consecutiveNoChangeCount >= Number(config.maxConsecutiveNoChange)
    )
      state.stopReason = 'consecutive-no-change';
    else if (
      state.stopReason === 'max-rounds' &&
      !state.exploration &&
      Number(state.noImprovementCount) >= plateau
    )
      state.stopReason = 'no-improvement';
  }
  ctx.reportProgress({
    name: 'metrics',
    current: round,
    total: Number(config.maxRounds),
  });
}

async function delivery(
  ctx: PolicyContext,
  initial: string,
): Promise<JsonObject> {
  const { state } = ctx;
  if (!state.finalMeasurement) {
    const final = await measure(
      ctx,
      'evaluate_final',
      state.bestCandidateRef,
      'full-call',
    );
    state.finalMeasurement = final.measurementRef;
    if (state.partialOutput)
      jsonObject(state.partialOutput).finalMeasurementRef =
        state.finalMeasurement;
    await ctx.checkpoint('final-measurement');
  }
  if (!state.finalChoice) {
    const choice = await ctx.invoke(
      'deliverySelector',
      {
        incumbentMeasurementRef: state.fullBaseline,
        candidateMeasurementRef: state.finalMeasurement,
      },
      { step: 'decide_delivery' },
    );
    state.finalChoice = choice;
    state.partialOutput = {
      bestCandidateRef: choice.selectedCandidateRef,
      bestMeasurementRef: choice.measurementRef,
      finalMeasurementRef: state.finalMeasurement,
      finalDecisionRef: choice.decisionRef,
      finalValidity: choice.candidateFeasible ? 'valid' : 'invalid',
    };
    await ctx.checkpoint('delivery');
  }
  const choice = jsonObject(state.finalChoice);
  const a = Number(choice.candidateValue),
    b = Number(choice.incumbentValue);
  return {
    ...jsonObject(state.partialOutput),
    finalTimingStable: choice.candidateFeasible
      ? Math.abs(a - b) / ((a + b) / 2) <= 0.05
      : null,
    delivery: {
      rankedCandidateRef: state.bestCandidateRef,
      rankedMeasurementRef: state.bestMeasurementRef,
      baselineCandidateRef: initial,
      baselineMeasurementRef: state.fullBaseline,
      candidateMeasurementRef: state.finalMeasurement,
      accepted: choice.accepted,
    },
    analysisRef: state.analysisRef,
    historyRef: state.metricHistoryRef ?? state.staticHistoryRef,
    attempts: state.attempts,
    stopReason: state.stopReason,
    staticHistoryRef: state.staticHistoryRef,
    metricsRounds: state.metricsRounds,
    diagnosticRefs: state.diagnosticRefs,
    noImprovementCount: state.noImprovementCount,
    consecutiveNoChangeCount: state.consecutiveNoChangeCount,
    phase: state.phase,
  };
}

const deliverySelector = {
  plugin: 'selector.metric',
  config: {
    metric: 'fullCallMeanMs',
    direction: 'minimize',
    tieBreak: 'prefer-candidate',
    constraints: [{ metric: 'candidateValid', prerequisite: true, min: 1 }],
  },
};

export default definePolicy({
  id: 'policy.operator-search',
  description:
    'Search and repair kernel implementations for one operator case, then verify the delivery candidate.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { candidateRef: { type: 'string', minLength: 1 } },
  },
  configSchema,
  outputSchema,
  require: {
    agent: 'contract.agent',
    proposer: 'contract.proposer-operator',
    summarizer: 'contract.summarizer-operator',
    evaluator: 'contract.operatorbench',
    selector: 'contract.selector-metrics',
    deliverySelector: {
      contract: 'contract.selector-metrics',
      binding_schema: {
        type: 'object',
        properties: {
          plugin: { const: deliverySelector.plugin },
          config: {
            type: 'object',
            additionalProperties: false,
            properties: {
              metric: { const: deliverySelector.config.metric },
              direction: { const: deliverySelector.config.direction },
              tieBreak: { const: deliverySelector.config.tieBreak },
              constraints: { const: deliverySelector.config.constraints },
              minRelativeImprovement: true,
            },
          },
        },
      },
    },
  },
  defaults: {
    reflection: { configFile: './reflection.yaml' },
    bindings: {
      evaluator: {
        plugin: 'evaluator.operatorbench',
        config: { task: { requireReplay: true } },
      },
      deliverySelector,
      proposer: {
        plugin: 'proposer.operator',
        config: { promptsDirectory: './prompts-triton' },
      },
      summarizer: {
        plugin: 'summarizer.operator',
        config: {
          agentRef: 'agent',
          promptFile: './prompts-triton/summarize.md',
        },
      },
    },
  },
  async run(ctx) {
    const { state, config } = ctx;
    const initial = ctx.input.candidateRef ?? ctx.application.initialCandidate;
    if (typeof initial !== 'string' || !initial)
      throw new Error('Expected an initial candidate reference');
    if (!state.fullBaseline) await initialize(ctx, initial);
    while (
      state.phase === 'static' &&
      state.stopReason === 'max-attempts' &&
      jsonArray(state.attempts).length < Number(config.maxAttempts)
    ) {
      await ctx.session.run('static', () => staticAttempt(ctx, initial));
    }
    if (config.metricsEnabled) {
      if (state.phase === 'static') await prepareMetrics(ctx);
      while (
        state.stopReason === 'max-rounds' &&
        jsonArray(state.metricsRounds).length < Number(config.maxRounds)
      ) {
        await ctx.session.run('metrics', () => metricsRound(ctx));
      }
    }
    return delivery(ctx, initial);
  },
});
