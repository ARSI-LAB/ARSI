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

import type { JsonObject } from '../../contracts/json.js';
import { digest } from '../../shared/json.js';
import type { BusinessDispatch } from '../policy/executor.js';
import type { PolicyCheckpoints } from '../policy/checkpoint.js';
import type {
  StrategyHead,
  StrategySnapshot,
} from '../policy/strategy-head.js';
import type { Coordination } from '../policy/strategy-runner.js';
import type { RuntimeEvolutionActivation } from './activation.js';
import type { Recipe } from '../loaders/recipe.js';
import type { ManagedEvents } from '../services/events.js';
import { projectSessions } from './session-history.js';
import { pinMemory } from './global-reader.js';
import { memoryConstraints, pullOnStartup, remember } from './memory.js';
import { reflect } from './reflection.js';
import type { CycleOptions } from './runner.js';
import type { StrategyRevisions } from './strategy-revisions.js';

export type CoordinatorOptions = Pick<
  CycleOptions,
  | 'evidenceTime'
  | 'context'
  | 'directory'
  | 'getDefinition'
  | 'callId'
  | 'invoke'
  | 'summaryEvidence'
  | 'dataset'
> & {
  remainingOperations(): number;
  diagnose(name: string, error: unknown): void;
  recipe: Recipe;
  activation: RuntimeEvolutionActivation;
  attempt?: string;
  checkpoints: PolicyCheckpoints;
  dispatch?: BusinessDispatch;
};

export class RuntimeEvolutionCoordinator {
  private readonly priorRuns = new Map<string, JsonObject[]>();
  constructor(private readonly options: CoordinatorOptions) {}
  private cycle(stepPath: string, triggerPath: string, triggerCount: number) {
    const {
      activation,
      attempt,
      context,
      directory,
      invoke,
      callId,
      getDefinition,
      summaryEvidence,
      dataset,
      evidenceTime,
    } = this.options;
    return {
      invocation: {
        policyScopeId: 'root',
        stepPath,
        triggerPath,
        ...(attempt ? { attempt } : {}),
      },
      priorAttempts: this.priorRuns.get(stepPath),
      remainingOperations: this.options.remainingOperations(),
      triggerCount,
      context,
      directory,
      invoke,
      callId,
      getDefinition,
      summaryEvidence,
      dataset,
      evidenceTime,
      bindings: activation.bindings,
    };
  }
  async start(events: ManagedEvents, continuing: boolean): Promise<void> {
    const {
      context,
      recipe: { memory },
      dispatch,
      diagnose,
    } = this.options;
    if (continuing) {
      for (const record of await context.facts.list('evolution-runs')) {
        if (
          record.experimentId !== context.experimentId ||
          record.policyScopeId !== 'root' ||
          typeof record.stepPath !== 'string'
        )
          continue;
        const prior = this.priorRuns.get(record.stepPath) ?? [];
        prior.push(record);
        this.priorRuns.set(record.stepPath, prior);
      }
    }
    if (!memory) return;
    const scope = events.prepare('_memoryBoundaries');
    scope.event.on('rsi/policy-boundary-completed', async (boundary) => {
      if (
        boundary.experimentId !== context.experimentId ||
        boundary.policyScopeId !== 'root'
      )
        return;
      const final = boundary.boundary === 'policy-completed';
      if (boundary.boundary === 'session-completed')
        await this.recordSessions();
      if (
        memory.dreaming === false ||
        (!final && boundary.boundary !== memory.trigger.on)
      )
        return;
      const path = boundary.stepPath ?? 'policy';
      const step = final
        ? 'steps/@policy-completed/memory'
        : path + '/@session-completed/memory';
      const count = final ? 1 : boundary.completedSessions;
      if (!final && count % memory.trigger.every !== 0) return;
      const execute = () =>
        remember({
          ...this.cycle(step, path, count),
          config: memory,
          trigger: final ? 'policy-completed' : 'session-completed',
          constraints: memoryConstraints(this.options.recipe),
        });
      if (dispatch) await dispatch.run(execute);
      else await execute();
    });
    events.activate(scope);
    await pullOnStartup(context, memory, diagnose);
    await pinMemory(context, memory);
  }
  async recordSessions(state = 'open'): Promise<void> {
    if (!this.options.recipe.memory) return;
    const { context } = this.options;
    try {
      await projectSessions(
        context.dataDirectory,
        context.experimentId,
        context.facts,
        state,
      );
    } catch (error) {
      this.options.diagnose('memory.sessions', error);
    }
  }
  async coordinate(
    kind: Coordination,
    snapshot: StrategySnapshot,
    head: StrategyHead,
    revisions: StrategyRevisions,
    delivered: readonly string[],
  ): Promise<void> {
    const {
      recipe: { reflection },
      checkpoints,
      dispatch,
    } = this.options;
    if (
      !reflection ||
      head.pending ||
      kind === 'policy-completed' ||
      delivered.length < 2
    )
      return;
    if (
      reflection.trigger.on !== 'coordination' &&
      kind !== 'session-completed'
    )
      return;
    const key =
      'strategy/' +
      digest({
        revision: snapshot.revision,
        last: delivered.at(-1),
        completed: snapshot.completed,
      });
    const count =
      reflection.trigger.on === 'coordination'
        ? await checkpoints.triggerHit('reflection', key)
        : snapshot.completed;
    if (count % reflection.trigger.every !== 0) return;
    const step = key + '/@reflection';
    if (this.priorRuns.get(step)?.some((row) => row.finishedAt)) return;
    const execute = () =>
      reflect(
        {
          ...this.cycle(step, kind, count),
          config: reflection,
          activeRevision: snapshot.revision,
        },
        head,
        revisions,
        snapshot,
      );
    if (dispatch) await dispatch.run(execute);
    else await execute();
    this.priorRuns.set(step, [{ finishedAt: true }]);
  }
}
