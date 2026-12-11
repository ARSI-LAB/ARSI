import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import {
  RuntimeContext,
  type JsonObject,
  type JsonValue,
} from '../../src/contracts/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { partialPolicyOutput } from '../../src/runtime/policy/executor.js';
import { Policy } from '../../src/runtime/policy/index.js';
import { object, string } from '../../src/shared/json.js';

async function run(
  options: {
    values?: Array<number | null>;
    maxRounds?: number;
    maxNearMissProfiles?: number;
    maxRejectedProfiles?: number;
    maxExplorationProfiles?: number;
    staticCandidateValue?: number;
    repeatStaticCandidateValue?: number;
    selectorMetric?: string;
    baselineValue?: number;
    maxNoImprovement?: number;
    maxConsecutiveNoChange?: number;
    noChangeRounds?: number[];
    noHypothesisRound?: number;
    profileFailure?: number;
    infrastructureFailure?: boolean;
    invalidFinal?: boolean;
    replayValue?: number | 'unavailable';
    applicationFormat?: 'ascendc' | 'triton-ascend' | null;
    observedFormat?: 'ascendc' | 'triton-ascend';
    conflictAfterBaseline?: boolean;
  } = {},
) {
  const registry = new Registry();
  await registerBuiltins(registry);
  const policy = await Policy.load(
    resolve('src/policies/operator-search/policy.yaml'),
    registry,
  );
  const calls: Array<{ binding: string; input: JsonObject }> = [];
  const measurements = new Map<string, { candidate: string; value: number }>();
  let evaluation = 0,
    profiles = 0,
    modelRound = 0;
  let checkpoint: JsonObject | undefined;
  const invoke = async (
    binding: string,
    raw: JsonValue,
    path: string,
  ): Promise<JsonValue> => {
    const input = object(raw);
    calls.push({ binding, input: structuredClone(input) });
    if (binding === 'evaluator') {
      if (input.action === 'profile') {
        profiles++;
        if (options.infrastructureFailure)
          throw new Error('profile cleanup unconfirmed');
        return {
          action: 'profile',
          measurementRef: `p${profiles}`,
          collectionStatus:
            profiles === options.profileFailure ? 'unavailable' : 'completed',
        };
      }
      const candidate = string(input.candidateRef);
      if (input.action === 'full-call') {
        if (candidate !== 'baseline' && options.replayValue === 'unavailable')
          throw new Error('Full-call infrastructure failure');
        const measured = [...measurements.values()]
          .filter((measurement) => measurement.candidate === candidate)
          .at(-1)?.value;
        const value =
          candidate === 'baseline'
            ? 10
            : options.invalidFinal && path === 'steps/evaluate_final'
              ? 0
              : options.replayValue === undefined
                ? (measured ?? 10)
                : Number(options.replayValue);
        const ref = `full-call-${candidate}`;
        measurements.set(ref, { candidate, value });
        return {
          action: 'full-call',
          measurementRef: ref,
          precisionPassed: value > 0,
        };
      }
      const round = Number(candidate.replace(/^c/, ''));
      const value =
        options.invalidFinal && path === 'steps/evaluate_final'
          ? 0
          : candidate === 'baseline'
            ? (options.baselineValue ?? 10)
            : candidate === 'static-candidate'
              ? evaluation > 1 &&
                options.repeatStaticCandidateValue !== undefined
                ? options.repeatStaticCandidateValue
                : (options.staticCandidateValue ?? 10)
              : (options.values?.[round - 1] ??
                (candidate.startsWith('bad') ? 0 : 10));
      const ref = `m${++evaluation}`;
      measurements.set(ref, { candidate, value });
      return {
        action: 'evaluate',
        measurementRef: ref,
        ...(options.observedFormat && { format: options.observedFormat }),
        ...(options.conflictAfterBaseline &&
          candidate !== 'baseline' && { format: 'triton-ascend' }),
      };
    }
    if (binding === 'selector' || binding === 'deliverySelector') {
      const incumbent = measurements.get(
        string(input.incumbentMeasurementRef),
      )!;
      const candidate = measurements.get(
        string(input.candidateMeasurementRef),
      )!;
      const accepted =
        candidate.value > 0 &&
        (binding === 'deliverySelector'
          ? candidate.value <= incumbent.value
          : (incumbent.value - candidate.value) / incumbent.value > 0.02);
      return {
        accepted,
        candidateFeasible: candidate.value > 0,
        selectedCandidateRef: accepted
          ? candidate.candidate
          : incumbent.candidate,
        reason: 'test measurement decision',
        decisionRef: `d${evaluation}`,
        measurementRef: string(
          accepted
            ? input.candidateMeasurementRef
            : input.incumbentMeasurementRef,
        ),
        metric: options.selectorMetric ?? 'latencyMeanMs',
        incumbentValue: incumbent.value,
        candidateValue: candidate.value > 0 ? candidate.value : null,
        selectedValue: accepted ? candidate.value : incumbent.value,
      };
    }
    if (binding === 'summarizer')
      return {
        action: 'summarize',
        historyRef: `h${input.round ?? input.attempt}`,
        summaryRef: `s${input.round ?? input.attempt}`,
      };
    if (
      input.phase === 'static' &&
      input.action === 'propose' &&
      ((input.attempt === 1 && options.staticCandidateValue !== undefined) ||
        (input.attempt === 2 &&
          options.repeatStaticCandidateValue !== undefined))
    )
      return {
        action: 'propose',
        status: 'created',
        candidateRef: 'static-candidate',
        diffRef: 'static-diff',
        rationale: 'structural static proposal',
        analysisRef: 'static-analysis',
        reasonCode: 'created',
      };
    if (input.phase === 'static')
      return {
        action: 'propose',
        status: 'no-change',
        candidateRef: 'baseline',
        diffRef: null,
        rationale: 'no static issues',
        analysisRef: 'static-analysis',
        reasonCode: 'no-static-issues',
      };
    if (input.action === 'repair')
      return {
        action: 'repair',
        status: 'created',
        candidateRef: `bad${input.repairIndex}`,
        diffRef: 'diff',
        rationale: 'repair',
        analysisRef: 'metrics-analysis',
        reasonCode: 'created',
      };
    modelRound++;
    if (
      options.noChangeRounds?.includes(modelRound) ||
      options.noHypothesisRound === modelRound
    )
      return {
        action: 'propose',
        status: 'no-change',
        candidateRef: string(input.parentCandidateRef),
        diffRef: null,
        rationale: 'No new testable hypothesis',
        analysisRef: 'metrics-analysis',
        reasonCode:
          options.noHypothesisRound === modelRound
            ? 'no-new-hypothesis'
            : 'no-supported-change',
      };
    if (options.values?.[modelRound - 1] === null)
      return {
        action: 'propose',
        status: 'failed',
        candidateRef: string(input.parentCandidateRef),
        diffRef: null,
        rationale: 'invalid model output',
        analysisRef: 'metrics-analysis',
        reasonCode: 'invalid-model-output',
        errorRef: 'error',
      };
    return {
      action: 'propose',
      status: 'created',
      candidateRef: `c${modelRound}`,
      diffRef: 'diff',
      rationale: 'metric proposal',
      analysisRef: 'metrics-analysis',
      reasonCode: 'created',
    };
  };
  const applicationConfig: JsonObject = {};
  if (options.applicationFormat !== null)
    applicationConfig.format =
      options.applicationFormat ??
      (options.replayValue === undefined ? 'triton-ascend' : 'ascendc');
  const execution = {
    application: { initialCandidate: 'baseline', config: applicationConfig },
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
    }),
    invoke,
    checkpoint: async (value: JsonObject) => {
      checkpoint = structuredClone(value);
    },
  };
  const config = {
    goal: 'metrics test',
    caseIds: ['fixed'],
    maxAttempts: 3,
    repairLimit: 3,
    metricsEnabled: true,
    maxRounds: options.maxRounds ?? 10,
    maxNoImprovement: options.maxNoImprovement ?? 5,
    ...(options.maxNearMissProfiles === undefined
      ? {}
      : { maxNearMissProfiles: options.maxNearMissProfiles }),
    ...(options.maxRejectedProfiles === undefined
      ? {}
      : { maxRejectedProfiles: options.maxRejectedProfiles }),
    ...(options.maxExplorationProfiles === undefined
      ? {}
      : { maxExplorationProfiles: options.maxExplorationProfiles }),
    ...(options.maxConsecutiveNoChange === undefined
      ? {}
      : { maxConsecutiveNoChange: options.maxConsecutiveNoChange }),
  };
  try {
    const output = object(
      await policy.execute({ ...execution, input: {}, config }),
    );
    const count = calls.length;
    const resumed = await policy.execute({
      ...execution,
      input: {},
      config,
      restore: checkpoint,
    });
    assert.deepEqual(resumed, output);
    assert.equal(calls.length, count);
    function partialAfter(path: string) {
      assert.ok(checkpoint);
      const entries = Object.entries(object(checkpoint.journal));
      const end = entries.findIndex(([key]) => key === path);
      assert.notEqual(end, -1, path);
      return partialPolicyOutput(
        policy,
        { application: execution.application, config },
        {
          ...checkpoint,
          journal: Object.fromEntries(entries.slice(0, end + 1)),
        },
      );
    }
    return {
      output,
      calls,
      partialAfter,
      boundaries: object(checkpoint!.boundaries),
    };
  } finally {
    await registry.dispose();
  }
}

