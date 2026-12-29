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

import type { Context, Events } from '@deepseek-ai/cordis';
import type { DoctorContext, DoctorRule } from '../doctor.js';
import type { JsonObject } from '../json.js';
import type { AgentObservation } from '../models/agent-record.js';
import type { AgentInput } from '../plugin-types/agent.js';
import type { RuntimeContext } from './context.js';
import type { FactStore } from './services.js';

/** Native Cordis publishing, including explicit dispatch `this` and filtering. */
export type EventPublisher = Pick<
  Context,
  'emit' | 'parallel' | 'serial' | 'bail' | 'waterfall'
>;

/** Instance-owned subscriptions; publishing keeps the native Cordis overloads. */
type EventHandler<Name extends keyof Events, C extends JsonObject> = {
  [Key in keyof Events]: (
    this: ThisParameterType<Events[Key]>,
    ...args: [
      ...Parameters<(Events & OperationEventMap<C>)[Key]>,
      RuntimeContext,
    ]
  ) => ReturnType<Events[Key]>;
}[Name];

export interface EventPipeline<C extends JsonObject = JsonObject>
  extends EventPublisher {
  on<Name extends keyof Events>(
    name: Name,
    handler: EventHandler<NoInfer<Name>, C>,
  ): () => boolean;
}

export interface ExperimentEventInfo {
  readonly experimentId: string;
  readonly recipeId: string;
  readonly policyId: string;
  readonly resumed: boolean;
}
export interface ExperimentFinishedEvent {
  readonly experimentId: string;
  readonly recipeId: string;
  readonly status: 'succeeded' | 'degraded' | 'failed' | 'cancelled';
}
export interface CallEventInfo {
  readonly experimentId: string;
  readonly callId: string;
  readonly bindingId: string;
  readonly parentCallId: string;
  readonly path: string;
  readonly bindingRef: string;
  readonly revisionRef: string | null;
}
export interface BeforeCallEvent extends CallEventInfo {
  readonly status: 'running';
}
export type CallDecision =
  | { kind: 'proceed'; metadata?: JsonObject }
  | { kind: 'reject'; reason: string };
export interface BeforeAgentInvokeEvent {
  readonly experimentId: string;
  readonly callerBindingId: string;
  readonly callerDirectory: string;
  readonly agentRef: string;
  /** Deeply frozen snapshot of the request passed to invokeAgent. */
  readonly input: Readonly<AgentInput>;
}
export type BeforeAgentInvokeResult =
  | { kind: 'proceed'; input: AgentInput; metadata?: JsonObject }
  | { kind: 'reject'; reason: string };
export interface CallSucceededEvent extends CallEventInfo {
  readonly status: 'succeeded';
  readonly measurementRef?: string;
}
export interface CallFailedEvent extends CallEventInfo {
  readonly status: 'failed';
}
export interface CallCancelledEvent extends CallEventInfo {
  readonly status: 'cancelled';
}
export interface CallUnknownEvent extends CallEventInfo {
  readonly status: 'unknown';
}
export interface PolicyEventInfo {
  readonly experimentId: string;
  readonly policyId: string;
  readonly policyScopeId: string;
  readonly checkpointRef: string;
}
export interface PolicyStartedEvent extends PolicyEventInfo {
  readonly resumed: boolean;
}
export interface PolicyStepCompletedEvent extends PolicyEventInfo {
  readonly stepPath: string;
}
export interface PolicyBoundaryCompletedEvent extends PolicyEventInfo {
  readonly boundary:
    | 'session-completed'
    | 'iteration-completed'
    | 'loop-completed'
    | 'step-starting'
    | 'step-completed'
    | 'policy-completed';
  readonly iteration?: number;
  readonly finalIteration?: boolean;
  readonly stepId?: string;
  readonly stepPath?: string;
  readonly hasTopLevelLoop: boolean;
}
export interface CandidateRecordedEvent {
  readonly experimentId: string;
  readonly callId: string;
  readonly bindingId: string;
  readonly candidateRef: string;
  readonly parentRef: string | null;
}
export interface MeasurementRecordedEvent {
  readonly experimentId: string;
  readonly callId: string;
  readonly bindingId: string;
  readonly measurementRef: string;
}
export interface RevisionActivatedEvent {
  readonly experimentId: string;
  readonly activationId: string;
  readonly bindingIds: readonly string[];
  readonly revisionRefs: Readonly<Record<string, string>>;
  readonly policyRevisionRef?: string;
}
export interface MemoryConsolidatedEvent {
  readonly experimentId: string;
  readonly evolutionId: string;
  readonly library: string;
  readonly sourceSnapshot: string;
  readonly taskCount: number;
  readonly findingCount: number;
  readonly globalMemoryVersion: string | null;
}

