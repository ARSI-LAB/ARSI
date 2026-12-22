import type {
  PolicyBoundaryCompletedEvent,
  EventPipeline,
} from '../../contracts/runtime/events.js';
import type { BusinessDispatch } from '../policy/executor.js';
import type { PolicyCheckpoints } from '../policy/checkpoint.js';
import type { JsonObject } from '../../contracts/json.js';
import type { RuntimeEvolutionKind } from '../../contracts/runtime-evolution.js';
import type { RuntimeEvolutionActivation } from '../manager/activation.js';
import { MemoryHistory } from './memory-history.js';
import { remember } from './memory.js';
import type { RuntimeEvolutionResult } from './records.js';
import { reflect, type ReflectionOptions } from './reflection.js';
import type { CycleOptions } from './runner.js';
import type { MemoryConfig, ReflectionConfig } from './schema.js';

type CoordinatorOptions = Pick<
  CycleOptions,
  | 'context'
  | 'directory'
  | 'getDefinition'
  | 'callId'
  | 'invoke'
  | 'summaryEvidence'
> & {
  diagnose(name: string, error: unknown): void;
  memory?: MemoryConfig;
  constraints?: JsonObject;
  lastStep?: string;
  reflection?: ReflectionConfig;
  activation: RuntimeEvolutionActivation;
  attempt?: string;
  sourceResources: ReflectionOptions['sourceResources'];
  checkpoints: PolicyCheckpoints;
  dispatch?: BusinessDispatch;
};

/** Dispatch serial Policy hooks against the current activation and their durable attempts. */
export class RuntimeEvolutionCoordinator {
  readonly memory: MemoryConfig | undefined;
  readonly reflection: ReflectionConfig | undefined;
  private readonly priorRuns = new Map<string, JsonObject[]>();
  private finalMemoryDone = false;

  constructor(private readonly options: CoordinatorOptions) {
    this.memory = options.memory;
    this.reflection = options.reflection;
  }

  async registerMemory(): Promise<void> {
    if (!this.memory) return;
    try {
      await new MemoryHistory(this.options.context, this.memory).select(
        'register',
      );
    } catch (error) {
      this.options.diagnose('memory.registration', error);
    }
  }

  subscribe(event: EventPipeline): void {
    for (const kind of ['memory', 'reflection'] as const) {
      const config = this[kind];
      if (!config) continue;
      event.on('rsi/policy-boundary-completed', async (boundary) => {
        if (
          boundary.experimentId !== this.options.context.experimentId ||
          boundary.policyScopeId !== 'root'
        )
          return;
        const trigger = config.trigger;
        const completed =
          kind === 'memory' && boundary.boundary === 'policy-completed';
        if (completed && this.finalMemoryDone) return;
        if (
          kind === 'memory' &&
          this.memory &&
          boundary.boundary === 'step-completed'
        ) {
          await this.registerMemory();
        }
        if (!completed && !matchesBoundary(trigger, boundary)) return;
        // Share the final checkpoint across coinciding boundaries, including recovery.
        const final =
          completed ||
          (kind === 'memory' &&
            boundary.stepPath === 'steps/' + this.options.lastStep &&
            (boundary.boundary === 'step-completed' ||
              boundary.finalIteration));
        const path =
          boundary.iteration === undefined
            ? (boundary.stepPath ?? 'steps')
            : `${boundary.stepPath}/iteration-${boundary.iteration}`;
        const key = final
          ? 'steps/@policy-completed/memory'
          : `${path}/@${boundary.boundary}/${kind}`;
        const count = await this.options.checkpoints.triggerHit(kind, key);
        if (!final && count % trigger.every !== 0) return;
        const execute = () => this.execute(kind, key, path);
        if (this.options.dispatch) await this.options.dispatch.run(execute);
        else await execute();
        if (final) this.finalMemoryDone = true;
      });
    }
  }

  async restore(): Promise<void> {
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
  }

  async execute(
    kind: RuntimeEvolutionKind,
    stepPath: string,
    triggerPath: string,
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
      priorAttempts: this.priorRuns.get(stepPath),
      context,
      directory,
      invoke,
      callId,
      getDefinition,
      summaryEvidence: this.options.summaryEvidence,
      bindings: activation.bindings,
      revisionRefs: activation.revisionRefs,
    };
    if (kind === 'reflection' && this.reflection)
      return reflect({
        ...common,
        config: this.reflection,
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
      config: this.memory,
      trigger: stepPath.includes('/@policy-completed/')
        ? 'experiment-end'
        : this.memory.trigger.on === 'after-step'
          ? 'after-step'
          : 'loop',
      constraints: this.options.constraints,
    });
  }
}

function matchesBoundary(
  trigger: MemoryConfig['trigger'],
  event: PolicyBoundaryCompletedEvent,
): boolean {
  switch (trigger.on) {
    case 'after-step':
      return (
        event.boundary === 'step-completed' && event.stepId === trigger.step
      );
    case 'loop-end':
      return event.boundary === 'loop-completed';
    case 'experiment-end':
      return event.boundary === 'policy-completed';
    case 'loop-iteration':
      return event.hasTopLevelLoop
        ? event.boundary === 'iteration-completed'
        : event.boundary === 'policy-completed';
  }
}