test('no new metric hypothesis records its summary, stops search and still assesses the incumbent', async () => {
  const { output, calls } = await run({ noHypothesisRound: 1 });
  assert.equal(output.stopReason, 'no-new-hypothesis');
  assert.equal((output.metricsRounds as JsonValue[]).length, 1);
  assert.equal(calls.filter((c) => c.binding === 'summarizer').length, 1);
  assert.equal(calls.filter((c) => c.input.action === 'evaluate').length, 1);
  assert.equal(calls.filter((c) => c.input.action === 'full-call').length, 2);
  assert.equal(output.finalValidity, 'valid');
});

test('three consecutive empty metric proposals stop without inventing candidate measurements', async () => {
  const { output, calls } = await run({ noChangeRounds: [1, 2, 3, 4] });
  assert.equal(output.stopReason, 'consecutive-no-change');
  assert.equal(output.consecutiveNoChangeCount, 3);
  assert.equal(output.noImprovementCount, 0);
  assert.equal((output.metricsRounds as JsonValue[]).length, 3);
  assert.equal(calls.filter((c) => c.input.action === 'evaluate').length, 1);
  assert.equal(calls.filter((c) => c.input.action === 'full-call').length, 2);
});

test('a measured candidate resets consecutive empty proposals even when it is not promoted', async () => {
  const { output } = await run({ noChangeRounds: [1, 2, 4, 5, 6] });
  assert.equal(output.stopReason, 'consecutive-no-change');
  assert.equal(output.consecutiveNoChangeCount, 3);
  assert.equal(output.noImprovementCount, 1);
  assert.equal((output.metricsRounds as JsonValue[]).length, 6);
});

