import type {} from './context.js';

export interface BudgetScope {
  id: string;
  signal: AbortSignal;
  limits: {
    modelCalls?: number;
    elapsedWallMs?: number;
    evidenceBytes?: number;
  };
}
export interface PolicyIteration {
  readonly loopPath: string;
  readonly index: number;
}

interface PolicyLocation {
  readonly stepPath: string;
  readonly iterations: readonly PolicyIteration[];
}

declare module './context.js' {
  interface RuntimeContext {
    experimentId: string;
    scope?: BudgetScope;
    policyLocation?: PolicyLocation;
    modelUsageComponent?: string;
    callId: string;
    bindingId: string;
    idempotencyKey: string;
    directory: string;
    signal: AbortSignal;
    cleanup: AbortSignal;
  }
}
