import type {
  PolicyBoundaryCompletedEvent,
  EventPipeline,
} from '../../contracts/runtime/events.js';
import type { BusinessDispatch } from '../policy/executor.js';
import type { PolicyCheckpoints } from '../policy/checkpoint.js';
import type { JsonObject } from '../../contracts/json.js';
import type { RuntimeEvolutionKind } from '../../contracts/runtime-evolution.js';
import type { RuntimeEvolutionActivation } from '../manager/activation.js';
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
  memory?: MemoryConfig;
  reflection?: ReflectionConfig;
  activation: RuntimeEvolutionActivation;
  attempt?: string;
  sourceResources: ReflectionOptions['sourceResources'];
  bindingSchemas: ReflectionOptions['bindingSchemas'];
  checkpoints: PolicyCheckpoints;
  dispatch?: BusinessDispatch;
};

/** Dispatch serial Policy hooks against the current activation and their durable attempts. */
export class RuntimeEvolutionCoordinator {
  readonly memory: MemoryConfig | undefined;
  readonly reflection: ReflectionConfig | undefined;
  private readonly priorRuns = new Map<string, JsonObject[]>();

  constructor(private readonly options: CoordinatorOptions) {
    this.memory = options.memory;
    this.reflection = options.reflection;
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
        if (!matchesBoundary(trigger, boundary)) return;
        const path =
          boundary.iteration === undefined
            ? (boundary.stepPath ?? 'steps')
            : `${boundary.stepPath}/iteration-${boundary.iteration}`;
        const key = `${path}/@${boundary.boundary}/${kind}`;
        const count = await this.options.checkpoints.triggerHit(kind, key);
        if (count % trigger.every !== 0) return;
        const execute = () => this.execute(kind, key, path, count);
        if (this.options.dispatch) await this.options.dispatch.run(execute);
        else await execute();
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
      config: this.memory,
      active: () => activation.memory,
      saveMemory: (memory, id) => activation.saveMemory(memory, id),
    });
  }
}

function matchesBoundary(
  trigger: MemoryConfig['trigger'],
  event: PolicyBoundaryCompletedEvent,
): boolean {
  switch (trigger.on) {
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