test('the consecutive empty proposal limit is configurable', async () => {
  const { output } = await run({
    noChangeRounds: [1, 2, 3],
    maxConsecutiveNoChange: 2,
  });
  assert.equal(output.stopReason, 'consecutive-no-change');
  assert.equal((output.metricsRounds as JsonValue[]).length, 2);
});

test('a failed proposal breaks a consecutive empty streak without claiming an evaluation', async () => {
  const { output } = await run({
    values: [10, null, 10, 10],
    noChangeRounds: [1, 3, 4],
    maxConsecutiveNoChange: 2,
  });
  assert.equal(output.stopReason, 'consecutive-no-change');
  assert.equal((output.metricsRounds as JsonValue[]).length, 4);
  assert.equal(output.noImprovementCount, 0);
});

test('metrics Greedy continues after promotion, reuses unchanged diagnostics, and supplies current best and history', async () => {
  const { output, calls, boundaries } = await run({
    values: [8, 9, 9],
    maxRounds: 3,
  });
  assert.deepEqual(
    Object.keys(boundaries).filter((path) => /\/iteration-\d+$/.test(path)),
    [
      'steps/static_search/iteration-0',
      'steps/metrics_loop/iteration-0',
      'steps/metrics_loop/iteration-1',
      'steps/metrics_loop/iteration-2',
    ],
  );
  assert.equal(output.bestCandidateRef, 'c1');
  assert.equal(output.stopReason, 'max-rounds');
  const proposals = calls.filter(
    (c) =>
      c.binding === 'proposer' &&
      c.input.action === 'propose' &&
      c.input.phase === 'metrics',
  );
  assert.deepEqual(
    proposals.map((c) => [
      c.input.parentCandidateRef,
      c.input.diagnosticMeasurementRef,
      c.input.historyRef,
    ]),
    [
      ['baseline', 'p1', null],
      ['c1', 'p2', 'h1'],
      ['c1', 'p2', 'h2'],
    ],
  );
  assert.equal(calls.filter((c) => c.input.action === 'profile').length, 2);
  assert.equal((output.metricsRounds as JsonValue[]).length, 3);
  assert.equal(output.finalValidity, 'valid');
  assert.equal(
    calls.filter(
      (c) => c.input.action === 'propose' && c.input.phase === 'static',
    ).length,
    1,
  );
  assert.equal(
    object((output.metricsRounds as JsonObject[])[0]).diagnosticMeasurementRef,
    'p1',
  );
  assert.equal(
    object((output.metricsRounds as JsonObject[])[0])
      .candidateDiagnosticMeasurementRef,
    'p2',
  );
});

