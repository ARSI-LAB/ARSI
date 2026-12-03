import type {
  FactStore,
  JsonObject,
  JsonValue,
  PolicyIteration,
  RuntimeContext,
} from '../../contracts/index.js';
import { object } from '../../shared/json.js';
import {
  policyIterationPath,
  type TokenBudgetProgress,
  type TokenUsageAmount,
} from '../../shared/task-progress.js';

export class ExperimentBudgetExceeded extends Error {
  override readonly name = 'ExperimentBudgetExceeded';

  constructor(readonly metric: string) {
    super(
      metric === 'elapsedWallMs'
        ? 'Experiment wall-time budget exceeded'
        : `Budget exceeded: ${metric}`,
    );
  }
}

type ComponentTokens = Record<string, TokenUsageAmount>;

type TokenUsage = {
  unreportedRequests: number;
  components: ComponentTokens;
  rounds: Record<string, ComponentTokens>;
  stages: Record<string, ComponentTokens>;
};

interface BudgetSnapshot {
  usage: Record<string, number>;
  scopes: Record<string, Record<string, number>>;
  tokenUsage?: TokenUsage;
}

function tokenCount(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error(`${label}: expected a nonnegative safe integer`);
  return value;
}

function counts(
  value: JsonObject,
  label: string,
  integerCounts = false,
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [metric, count] of Object.entries(value)) {
    const field = `${label}.${metric}`;
    if (integerCounts || metric === 'totalTokens') {
      result[metric] = tokenCount(count, field);
    } else {
      if (typeof count !== 'number' || !Number.isFinite(count) || count < 0)
        throw new Error(`${field}: expected a nonnegative finite number`);
      result[metric] = count;
    }
  }
  return result;
}

function restoreComponents(value: JsonValue, label: string): ComponentTokens {
  return Object.fromEntries(
    Object.entries(object(value, label)).map(([name, amount]) => {
      const component = `${label}.${name}`;
      const restored = counts(object(amount, component), component, true);
      return [
        name,
        {
          totalTokens: restored.totalTokens ?? 0,
          unreportedRequests: restored.unreportedRequests ?? 0,
        },
      ];
    }),
  );
}

function restoreGroups(
  value: JsonValue,
  label: string,
): Record<string, ComponentTokens> {
  return Object.fromEntries(
    Object.entries(object(value, label)).map(([name, components]) => [
      name,
      restoreComponents(components, `${label}.${name}`),
    ]),
  );
}

function addTokenUsage(
  previous: TokenUsageAmount | undefined,
  amount: number | undefined,
  label: string,
): TokenUsageAmount {
  return {
    totalTokens: tokenCount(
      (previous?.totalTokens ?? 0) + (amount ?? 0),
      `${label}.totalTokens`,
    ),
    unreportedRequests: tokenCount(
      (previous?.unreportedRequests ?? 0) + (amount === undefined ? 1 : 0),
      `${label}.unreportedRequests`,
    ),
  };
}

function addComponentTokens(
  components: ComponentTokens,
  name: string,
  amount?: number,
): ComponentTokens {
  return {
    ...components,
    [name]: addTokenUsage(components[name], amount, `Token usage for ${name}`),
  };
}

/** Serializes charges and owns the persisted experiment and runtime evolution counters. */
export class BudgetLedger {
  private snapshot: BudgetSnapshot = { usage: {}, scopes: {} };
  private pending = Promise.resolve();
  constructor(
    private readonly id: string,
    private readonly facts: FactStore,
    private readonly limits: Record<string, number>,
    private readonly fail: (error: unknown) => void,
  ) {}

  get usage(): Record<string, number> {
    return { ...this.snapshot.usage };
  }

  get tokenUsage(): Readonly<TokenUsage> | undefined {
    return this.snapshot.tokenUsage;
  }

  tokenProgress(iteration?: PolicyIteration): TokenBudgetProgress | undefined {
    const tokens = this.tokenUsage;
    const limit = this.limits.totalTokens;
    if (tokens === undefined && limit === undefined) return undefined;
    return {
      totalTokens: this.snapshot.usage.totalTokens ?? 0,
      unreportedRequests: tokens?.unreportedRequests ?? 0,
      ...(limit === undefined ? {} : { limit }),
      components: tokens?.components ?? {},
      ...(iteration === undefined
        ? {}
        : {
            round: {
              iteration,
              components: tokens?.rounds[policyIterationPath(iteration)] ?? {},
            },
          }),
    };
  }

