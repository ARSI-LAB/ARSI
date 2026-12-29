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

import type { WatchdogConfig } from '../../contracts/recipe.js';
import type {
  PolicyBoundaryCompletedEvent,
  EventPipeline,
} from '../../contracts/runtime/events.js';
import type { BusinessDispatch } from '../policy/executor.js';
import type { PolicyCheckpoints } from '../policy/checkpoint.js';
import type { JsonObject } from '../../contracts/json.js';
import type { RuntimeEvolutionKind } from '../../contracts/runtime-evolution.js';
import type { RuntimeEvolutionActivation } from './activation.js';
import type { Recipe } from '../loaders/recipe.js';
import type { ManagedEvents } from '../services/events.js';
import { projectSessions } from './session-history.js';
import { pinMemory } from './global-reader.js';
import { memoryConstraints, pullOnStartup, remember } from './memory.js';
import { string, object } from '../../shared/json.js';
import { policyBody } from '../policy/continuation.js';
import { StrategyEvolution, triggerSnapshot } from './strategy.js';
import type { RuntimeEvolutionResult } from './records.js';
import {
  reflect,
  restoreRevisionResources,
  type ReflectionOptions,
} from './reflection.js';
import type { CycleOptions } from './runner.js';
import type { MemoryConfig, ReflectionConfig } from './schema.js';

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
  diagnose(name: string, error: unknown): void;
  recipe: Recipe;
  plugins?: ReflectionOptions['plugins'];
  installPlugins?: ReflectionOptions['installPlugins'];
  checkDelivery?: ReflectionOptions['checkDelivery'];
  activation: RuntimeEvolutionActivation;
  attempt?: string;
  sourceResources: ReflectionOptions['sourceResources'];
  bindingSchemas: ReflectionOptions['bindingSchemas'];
  checkpoints: PolicyCheckpoints;
  dispatch?: BusinessDispatch;
};

/** Dispatch serial Policy hooks against the current activation and their durable attempts. */
export class RuntimeEvolutionCoordinator {
  readonly strategy?: StrategyEvolution;
  readonly memory: MemoryConfig | undefined;
  readonly reflection: ReflectionConfig | undefined;
  private readonly priorRuns = new Map<string, JsonObject[]>();
  private finalMemoryDone = false;

  constructor(private readonly options: CoordinatorOptions) {
    this.memory = options.recipe.memory;
    this.reflection = options.recipe.reflection;
    if (
      !options.recipe.policy.strategy &&
      this.reflection &&
      (this.reflection.strategy ||
        this.reflection.plugins ||
        (this.reflection.plugin === 'reflection.agent' &&
          Object.keys(this.reflection.targets).length))
    )
      this.strategy = new StrategyEvolution(
        options.recipe.policy,
        { memory: this.memory, reflection: this.reflection },
        this.reflection.strategy ?? {},
      );
  }

  async start(events: ManagedEvents, continuing: boolean): Promise<void> {
    if (continuing) await this.restore();
    if (!this.memory && !this.reflection) return;
    const scope = events.prepare('_evolutionBoundaries');
    this.subscribe(scope.event);
    events.activate(scope);
    if (this.memory)
      await pullOnStartup(
        this.options.context,
        this.memory,
        this.options.diagnose,
      );
    if (this.memory) await pinMemory(this.options.context, this.memory);
  }