test('invalid proposals consume rounds without incrementing or resetting the no-gain count', async () => {
  const { output } = await run({ values: [10, null, 10, 10, 10, 10] });
  assert.equal(output.stopReason, 'no-improvement');
  assert.equal((output.metricsRounds as JsonValue[]).length, 6);
});

test('configured metrics search completes eleven rounds and restores its recorded output', async () => {
  const { output } = await run({ maxRounds: 11, maxNoImprovement: 11 });
  assert.equal(output.stopReason, 'no-improvement');
  assert.equal((output.metricsRounds as JsonValue[]).length, 11);
  assert.equal(output.noImprovementCount, 11);
});

test('failed verification exhausts three repairs and proceeds to another round', async () => {
  const { output, calls } = await run({ values: [0, 10], maxRounds: 2 });
  assert.equal(calls.filter((c) => c.input.action === 'repair').length, 3);
  const summaries = calls.filter((call) => call.binding === 'summarizer');
  assert.deepEqual(
    summaries.map(({ input }) =>
      (input.actions as JsonObject[]).map(({ action, candidateRef }) => [
        action,
        candidateRef,
      ]),
    ),
    [
      [
        ['propose', 'c1'],
        ['repair', 'bad1'],
        ['repair', 'bad2'],
        ['repair', 'bad3'],
      ],
      [['propose', 'c2']],
    ],
  );
  assert.equal((output.metricsRounds as JsonValue[]).length, 2);
  assert.equal(
    object((output.metricsRounds as JsonObject[])[0]).outcome,
    'verification-failed',
  );
});

test('unavailable winner diagnostics preserve the promoted source and finish with independent retest', async () => {
  const { output, calls } = await run({ values: [8], profileFailure: 2 });
  assert.equal(output.bestCandidateRef, 'c1');
  assert.equal(output.stopReason, 'profiling-unavailable');
  assert.equal(
    calls.filter((c) => c.input.action === 'evaluate').at(-1)?.input
      .candidateRef,
    'c1',
  );
});

test('unknown profiling cleanup stops before any final device call', async () => {
  await assert.rejects(
    run({ infrastructureFailure: true }),
    /cleanup unconfirmed/,
  );
});