  restore(saved: JsonObject): void {
    const { scopes = {}, tokenUsage, ...usage } = saved;
    const snapshot: BudgetSnapshot = {
      usage: counts(usage, 'Budget'),
      scopes: Object.fromEntries(
        Object.entries(object(scopes, 'Budget.scopes')).map(([id, value]) => {
          const label = `Budget.scopes.${id}`;
          return [id, counts(object(value, label), label)];
        }),
      ),
    };
    if (tokenUsage !== undefined) {
      const label = 'Budget.tokenUsage';
      const {
        components = {},
        rounds = {},
        stages = {},
        ...countsOnly
      } = object(tokenUsage, label);
      snapshot.tokenUsage = {
        unreportedRequests:
          counts(countsOnly, label, true).unreportedRequests ?? 0,
        components: restoreComponents(components, `${label}.components`),
        rounds: restoreGroups(rounds, `${label}.rounds`),
        stages: restoreGroups(stages, `${label}.stages`),
      };
    }
    this.snapshot = snapshot;
  }

  private queue(write: () => Promise<void>): Promise<void> {
    const job = this.pending.then(write);
    this.pending = job.catch(() => {});
    return job;
  }

  private exceeded(metric: string): never {
    const error = new ExperimentBudgetExceeded(metric);
    this.fail(error);
    throw error;
  }

  private async persist(snapshot: BudgetSnapshot): Promise<void> {
    try {
      await this.facts.write('budgets', this.id, {
        ...snapshot.usage,
        scopes: snapshot.scopes,
        ...(snapshot.tokenUsage === undefined
          ? {}
          : { tokenUsage: snapshot.tokenUsage }),
      });
    } catch (error) {
      this.fail(error);
      throw error;
    }
    this.snapshot = snapshot;
  }

  async charge(
    metric: string,
    amount: number,
    context: RuntimeContext,
  ): Promise<void> {
    if (
      !Number.isFinite(amount) ||
      amount < 0 ||
      (metric === 'totalTokens' && !Number.isSafeInteger(amount))
    )
      throw new Error('Invalid budget charge');
    await this.queue(async () => {
      if (metric === 'modelCalls') {
        context.scope?.signal.throwIfAborted();
        const tokenLimit = this.limits.totalTokens;
        if (
          tokenLimit !== undefined &&
          (this.snapshot.usage.totalTokens ?? 0) >= tokenLimit
        )
          this.exceeded('totalTokens');
      }
      const next = (this.snapshot.usage[metric] ?? 0) + amount;
      if (metric === 'totalTokens') tokenCount(next, 'Budget.totalTokens');
      const limit = this.limits[metric];
      if (limit !== undefined && next > limit) this.exceeded(metric);
      const staged: BudgetSnapshot = {
        ...this.snapshot,
        usage: { ...this.snapshot.usage, [metric]: next },
        scopes: { ...this.snapshot.scopes },
      };
      const scope = context.scope;
      if (scope) {
        const state = this.snapshot.scopes[scope.id] ?? {};
        const count = (state[metric] ?? 0) + amount;
        if (metric === 'totalTokens')
          tokenCount(count, `Budget.scopes.${scope.id}.totalTokens`);
        if (
          metric === 'modelCalls' &&
          scope.limits.modelCalls !== undefined &&
          count > scope.limits.modelCalls
        )
          throw new Error('Runtime evolution modelCalls budget exceeded');
        staged.scopes[scope.id] = { ...state, [metric]: count };
      }
      await this.persist(staged);
    });
  }

  /** Persist actual usage even if an admitted request spends the remaining allowance. */
  async recordModelTokens(
    amount: number | undefined,
    context: RuntimeContext,
  ): Promise<void> {
    if (amount !== undefined) tokenCount(amount, 'Invalid model token usage');
    const component = context.modelUsageComponent ?? context.bindingId;
    const iterations = context.policyLocation?.iterations ?? [];
    const stage = context.policyLocation?.stepPath ?? context.bindingId;
    await this.queue(async () => {
      const previous = this.tokenUsage;
      const { totalTokens, unreportedRequests } = addTokenUsage(
        {
          totalTokens: this.snapshot.usage.totalTokens ?? 0,
          unreportedRequests: previous?.unreportedRequests ?? 0,
        },
        amount,
        'Budget',
      );
      const rounds = { ...previous?.rounds };
      const stages = { ...previous?.stages };
      for (const iteration of iterations) {
        const path = policyIterationPath(iteration);
        rounds[path] = addComponentTokens(
          rounds[path] ?? {},
          component,
          amount,
        );
      }
      if (iterations.length === 0)
        stages[stage] = addComponentTokens(
          stages[stage] ?? {},
          component,
          amount,
        );
      await this.persist({
        ...this.snapshot,
        usage: { ...this.snapshot.usage, totalTokens },
        tokenUsage: {
          components: addComponentTokens(
            previous?.components ?? {},
            component,
            amount,
          ),
          rounds,
          stages,
          unreportedRequests,
        },
      });
    });
  }
}