  async recordSessions(state = 'open'): Promise<void> {
    if (!this.memory) return;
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

  private subscribe(event: EventPipeline): void {
    for (const kind of ['memory', 'reflection'] as const) {
      if (kind === 'reflection' && this.options.recipe.policy.strategy)
        continue;
      const config = this[kind];
      if (!config) continue;
      event.on('rsi/policy-boundary-completed', async (boundary) => {
        if (
          boundary.experimentId !== this.options.context.experimentId ||
          boundary.policyScopeId !== 'root'
        )
          return;
        const trigger = this.strategy?.trigger(kind) ?? config.trigger;
        const completed =
          kind === 'memory' && boundary.boundary === 'policy-completed';
        if (completed && this.finalMemoryDone) return;
        if (
          kind === 'memory' &&
          this.memory &&
          (boundary.boundary === 'step-completed' ||
            boundary.boundary === 'session-completed')
        ) {
          await this.recordSessions();
        }
        if (kind === 'memory' && this.memory?.dreaming === false) return;
        const match =
          this.options.recipe.policy.isTypescript && trigger.on === 'loop'
            ? boundary.boundary === 'step-completed'
            : matchesBoundary(trigger, boundary);
        if (!completed && !match) return;
        // Share the final checkpoint across coinciding boundaries, including recovery.
        const final =
          completed ||
          (kind === 'memory' &&
            !this.options.recipe.policy.isTypescript &&
            boundary.stepPath ===
              'steps/' + this.options.recipe.policy.steps.at(-1)?.id &&
            (boundary.boundary === 'step-completed' ||
              boundary.finalIteration));
        const path =
          boundary.iteration === undefined
            ? (boundary.stepPath ?? 'steps')
            : `${boundary.stepPath}/iteration-${boundary.iteration}`;
        const key = final
          ? 'steps/@policy-completed/memory'
          : `${path}/@${boundary.boundary}/${kind}`;
        const count = await this.options.checkpoints.triggerHit(
          kind,
          key,
          this.strategy?.generation(kind),
        );
        if (!final && count % trigger.every !== 0) return;
        const execute = () => this.execute(kind, key, path, count);
        if (this.options.dispatch) await this.options.dispatch.run(execute);
        else await execute();
        if (final) this.finalMemoryDone = true;
      });
    }
  }

  private async restore(): Promise<void> {
    const { context, activation } = this.options;
    const records = context.facts.scan
      ? context.facts.scan('evolution-runs')
      : await context.facts.list('evolution-runs');
    for await (const record of records) {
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
    await activation.restore();
    if (this.reflection)
      await restoreRevisionResources(
        this.options,
        activation.revisionRefs,
        activation.bindings,
      );
    if (this.strategy) {
      const seen = new Set<string>();
      let ref = activation.reflectionRevisionRef;
      while (ref) {
        if (seen.has(ref)) throw new Error('Cyclic Policy activation history');
        seen.add(ref);
        const revision = await context.facts.read('revisions', ref);
        if (
          revision.experimentId !== context.experimentId ||
          revision.ref !== ref
        )
          throw new Error('Invalid Policy activation owner');
        if (revision.kind === 'generated') {
          if (ref === activation.reflectionRevisionRef && revision.transition)
            await this.options.installPlugins?.(
              object(object(revision.transition).plugins ?? {}),
            );
          if (!revision.repairId) this.strategy.restore(revision);
        }
        ref = revision.parentRef === null ? null : string(revision.parentRef);
      }
    }
  }

  async repair(
    incident: JsonObject,
    call: JsonObject,
    trust: string,
    mode: WatchdogConfig['mode'] | false,
  ): Promise<JsonObject> {
    const { repairFailedCall } = await import('./plugin-repair.js');
    return repairFailedCall(this.options, incident, call, trust, mode);
  }

  async execute(
    kind: RuntimeEvolutionKind,
    stepPath: string,
    triggerPath: string,
    triggerCount: number,
  ): Promise<RuntimeEvolutionResult> {
    const {
      context,
      activation,
      attempt,
      invoke,
      callId,
      directory,
      getDefinition,
      sourceResources,
    } = this.options;
    const common = {
      invocation: {
        policyScopeId: 'root',
        stepPath,
        triggerPath,
        ...(attempt ? { attempt } : {}),
      },
      triggerCount,
      evidenceTime: this.options.evidenceTime,
      priorAttempts: this.priorRuns.get(stepPath),
      context,
      directory,
      invoke,
      callId,
      getDefinition,
      summaryEvidence: this.options.summaryEvidence,
      dataset: this.options.dataset,
      bindings: activation.bindings,
      revisionRefs: activation.revisionRefs,
    };
    if (kind === 'reflection' && this.reflection)
      return reflect({
        ...common,
        config: {
          ...this.reflection,
          trigger:
            this.strategy?.trigger('reflection') ?? this.reflection.trigger,
        },
        strategy: this.strategy,
        plugins: this.options.plugins,
        installPlugins: this.options.installPlugins,
        activeRevision: activation.reflectionRevisionRef,
        checkDelivery: this.options.checkDelivery,
        initialStrategy: () =>
          this.strategy?.snapshot ?? {
            body: policyBody(this.options.recipe.policy),
            triggers: triggerSnapshot(this.memory, this.reflection),
          },
        bindingSchemas: this.options.bindingSchemas,
        sourceResources,
        reflectionRevisionRef: activation.reflectionRevisionRef,
        initialize: (parents, head) => activation.initialize(parents, head),
        save: (changes, revisions, id, head, assertScope) =>
          activation.saveRevisions(changes, revisions, id, head, assertScope),
      });
    if (kind !== 'memory' || !this.memory)
      throw new Error('Unknown runtime evolution module ' + kind);
    return remember({
      ...common,
      config: {
        ...this.memory,
        trigger: this.strategy?.trigger('memory') ?? this.memory.trigger,
      },
      trigger: stepPath.includes('/@policy-completed/')
        ? 'policy-completed'
        : this.options.recipe.policy.strategy
          ? 'session-completed'
          : (this.strategy?.trigger('memory') ?? this.memory.trigger).on ===
              'after-step'
            ? 'after-step'
            : 'loop',
      constraints: memoryConstraints(this.options.recipe),
    });
  }
}

function matchesBoundary(
  trigger: MemoryConfig['trigger'],
  event: PolicyBoundaryCompletedEvent,
): boolean {
  switch (trigger.on) {
    case 'session-completed':
      return event.boundary === 'session-completed';
    case 'policy-completed':
      return event.boundary === 'policy-completed';
    case 'before-step':
      return (
        event.boundary === 'step-starting' && event.stepId === trigger.step
      );
    case 'after-step':
      return (
        event.boundary === 'step-completed' && event.stepId === trigger.step
      );
    case 'loop':
      return event.hasTopLevelLoop
        ? event.boundary === 'iteration-completed'
        : event.boundary === 'policy-completed';
  }
}