test('unavailable entry diagnostics finish without generating metric candidates', async () => {
  const { output, calls } = await run({ profileFailure: 1 });
  assert.equal(output.stopReason, 'profiling-unavailable');
  assert.equal((output.metricsRounds as JsonValue[]).length, 0);
  assert.equal(
    calls.filter((c) => c.binding === 'proposer' && c.input.phase === 'metrics')
      .length,
    0,
  );
  assert.equal(calls.filter((c) => c.input.action === 'evaluate').length, 1);
  assert.equal(calls.filter((c) => c.input.action === 'full-call').length, 2);
});

test('near misses get bounded diagnostics while the next round keeps its incumbent', async () => {
  const { output, calls } = await run({
    values: [10.1, 10.2, 10.6, 9.85, 9.9],
    maxRounds: 5,
    maxNoImprovement: 6,
  });
  const profiles = calls.filter(({ input }) => input.action === 'profile');
  assert.deepEqual(
    profiles.map(({ input }) => input.candidateRef),
    ['baseline', 'c1', 'c4'],
  );
  const summaries = calls.filter(
    ({ binding, input }) =>
      binding === 'summarizer' && input.phase === 'metrics',
  );
  assert.deepEqual(
    summaries.map(({ input }) => input.candidateDiagnosticMeasurementRef),
    ['p2', null, null, 'p3', null],
  );
  assert.equal(output.bestCandidateRef, 'baseline');
  const next = calls.find(
    ({ input }) => input.action === 'propose' && input.round === 2,
  );
  assert.equal(next?.input.diagnosticMeasurementRef, 'p1');
  assert.equal(next?.input.historyRef, 'h1');

  const control = await run({
    values: [9.85],
    maxRounds: 2,
    maxNearMissProfiles: 0,
  });
  assert.equal(
    control.calls.filter(({ input }) => input.action === 'profile').length,
    1,
  );
});

test('a legacy near-miss allowance controls profiling unless the Recipe sets the current field', async () => {
  for (const [config, expected] of [
    [{ maxRejectedProfiles: 0 }, ['baseline']],
    [{ maxRejectedProfiles: 0, maxNearMissProfiles: 1 }, ['baseline', 'c1']],
    [{ maxRejectedProfiles: 2, maxNearMissProfiles: 0 }, ['baseline']],
  ] as const) {
    const { calls } = await run({ ...config, values: [9.85], maxRounds: 2 });
    assert.deepEqual(
      calls
        .filter(({ input }) => input.action === 'profile')
        .map(({ input }) => input.candidateRef),
      expected,
    );
  }
});

test('AscendC exploration profiles a slower candidate and gives its measured feedback one more round', async () => {
  const { output, calls } = await run({
    values: [15, 14],
    applicationFormat: 'ascendc',
    maxRounds: 4,
    maxNoImprovement: 1,
    maxNearMissProfiles: 0,
    maxExplorationProfiles: 1,
  });
  assert.deepEqual(
    calls
      .filter(({ input }) => input.action === 'profile')
      .map(({ input }) => input.candidateRef),
    ['baseline', 'c1'],
  );
  const secondRound = calls.find(
    ({ input }) => input.action === 'propose' && input.round === 2,
  );
  assert.equal(secondRound?.input.parentCandidateRef, 'baseline');
  assert.equal(secondRound?.input.historyRef, 'h1');
  assert.deepEqual(secondRound?.input.exploration, {
    candidateRef: 'c1',
    assessmentMeasurementRef: 'm2',
    diagnosticMeasurementRef: 'p2',
  });
  assert.equal(output.stopReason, 'no-improvement');
  const firstRound = object((output.metricsRounds as JsonValue[])[0]);
  assert.equal(firstRound.candidateDiagnosticMeasurementRef, 'p2');
  assert.equal(firstRound.accepted, false);
  assert.equal(output.bestCandidateRef, 'baseline');
  assert.deepEqual(
    calls
      .filter(({ input }) => input.action === 'full-call')
      .map(({ input }) => input.candidateRef),
    ['baseline', 'baseline'],
  );
});

