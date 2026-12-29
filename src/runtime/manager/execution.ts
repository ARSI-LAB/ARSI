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

import { randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { join } from 'node:path';
import type {
  AgentInput,
  Binding,
  JsonObject,
  JsonValue,
  RuntimeContext,
} from '../../contracts/index.js';
import { agentContract } from '../../contracts/plugin-types/agent.js';
import { agentExecutionTimeoutMs } from '../../shared/agent-deadline.js';
import { parseConfig } from '../../shared/schema.js';
import type { BusinessDispatch } from '../policy/executor.js';
import type { Registry } from '../registry/index.js';
import { agentProcessLauncher } from '../services/agent-execution/process.js';
import {
  ManagedEvents,
  type ManagedEventsOptions,
} from '../services/events.js';
import type { ExperimentRecords } from '../storage/experiment-records.js';
import type { BudgetLedger } from './budget.js';
import {
  createCallExecutor,
  type CallExecutor,
  type CallExecutorOptions,
} from './calls.js';
import { ExperimentFacts } from './facts.js';
import { Instances } from './instances.js';
import { createAgentInvoker, type AgentPreparation } from './invoke-agent.js';

/** Stop waiting at the caller's deadline. The owner still drains the underlying job. */
export async function waitForExecution<T>(
  job: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  let listener: Disposable | undefined;
  try {
    return await Promise.race([
      job,
      new Promise<never>((_resolve, reject) => {
        listener = addAbortListener(signal, () => reject(signal.reason));
      }),
    ]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

interface ExecutionOptions {
  base: RuntimeContext;
  records: ExperimentRecords;
  registry: Registry;
  budget: BudgetLedger;
  readonly signal: AbortSignal;
  runDetached?: ManagedEventsOptions['runDetached'];
  diagnose(event: string, error: unknown, details?: JsonObject): void;
}

type DispatchOptions = Pick<
  CallExecutorOptions,
  | 'evidenceTime'
  | 'retryCalls'
  | 'retryRef'
  | 'revisionRefs'
  | 'onReusedCall'
  | 'onFailure'
  | 'aliases'
> & {
  bindings: Readonly<Record<string, Binding>>;
  application?: Binding;
  adaptive?: Pick<
    CallExecutorOptions,
    | 'strategy'
    | 'policyRejections'
    | 'sessionId'
    | 'sources'
    | 'protocolDigest'
    | 'trainingScope'
    | 'policyRevision'
    | 'grantedFields'
    | 'context'
    | 'binding'
  >;
  readonly cleanup: AbortSignal;
  deadline?: number;
  dispatch?: BusinessDispatch;
  preparation?: AgentPreparation;
  assertBusiness?(): void;
};

interface ExecutionBindings {
  calls: CallExecutor;
  invokeNative: CallExecutor['invokeNative'];
  experimentFacts: ExperimentFacts;
  isAgentBinding(name: string): boolean;
  invokeBinding(
    binding: string,
    input: JsonValue,
    caller: RuntimeContext,
    path?: string,
  ): Promise<JsonValue>;
}

/** One set of event scopes and instance leases per execution. The caller owns shutdown. */
export class ExperimentExecution {
  readonly events: ManagedEvents;
  readonly instances: Instances;
  services: RuntimeContext;

  constructor(private readonly options: ExecutionOptions) {
    this.services = options.base;
    this.events = new ManagedEvents({
      runDetached: options.runDetached,
      context: (name, listener, instanceSignal) =>
        this.context(name, listener).extend({
          signal: AbortSignal.any([options.signal, instanceSignal]),
        }),
      diagnostic: ({ eventName, bindingId, listenerId, error }) =>
        options.diagnose(eventName, error, {
          bindingId: bindingId ?? null,
          listenerId: listenerId ?? null,
        }),
    });
    this.instances = new Instances(options.registry, this.events, (name) =>
      this.context(name, 'instance-' + randomUUID()),
    );
  }

  readonly context = (
    bindingId: string,
    callId: string,
    parent = this.services,
  ): RuntimeContext =>
    parent.extend({
      callId,
      bindingId,
      idempotencyKey: callId,
      directory: join(
        this.options.base.dataDirectory,
        'experiments',
        this.options.records.id,
        'traces',
        callId,
      ),
    });

  /** Bind calls only after the locked definition and live binding table are available. */
  bind(options: DispatchOptions): ExecutionBindings {
    const execution = this.options;
    const { records, registry, budget, base, diagnose } = execution;
    const { bindings, aliases, dispatch } = options;
    const experimentFacts = new ExperimentFacts(
      records,
      base.artifacts,
      registry,
      (name) =>
        (options.adaptive ? options.adaptive.binding(name) : bindings[name])
          ?.plugin,
    );
    const calls = createCallExecutor({
      evidenceTime: options.evidenceTime,
      records,
      registry,
      aliases,
      revisionRefs: options.revisionRefs,
      retryCalls: options.retryCalls,
      retryRef: options.retryRef,
      onReusedCall: options.onReusedCall,
      context: this.context,
      binding: (name) =>
        name === '_application' ? options.application : bindings[name],
      ...options.adaptive,
      invokeNative: (...args) => invokeNative(...args),
      operation: (name, binding) => this.instances.acquire(name, binding),
      admit(ctx, publish) {
        options.assertBusiness?.();
        return budget.admit(ctx, publish);
      },
      diagnose,
      onFailure: options.onFailure,
    });
    const isAgentBinding = (name: string): boolean => {
      const binding = bindings[aliases?.get(name) ?? name];
      return (
        !!binding &&
        registry.get(binding.plugin).contract.id === agentContract.id
      );
    };
    const invokeAgent = createAgentInvoker(
      calls,
      options.preparation,
      (name) => {
        const binding = bindings[aliases?.get(name) ?? name];
        if (!binding) throw new Error('Unknown Agent ' + name);
        const definition = registry.get(binding.plugin);
        if (definition.contract.id !== agentContract.id)
          throw new Error(
            'Binding ' + name + ' does not implement contract.agent',
          );
        return agentExecutionTimeoutMs(definition.configSchema, binding.config);
      },
      options.deadline,
    );
    const invokeNative: CallExecutor['invokeNative'] = async (
      name,
      input,
      caller,
      path,
      settings,
    ) => {
      if (name.startsWith('_'))
        throw new Error('System binding is unavailable to Strategy code');
      if (!isAgentBinding(name))
        return calls.invokeNative(name, input, caller, path, settings);
      const target = settings?.signal
        ? caller.extend({
            signal: AbortSignal.any([caller.signal, settings.signal]),
          })
        : caller;
      return invokeAgent.call(
        target,
        name,
        parseConfig<AgentInput>(
          agentContract.input_schema,
          input,
          name + ' input',
        ),
        undefined,
        path,
      );
    };
    this.services = base.extend({
      event: this.events.event,
      get signal() {
        return execution.signal;
      },
      get cleanup() {
        return options.cleanup;
      },
      runAgentProcess(this: RuntimeContext, spec, onLine) {
        return agentProcessLauncher({
          project: this.agentProject ?? this.directory,
          signal: this.signal,
        })(spec, onLine);
      },
      charge(this: RuntimeContext, metric, amount) {
        options.assertBusiness?.();
        return budget.charge(metric, amount, this);
      },
      readCandidate(this: RuntimeContext, ref) {
        return experimentFacts.readCandidate(ref, this);
      },
      readMeasurement(this: RuntimeContext, ref) {
        return experimentFacts.readMeasurement(ref, this);
      },
      readEvidence(this: RuntimeContext, refs, settings) {
        return experimentFacts.readEvidence(refs, settings, this);
      },
      invokeAgent(this: RuntimeContext, ref, input, settings) {
        const invoke = () => invokeAgent.call(this, ref, input, settings);
        return dispatch ? dispatch.run(invoke) : invoke();
      },
    });
    return {
      calls,
      invokeNative,
      experimentFacts,
      isAgentBinding,
      invokeBinding(binding, input, caller, path) {
        return isAgentBinding(binding)
          ? invokeAgent.call(
              caller,
              binding,
              parseConfig<AgentInput>(
                agentContract.input_schema,
                input,
                binding + ' input',
              ),
              undefined,
              path,
            )
          : calls.invoke(binding, input, caller, path);
      },
    };
  }
}
