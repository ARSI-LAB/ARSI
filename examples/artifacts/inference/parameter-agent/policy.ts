import { definePolicy } from 'arsi/policy';

type Bindings = {
  proposer: 'contract.proposer';
  evaluator: 'contract.inferencebench';
  selector: 'contract.selector-metrics';
  agent: 'contract.agent';
};
type Search = {
  baseline: string;
  incumbent: string;
  measurement: string;
  feasible: boolean;
  rounds: number;
  previousNoChangeReason: string | null;
  pending: string[];
  trials: {
    candidateRef: string;
    measurementRef: string;
    accepted: boolean;
    reason: string;
  }[];
};

export default definePolicy<Bindings, Search>({
  id: 'policy.parameter-agent-ts',
  require: {
    proposer: 'contract.proposer',
    evaluator: 'contract.inferencebench',
    selector: 'contract.selector-metrics',
    agent: 'contract.agent',
  },
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      parameterFile: { type: 'string', minLength: 1, default: 'tuning.json' },
      goal: {
        type: 'string',
        minLength: 1,
        default:
          'Improve throughput while preserving the selection constraints.',
      },
      maxTrials: { type: 'integer', minimum: 1, default: 8 },
      evaluationConcurrency: { type: 'integer', minimum: 1, default: 1 },
      candidatesPerRound: {
        type: 'integer',
        minimum: 1,
        maximum: 6,
        default: 4,
      },
    },
  },
  checkpoints: ['after-propose', 'round-end'],
  stateSchema: {
    type: 'object',
    additionalProperties: false,
    required: [
      'baseline',
      'incumbent',
      'measurement',
      'feasible',
      'rounds',
      'previousNoChangeReason',
      'pending',
      'trials',
    ],
    properties: {
      baseline: { type: 'string' },
      incumbent: { type: 'string' },
      measurement: { type: 'string' },
      feasible: { type: 'boolean' },
      rounds: { type: 'integer', minimum: 0 },
      previousNoChangeReason: { type: ['string', 'null'] },
      pending: { type: 'array', items: { type: 'string' } },
      trials: {
        type: 'array',
        items: {
          type: 'object',
          required: ['candidateRef', 'measurementRef', 'accepted', 'reason'],
          properties: {
            candidateRef: { type: 'string' },
            measurementRef: { type: 'string' },
            accepted: { type: 'boolean' },
            reason: { type: 'string' },
          },
        },
      },
    },
  },
  outputSchema: {
    type: 'object',
    required: ['candidateRef', 'measurementRef', 'trials', 'stopReason'],
  },
  async run(ctx) {
    const initial = ctx.application.initialCandidate;
    const limit = Number(ctx.config.maxTrials);
    let search: Search;
    if (ctx.resume) search = structuredClone(ctx.resume.state);
    else {
      const { measurementRef } = await ctx.invoke('evaluator', {
        candidateRef: initial,
      });
      const feasibility = await ctx.invoke('selector', {
        incumbentMeasurementRef: measurementRef,
        candidateMeasurementRef: measurementRef,
      });
      search = {
        baseline: measurementRef,
        incumbent: initial,
        measurement: measurementRef,
        feasible: feasibility.candidateFeasible,
        rounds: 0,
        pending: [],
        trials: [],
        previousNoChangeReason: null,
      };
    }
    if (ctx.resume?.name === 'after-propose') {
      const width = Number(ctx.config.evaluationConcurrency);
      for (let offset = 0; offset < search.pending.length; offset += width) {
        const batch = search.pending.slice(offset, offset + width);
        const measurements = await Promise.all(
          batch.map((candidateRef) =>
            ctx.invoke('evaluator', { candidateRef }),
          ),
        );
        // Each selection depends on its predecessor, even when measurements overlap.
        for (const [index, { measurementRef }] of measurements.entries()) {
          const candidateRef = batch[index];
          const choice = await ctx.invoke('selector', {
            incumbentMeasurementRef: search.measurement,
            candidateMeasurementRef: measurementRef,
          });
          search.trials.push({
            candidateRef,
            measurementRef,
            accepted: choice.accepted,
            reason: choice.reason,
          });
          if (choice.accepted) {
            search.incumbent = candidateRef;
            search.measurement = measurementRef;
            search.feasible = choice.candidateFeasible;
          }
        }
      }
      search.pending = [];
      return ctx.checkpoint('round-end', search);
    }
    if (search.rounds >= limit || search.trials.length >= limit) {
      return {
        status: search.feasible ? 'selected' : 'no-feasible-configuration',
        stopReason:
          search.trials.length >= limit ? 'max-trials' : 'max-proposal-rounds',
        baselineCandidateRef: initial,
        baselineMeasurementRef: search.baseline,
        candidateRef: search.incumbent,
        measurementRef: search.measurement,
        candidateFeasible: search.feasible,
        trials: search.trials,
      };
    }
    const maxCandidates = Math.min(
      Number(ctx.config.candidatesPerRound),
      limit - search.trials.length,
    );
    const proposal = await ctx.invoke('proposer', {
      parent: search.incumbent,
      goal: String(ctx.config.goal),
      maxCandidates,
      evidenceRefs: [
        search.baseline,
        ...search.trials.map((t) => t.measurementRef),
      ],
      sources: [
        { candidateRef: initial },
        ...search.trials.map(({ candidateRef }) => ({ candidateRef })),
      ],
      observations: {
        trials: search.trials,
        incumbentMeasurementRef: search.measurement,
        previousNoChangeReason: search.previousNoChangeReason,
      },
      editConstraints: {
        allowedPaths: [String(ctx.config.parameterFile)],
        maxChangedFiles: 1,
      },
    });
    search.rounds++;
    search.previousNoChangeReason =
      proposal.status === 'no-change' ? proposal.rationale : null;
    search.pending =
      proposal.status === 'batch'
        ? proposal.candidates.slice(0, maxCandidates).map((c) => c.candidateRef)
        : proposal.status === 'created'
          ? [proposal.candidateRef]
          : [];
    return ctx.checkpoint('after-propose', search);
  },
});