test('a slower static candidate is profiled once for the first AscendC metrics proposal', async () => {
  const { output, calls } = await run({
    staticCandidateValue: 15,
    values: [15, 8],
    applicationFormat: 'ascendc',
    maxRounds: 3,
    maxExplorationProfiles: 1,
  });
  const proposals = calls.filter(
    ({ input }) => input.action === 'propose' && input.phase === 'metrics',
  );
  assert.equal(proposals[0]?.input.parentCandidateRef, 'baseline');
  assert.equal(proposals[0]?.input.diagnosticMeasurementRef, 'p1');
  assert.deepEqual(proposals[0]?.input.exploration, {
    candidateRef: 'static-candidate',
    assessmentMeasurementRef: 'm2',
    diagnosticMeasurementRef: 'p2',
  });
  assert.equal(proposals[1]?.input.exploration, null);
  assert.deepEqual(
    calls
      .filter(({ input }) => input.action === 'profile')
      .map(({ input }) => input.candidateRef),
    ['baseline', 'static-candidate', 'c2'],
  );
  assert.equal(object(output.delivery).rankedCandidateRef, 'c2');
  assert.equal(output.bestCandidateRef, 'c2');
});

test('static profiling requires opt-in, a positive comparison and a feasible candidate', async () => {
  for (const options of [
    { staticCandidateValue: 15 },
    { staticCandidateValue: 15, baselineValue: 0, maxExplorationProfiles: 1 },
    { staticCandidateValue: 0, maxExplorationProfiles: 1 },
    {
      staticCandidateValue: 15,
      maxExplorationProfiles: 1,
      selectorMetric: 'other-score',
    },
  ]) {
    const { calls } = await run({
      ...options,
      applicationFormat: 'ascendc',
      maxRounds: 1,
      noHypothesisRound: 1,
    });
    assert.deepEqual(
      calls
        .filter(({ input }) => input.action === 'profile')
        .map(({ input }) => input.candidateRef),
      ['baseline'],
    );
  }
});

test('AscendC exploration applies only to latency comparisons in metrics rounds', async () => {
  const { output, calls } = await run({
    values: [15],
    applicationFormat: 'ascendc',
    maxNoImprovement: 1,
    maxExplorationProfiles: 1,
    selectorMetric: 'other-score',
  });
  assert.equal(
    calls.filter(({ input }) => input.action === 'profile').length,
    1,
  );
  assert.equal(output.stopReason, 'no-improvement');
});

test('a static seed promoted on remeasurement only gets incumbent diagnostics', async () => {
  const { calls } = await run({
    staticCandidateValue: 15,
    repeatStaticCandidateValue: 8,
    applicationFormat: 'ascendc',
    maxRounds: 1,
    noHypothesisRound: 1,
    maxExplorationProfiles: 1,
  });
  assert.deepEqual(
    calls
      .filter(({ input }) => input.action === 'profile')
      .map(({ input }) => input.candidateRef),
    ['static-candidate'],
  );
  const metrics = calls.find(
    ({ input }) => input.action === 'propose' && input.phase === 'metrics',
  );
  assert.equal(metrics?.input.exploration, null);
});

test('unavailable AscendC exploration profiles leave the normal stop in effect', async () => {
  const { output, calls } = await run({
    values: [15, 14],
    applicationFormat: 'ascendc',
    maxRounds: 4,
    maxNoImprovement: 1,
    maxExplorationProfiles: 1,
    profileFailure: 2,
  });
  assert.equal(
    calls.filter(({ input }) => input.action === 'profile').length,
    2,
  );
  assert.equal((output.metricsRounds as JsonValue[]).length, 1);
  assert.equal(output.stopReason, 'no-improvement');
  assert.equal(output.bestCandidateRef, 'baseline');
});

