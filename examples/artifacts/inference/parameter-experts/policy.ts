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

import { definePolicy, type TeamMember } from 'arsi/policy';

type Trial = {
  attempt: number;
  expert: string;
  teamRevision: string;
  model: string;
  focus: string;
  parent: string;
  status:
    | 'no-change'
    | 'stale'
    | 'duplicate'
    | 'failed'
    | 'accepted'
    | 'rejected';
  duplicateOf?: number;
  reason: string;
  rationale?: string;
  candidateRef?: string;
  measurementRef?: string;
  decisionRef?: string;
  candidateFeasible?: boolean;
  parentScore?: number;
  score?: number | null;
};

type Search = {
  baseline: string;
  incumbent: string;
  measurement: string;
  feasible: boolean;
  trials: Trial[];
  measured: number;
  sessions: number;
  stall?: { revision: string; unchanged: boolean };
  stopReason?: string;
};

type Expert = {
  member: TeamMember;
  attempts: number;
  last?: Trial;
  paused: boolean;
  reassigned: boolean;
};

export default definePolicy({
  id: 'policy.parameter-experts',
  state: { search: null as Search | null },
  require: {
    team: 'contract.team',
    board: 'contract.board',
    standard: 'contract.proposer',
    reasoning: 'contract.proposer',
    agent: 'contract.agent',
    reasoningAgent: 'contract.agent',
    evaluator: 'contract.inferencebench',
    selector: 'contract.selector-metrics',
  },
  configSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      maxTrials: { type: 'integer', minimum: 1 },
      maxAttempts: { type: 'integer', minimum: 1, default: 12 },
      maxConcurrentExperts: { type: 'integer', minimum: 1 },
      reviewInterval: { type: 'integer', minimum: 1, default: 8 },
      goal: {
        type: 'string',
        minLength: 1,
        default:
          'Maximize requestThroughput with ttftP90 <= 1000 ms and tpotP90 <= 100 ms.',
      },
    },
  },
  async run(ctx) {
    const { maxAttempts, reviewInterval, goal } = ctx.config;
    const maxTrials = ctx.config.maxTrials ?? maxAttempts;
    const initial = ctx.application.initialCandidate;
    if (!ctx.state.search) {
      const { measurementRef } = await ctx.invoke('evaluator', {
        candidateRef: initial,
      });
      const check = await ctx.invoke('selector', {
        incumbentMeasurementRef: measurementRef,
        candidateMeasurementRef: measurementRef,
      });
      ctx.state.search = {
        baseline: measurementRef,
        incumbent: initial,
        measurement: measurementRef,
        feasible: check.candidateFeasible,
        trials: [],
        measured: 0,
        sessions: 0,
      };
      await ctx.checkpoint('baseline');
    }

    const state = ctx.state.search;
    let started = state.trials.length;
    let queue = Promise.resolve();
    const pending = new Map<string, Promise<string>>();
    const experts = new Map<string, Expert>();
    const team = await ctx.invoke('team', {});
    const concurrency =
      ctx.config.maxConcurrentExperts ?? Object.keys(team.members).length;
    let sessionLimit = maxTrials;
    // A revision re-enters run with plain data. Rebuild scheduling state from completed work.
    for (const [id, member] of Object.entries(team.members)) {
      const previous = state.trials.filter((trial) => trial.expert === id);
      const last = previous.at(-1);
      experts.set(id, {
        member,
        attempts: previous.length,
        paused: false,
        reassigned:
          !!last &&
          (last.focus !== member.focus || last.model !== member.model),
        last,
      });
    }

    function wakeAll() {
      for (const entry of experts.values()) entry.paused = false;
    }

    // Only this queue can use the device or replace the incumbent.
    async function evaluate(
      candidate: Pick<
        Trial,
        'attempt' | 'expert' | 'teamRevision' | 'model' | 'focus' | 'parent'
      > & {
        candidateRef: string;
        rationale: string;
      },
    ): Promise<Trial> {
      // Check at the head of the queue, after any identical in-flight experiment.
      const prior = state.trials.find(
        (trial) =>
          trial.candidateRef === candidate.candidateRef &&
          (trial.status === 'accepted' || trial.status === 'rejected'),
      );
      if (prior)
        return {
          ...candidate,
          status: 'duplicate',
          duplicateOf: prior.attempt,
          reason: 'Already measured. ' + prior.reason,
        };
      if (candidate.parent !== state.incumbent)
        return {
          ...candidate,
          status: 'stale',
          reason: 'Parent superseded before evaluation. No measurement taken.',
        };
      const result = await ctx
        .invoke('evaluator', { candidateRef: candidate.candidateRef })
        .catch((error: Error) => ({ error: error.message }));
      if ('error' in result)
        return { ...candidate, status: 'failed', reason: result.error };
      const choice = await ctx.invoke('selector', {
        incumbentMeasurementRef: state.measurement,
        candidateMeasurementRef: result.measurementRef,
      });
      // A prerequisite can reject a completed measurement without scoring its objective.
      const failed =
        choice.candidateValue === null &&
        (await ctx.facts.get('measurements', result.measurementRef))?.status ===
          'failed';
      if (!failed) {
        state.measured++;
        delete state.stall;
      }
      if (choice.accepted) {
        state.incumbent = choice.selectedCandidateRef;
        state.measurement = choice.measurementRef;
        state.feasible = choice.candidateFeasible;
        wakeAll();
      }
      return {
        ...candidate,
        measurementRef: result.measurementRef,
        decisionRef: choice.decisionRef,
        candidateFeasible: choice.candidateFeasible,
        parentScore: choice.incumbentValue,
        score: choice.candidateValue,
        status: failed ? 'failed' : choice.accepted ? 'accepted' : 'rejected',
        reason: choice.reason,
      };
    }

    async function explore(expert: string, entry: Expert) {
      const { member, last, reassigned } = entry;
      const { focus, model } = member;
      if (model !== 'standard' && model !== 'reasoning')
        throw new Error('Unknown model profile ' + model);
      entry.attempts++;
      entry.reassigned = false;
      const attempt = {
        attempt: ++started,
        expert,
        teamRevision: team.revision,
        model,
        focus,
        parent: state.incumbent,
      };
      function record(trial: Trial) {
        state.trials.push(trial);
        entry.last = trial;
        if (trial.parent !== state.incumbent) return;
        const repeated =
          !reassigned &&
          last?.status === trial.status &&
          last.parent === trial.parent;
        entry.paused =
          trial.status === 'no-change' ||
          (trial.status === 'failed' && (!trial.candidateRef || repeated)) ||
          (trial.status === 'duplicate' && repeated);
      }
      const recent = state.trials.slice(-10);
      const proposal = await ctx
        .invoke(model, {
          parent: attempt.parent,
          goal: goal + '\nExpert ' + expert + ' — ' + focus,
          evidenceRefs: [state.baseline, state.measurement],
          sources: [
            { candidateRef: initial, measurementRef: state.baseline },
            ...recent.flatMap(({ candidateRef, measurementRef }) =>
              candidateRef && measurementRef
                ? [{ candidateRef, measurementRef }]
                : [],
            ),
          ],
          observations: {
            ...attempt,
            incumbentMeasurementRef: state.measurement,
            recent,
            team: team.members,
            inFlight: [...pending.keys()],
            feedback: last ?? null,
          },
          editConstraints: {
            allowedPaths: ['tuning.json'],
            maxChangedFiles: 1,
          },
        })
        .catch((error: Error) => ({ error: error.message }));
      if ('error' in proposal)
        return record({ ...attempt, status: 'failed', reason: proposal.error });
      if (proposal.status === 'no-change')
        return record({
          ...attempt,
          status: 'no-change',
          reason: proposal.rationale,
        });
      if (proposal.status !== 'created')
        throw new Error('Expected a single candidate from ' + expert);
      const { candidateRef, rationale } = proposal;
      queue = queue.then(async () => {
        record(await evaluate({ ...attempt, candidateRef, rationale }));
      });
      await queue;
    }

    function dispatch() {
      // First turns precede reassigned work, then ordinary retries.
      const rank = ({ attempts, reassigned }: Expert) =>
        attempts === 0 ? -1 : reassigned ? 0 : attempts;
      const ordered = [...experts].sort(([, a], [, b]) => rank(a) - rank(b));
      for (const [id, entry] of ordered) {
        const remaining = maxAttempts - started;
        // Reserve one possible measurement per pending call. Skips release it.
        if (
          pending.size >= concurrency ||
          state.measured + pending.size >= sessionLimit ||
          remaining === 0
        )
          break;
        if (pending.has(id) || entry.paused) continue;
        // A fast winner must leave room for peers still working on its old parent.
        const winner =
          entry.last?.status === 'accepted' &&
          entry.last.candidateRef === state.incumbent;
        const reserved = ordered.filter(
          ([peer, other]) =>
            pending.has(peer) &&
            (rank(other) < rank(entry) ||
              (winner && rank(other) === rank(entry))),
        ).length;
        if (remaining <= reserved) continue;
        pending.set(
          id,
          explore(id, entry).then(() => id),
        );
      }
    }

    while (
      !state.stopReason &&
      started < maxAttempts &&
      state.measured < maxTrials
    ) {
      sessionLimit = Math.min(maxTrials, state.measured + reviewInterval);
      await ctx.session.run('explore', async () => {
        wakeAll();
        // Refill a slot as soon as one expert finishes. Never checkpoint a live queue.
        for (;;) {
          dispatch();
          if (!pending.size) break;
          pending.delete(await Promise.race(pending.values()));
        }
        state.sessions++;
        if (state.measured >= maxTrials) state.stopReason = 'max-trials';
        else if (started >= maxAttempts) state.stopReason = 'max-attempts';
        else if (state.measured < sessionLimit) {
          const unchanged = [...experts.values()].every(
            (e) => e.last?.status === 'no-change',
          );
          if (state.stall?.revision === team.revision)
            state.stopReason =
              unchanged && state.stall.unchanged
                ? 'consecutive-no-change'
                : 'no-progress';
          else state.stall = { revision: team.revision, unchanged };
        }
      });
    }

    return {
      status: state.feasible ? 'selected' : 'no-feasible-configuration',
      stopReason:
        state.stopReason ??
        (state.measured >= maxTrials ? 'max-trials' : 'max-attempts'),
      measured: state.measured,
      sessions: state.sessions,
      teamRevision: team.revision,
      members: Object.entries(team.members).map(([id, member]) => ({
        id,
        ...member,
      })),
      baselineCandidateRef: initial,
      baselineMeasurementRef: state.baseline,
      candidateRef: state.incumbent,
      measurementRef: state.measurement,
      candidateFeasible: state.feasible,
      trials: state.trials,
    };
  },
});