declare module '@deepseek-ai/cordis' {
  interface Events extends OperationEventMap {
    /** Optional call-local telemetry consumed by the Agent execution owner. */
    'rsi/agent-observation'(observation: AgentObservation): void;
    /** @mode serial Prepare before initialization; an error prevents execution. */
    'rsi/before-experiment'(
      event: ExperimentEventInfo,
    ): undefined | Promise<undefined>;
    /** @mode emit Notify a saved running record; errors are diagnostics. */
    'rsi/experiment-started'(event: ExperimentEventInfo): void;
    /** @mode parallel Finish after terminal persistence; errors are diagnostics. */
    'rsi/experiment-finished'(
      event: ExperimentFinishedEvent,
    ): void | Promise<void>;
    /** @mode waterfall Decide admission; Manager consumes the final result. */
    'rsi/before-call'(
      event: BeforeCallEvent,
      next: () => Promise<CallDecision>,
    ): Promise<CallDecision>;
    /** @mode waterfall Prepare the Agent request before project validation and call identity. */
    'rsi/before-agent-invoke'(
      event: BeforeAgentInvokeEvent,
      next: () => Promise<BeforeAgentInvokeResult>,
    ): Promise<BeforeAgentInvokeResult>;
    /** @mode parallel Await processing; failures do not rewrite the saved receipt. */
    'rsi/call-succeeded'(event: CallSucceededEvent): void | Promise<void>;
    /** @mode parallel Preserve the original failure on notification errors. */
    'rsi/call-failed'(event: CallFailedEvent): void | Promise<void>;
    /** @mode parallel Preserve cancellation on notification errors. */
    'rsi/call-cancelled'(event: CallCancelledEvent): void | Promise<void>;
    /** @mode parallel Preserve unknown side effects; do not retry automatically. */
    'rsi/call-unknown'(event: CallUnknownEvent): void | Promise<void>;
    /** @mode serial Prepare after identity validation and before init. */
    'rsi/policy-started'(
      event: PolicyStartedEvent,
    ): undefined | Promise<undefined>;
    /** @mode emit Notify a saved step; errors are diagnostics. */
    'rsi/policy-step-completed'(event: PolicyStepCompletedEvent): void;
    /** @mode serial Await extensions after checkpoint and revision activation. */
    'rsi/policy-boundary-completed'(
      event: PolicyBoundaryCompletedEvent,
    ): undefined | Promise<undefined>;
    /** @mode emit Notify validated output; errors are diagnostics. */
    'rsi/policy-completed'(event: PolicyEventInfo): void;
    /** @mode emit Notify a saved candidate; errors are diagnostics. */
    'rsi/candidate-recorded'(event: CandidateRecordedEvent): void;
    /** @mode emit Notify a saved measurement; errors are diagnostics. */
    'rsi/measurement-recorded'(event: MeasurementRecordedEvent): void;
    /** @mode emit Notify committed activation; errors do not roll it back. */
    'rsi/revision-activated'(event: RevisionActivatedEvent): void;
    /** @mode emit Report committed per-call results, including partial batches. */
    'rsi/memory-consolidated'(event: MemoryConsolidatedEvent): void;
  }
}

// Binding-specific requests subscribed to in create(config, ctx)

/** The framework awaits one reply from the handler for each addressed binding. */
export interface OperationEventMap<C extends JsonObject = JsonObject> {
  'rsi/doctor'(context: DoctorContext<C>): DoctorRule[] | Promise<DoctorRule[]>;
  /** Preview or release resources for a binding on an explicit cleanup request. */
  'rsi/cleanup'(
    context: CleanupContext,
  ): CleanupResult[] | Promise<CleanupResult[]>;
}

/** A binding from a saved Recipe. Its plugin instance may never have started. */
export interface CleanupContext {
  readonly experimentId: string;
  readonly bindingId: string;
  readonly pluginId: string;
  readonly dryRun: boolean;
  readonly dataDirectory: string;
  readonly facts: FactStore;
  readonly signal: AbortSignal;
}

/** Return one result per resource or receipt, and an empty array when none remain. */
export interface CleanupResult {
  key: string;
  status: 'complete' | 'preview' | 'pending';
  report?: JsonObject;
  error?: string;
}