test('operator checkpoint keeps the selected fifth round after a slower sixth and distinguishes the final verdict', async () => {
  const { partialAfter } = await run({
    values: [10, 10, 10, 10, 8, 9, 9],
    maxRounds: 7,
    maxNoImprovement: 10,
    invalidFinal: true,
  });
  assert.equal(partialAfter('steps/evaluate_baseline'), undefined);
  const selected = {
    bestCandidateRef: 'baseline',
    bestMeasurementRef: 'm1',
    finalMeasurementRef: null,
    finalDecisionRef: null,
    finalValidity: null,
  };
  assert.deepEqual(
    partialAfter('steps/metrics_loop/iteration-6/begin_round'),
    selected,
  );
  const measured = {
    bestCandidateRef: 'baseline',
    bestMeasurementRef: 'full-call-baseline',
    finalMeasurementRef: 'full-call-c5',
    finalDecisionRef: null,
    finalValidity: null,
  };
  assert.deepEqual(partialAfter('steps/evaluate_final'), measured);
  assert.deepEqual(partialAfter('steps/check_final'), {
    ...measured,
    finalDecisionRef: 'd8',
    finalValidity: 'invalid',
  });
});

test('operator search rejects a baseline format that conflicts with the Application', async () => {
  await assert.rejects(
    run({ applicationFormat: 'ascendc', observedFormat: 'triton-ascend' }),
    /format.*(differ|conflict|match)/i,
  );
});

test('a candidate assessment cannot change the established search format', async () => {
  await assert.rejects(
    run({
      replayValue: 9,
      conflictAfterBaseline: true,
      values: [8],
      maxRounds: 1,
    }),
    /format.*(differ|conflict|match)/i,
  );
});

test('a custom Application without a format needs an observed baseline format', async () => {
  await assert.rejects(run({ applicationFormat: null }), /format/i);
  const { calls, output } = await run({
    applicationFormat: null,
    observedFormat: 'ascendc',
    replayValue: 9,
    values: [8],
    maxRounds: 1,
  });
  assert.deepEqual(
    calls
      .filter((call) => call.input.action === 'full-call')
      .map((call) => call.input.candidateRef),
    ['baseline', 'c1'],
  );
  assert.equal(object(output.delivery).accepted, true);
});

test('full-call delivery independently replays the initial baseline and ranked winner for both formats', async () => {
  for (const format of ['ascendc', 'triton-ascend'] as const) {
    for (const [replayValue, accepted] of [
      [9, true],
      [10, true],
      [12, false],
      [0, false],
    ] as const) {
      const { output, calls, partialAfter } = await run({
        values: [8],
        maxRounds: 1,
        replayValue,
        applicationFormat: format,
      });
      assert.deepEqual(
        calls
          .filter((c) => c.input.action === 'full-call')
          .map((c) => c.input.candidateRef),
        ['baseline', 'c1'],
      );
      assert.equal(
        object(partialAfter('steps/retain_baseline')).bestMeasurementRef,
        'm1',
      );
      assert.equal(
        object(partialAfter('steps/full_call_baseline')).bestMeasurementRef,
        'full-call-baseline',
      );
      const selected = accepted ? 'c1' : 'baseline';
      assert.equal(output.bestCandidateRef, selected);
      assert.equal(output.bestMeasurementRef, `full-call-${selected}`);
      assert.equal(output.finalMeasurementRef, 'full-call-c1');
      assert.equal(
        output.finalValidity,
        replayValue === 0 ? 'invalid' : 'valid',
      );
      assert.equal(
        output.finalTimingStable,
        replayValue === 10 ? true : replayValue === 0 ? null : false,
      );
      assert.equal(object(output.delivery).accepted, accepted);
      assert.equal(object(output.delivery).rankedMeasurementRef, 'm2');
      assert.equal(
        object(partialAfter('steps/evaluate_final')).bestCandidateRef,
        'baseline',
      );
      assert.equal(
        object(partialAfter('steps/check_final')).bestCandidateRef,
        selected,
      );
    }
  }
  await assert.rejects(
    run({ values: [8], maxRounds: 1, replayValue: 'unavailable' }),
    /Full-call infrastructure failure/,
  );
});
