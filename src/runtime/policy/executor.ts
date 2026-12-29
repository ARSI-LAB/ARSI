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

import { runStrategy, type StrategyHost } from './strategy-runner.js';
import type { PolicySessions } from './session.js';
import { runSegments } from './typescript-runner.js';
import {
  policyExecutionSchema,
  type RecipeDeclaration,
} from '../../contracts/recipe.js';
import { isDeepStrictEqual } from 'node:util';
import type {
  JsonObject,
  JsonValue,
  PluginContract,
  PolicyBoundaryCompletedEvent,
  RuntimeContext,
} from '../../contracts/index.js';
import type { ExecutionFrame, PolicyContinuation } from './continuation.js';
import type { Policy } from './policy.js';
import { digest, object, string, freezeSnapshot } from '../../shared/json.js';
import { SchemaValidationError, validate } from '../../shared/schema.js';
import { evaluateTemplate } from './expression.js';
import {
  runYaml,
  PolicyOutputUnavailableError,
  partialForEachStep,
  unavailableStep,
} from './yaml-runner.js';
export { PolicyOutputUnavailableError } from './yaml-runner.js';
import {
  checkpointVersion,
  readPolicyCheckpoint,
  readStepResult,
  type IncrementalPolicyCheckpoint,
  type PolicyCheckpointChange,
} from './checkpoint.js';
export interface BusinessDispatch {
  run<T>(operation: () => Promise<T>): Promise<T>;
  wait(): Promise<void>;
}

export interface PolicyOptions {
  strategy?: StrategyHost;
  sessions?: PolicySessions;
  policyExecution?: RecipeDeclaration['policyExecution'];
  input?: JsonObject;
  config?: JsonObject;
  application: JsonObject;
  context: RuntimeContext;
  invoke(
    binding: string,
    input: JsonValue,
    stablePath: string,
    parallel: boolean,
  ): Promise<JsonValue>;
  checkpoint(snapshot: JsonObject): Promise<void>;
  restore?: JsonObject;
  recovery?: PolicyRecovery;
  continuation?: PolicyContinuation;
  /** A base path shares that call's input sources, without depending on its output. */
  traceSources?(
    path: string,
    sources: string[],
    base?: string,
    branches?: string[],
  ): void;
  dispatch?: BusinessDispatch;
  routing?: {
    committedOutput?(path: string, binding: string): JsonValue | undefined;
  };
  events?: {
    info: {
      experimentId: string;
      policyScopeId: string;
      checkpointRef: string;
    };
    diagnose(eventName: string, error: unknown): void;
  };
}
/** Incremental execution extends the entrypoint without weakening the snapshot callback contract. */
export type PolicyExecutionOptions =
  | (PolicyOptions & { incrementalCheckpoint?: never })
  | (Omit<PolicyOptions, 'checkpoint'> & {
      checkpoint?: never;
      incrementalCheckpoint: IncrementalPolicyCheckpoint;
    });
/** Per-run operations shared by the YAML interpreter and TS programs. */
export interface PolicyRuntime {
  readonly policy: Policy;
  readonly context: {
    application: JsonObject;
    config: JsonObject;
    input: JsonObject;
  };
  state: JsonObject;
  readonly signal: AbortSignal;
  readonly journal: JsonObject;
  readonly options: Pick<
    PolicyExecutionOptions,
    | 'continuation'
    | 'traceSources'
    | 'sessions'
    | 'incrementalCheckpoint'
    | 'routing'
    | 'events'
    | 'dispatch'
  >;
  admit<T>(operation: () => Promise<T>): Promise<T>;
  invoke(
    binding: string,
    payload: () => JsonValue,
    path: string,
    parallel: boolean,
    sources: Iterable<string>,
    sourceBase?: string,
    branches?: string[],
  ): Promise<JsonValue>;
  record(
    path: string,
    value: JsonObject,
    settings?: { completed?: boolean; stateWrite?: boolean },
  ): Promise<void>;
  boundary(
    scope: { frames: readonly ExecutionFrame[] },
    key: string,
    event: Pick<
      PolicyBoundaryCompletedEvent,
      'boundary' | 'stepId' | 'stepPath' | 'iteration' | 'finalIteration'
    >,
  ): Promise<void>;
}

type PolicyInvocation = (
  contract: PluginContract,
  binding: string,
  input: JsonValue,
  stablePath: string,
  parallel: boolean,
) => Promise<JsonValue>;

function validatedInvocation(
  options: PolicyExecutionOptions,
): PolicyInvocation {
  return async (contract, binding, input, path, parallel) => {
    validate(contract.input_schema, input, `${binding}.input`);
    const value = await options.invoke(binding, input, path, parallel);
    options.context.signal.throwIfAborted();
    const result = structuredClone(value);
    validate(contract.output_schema, result, `${binding}.output`);
    return result;
  };
}
type PolicyInputs = Pick<PolicyOptions, 'application' | 'input' | 'config'>;
export interface PolicyRecovery {
  identity: string;
  initialState: JsonObject;
}

function initializePolicy(
  policy: Policy,
  options: PolicyInputs,
  restoredState?: JsonObject,
) {
  const suppliedApplication = object(options.application, 'application');
  const application = freezeSnapshot(
    policy.isTypescript
      ? {
          initialCandidate: string(
            suppliedApplication.initialCandidate,
            'application.initialCandidate',
          ),
        }
      : structuredClone(suppliedApplication),
  );
  const config = structuredClone(
    object(options.config === undefined ? {} : options.config, 'policy.config'),
  );
  validate(policy.configSchema, config, 'policy.config');
  freezeSnapshot(config);
  const base = { application, config };
  const supplied = object(
    evaluateTemplate(options.input === undefined ? {} : options.input, base),
    'policy.input',
  );
  const missing = Object.fromEntries(
    Object.entries(policy.inputDefaults).filter(
      ([name]) => !Object.hasOwn(supplied, name),
    ),
  );
  const defaults = object(
    evaluateTemplate(missing, base),
    'policy.input defaults',
  );
  const input = structuredClone({ ...defaults, ...supplied });
  validate(policy.inputSchema, input, 'policy.input');
  freezeSnapshot(input);
  const state = structuredClone(
    restoredState ??
      object(
        evaluateTemplate(policy.stateInitial, { ...base, input }),
        'policy.state',
      ),
  );
  if (!policy.isTypescript) validate(policy.stateSchema, state, 'policy.state');
  freezeSnapshot(state);
  return { application, config, input, state };
}

function checkpointIdentity(
  policy: Policy,
  { application, input, config }: ReturnType<typeof initializePolicy>,
): string {
  return digest({ policy: policy.digest, input, config, application });
}

/** A retry may reuse journaled decisions only with the Application-derived state that produced them. */
export function assertRetryApplicationState(
  policy: Policy,
  prior: PolicyInputs,
  application: JsonObject,
): void {
  if (isDeepStrictEqual(prior.application, application)) return;
  const before = initializePolicy(policy, prior).state;
  const after = initializePolicy(policy, { ...prior, application }).state;
  for (const key of Object.keys({ ...before, ...after }))
    if (!isDeepStrictEqual(before[key], after[key]))
      throw new Error(
        `Cannot resume: the Application configuration changes the initial value of policy.state.${key}. Start a new experiment for this configuration.`,
      );
}

/** Keep the committed journal identity after Manager has checked the Policy shape. */
export function recoverPolicy(
  policy: Policy,
  options: PolicyInputs,
  checkpoint: JsonObject,
): PolicyRecovery {
  const initial = initializePolicy(policy, options);
  return {
    identity: string(checkpoint.identity, 'checkpoint.identity'),
    initialState: initial.state,
  };
}

/** Projects the declared output from a chronologically ordered, committed journal. */
export function partialPolicyOutput(
  policy: Policy,
  options: PolicyInputs,
  checkpoint: JsonObject,
  recovery?: PolicyRecovery,
  transitions: JsonObject[] = [],
): JsonValue | undefined {
  if (policy.isTypescript) return undefined;
  const initial = initializePolicy(policy, options, recovery?.initialState);
  const { application, config, input } = initial;
  const identity = recovery?.identity ?? checkpointIdentity(policy, initial);
  const { journal } = readPolicyCheckpoint(checkpoint, identity);
  let state = initial.state;
  const added = new Set<string>();
  for (const transition of transitions) {
    const initialized = object(transition.added);
    for (const key of Object.keys(initialized)) added.add(key);
    state = { ...state, ...initialized };
  }
  if (transitions.length)
    policy = policy.withBody(object(transitions.at(-1)!.body));
  const projection = policy.partialOutput;
  // Only checkpoint templates can explicitly guard an unfinished top-level step.
  const steps: JsonObject = projection
    ? Object.fromEntries(
        policy.steps.map(({ id }) => [id, { status: 'pending', output: null }]),
      )
    : {};
  for (const [path, raw] of Object.entries(journal)) {
    const record = object(raw);
    state = { ...state, ...object(record.patch) };
    const [, id, child] = path.split('/');
    if (
      child === undefined &&
      id !== undefined &&
      policy.steps.some((step) => step.id === id)
    ) {
      const result = readStepResult(record.result);
      if (result.kind === 'completed')
        steps[id] = { status: 'completed', output: result.output };
      if (result.kind === 'partial')
        steps[id] = partialForEachStep(result.items);
      if (result.kind === 'unavailable')
        steps[id] = projection
          ? { status: 'unavailable', reason: result.reason, output: null }
          : unavailableStep(result.reason);
    }
  }
  for (const key of added)
    if (!Object.hasOwn(policy.stateInitial, key)) delete state[key];
  validate(policy.stateSchema, state, 'policy.state');
  const bindings = { application, config, input, state, steps };
  if (projection) {
    const ready = evaluateTemplate(projection.when, bindings);
    if (typeof ready !== 'boolean')
      throw new Error('partial_output.when must evaluate to a boolean');
    if (!ready) return undefined;
    const output = evaluateTemplate(projection.value, bindings);
    validate(projection.schema, output, 'policy.partial_output');
    return output;
  }
  const output = evaluateTemplate(policy.output, bindings);
  validate(policy.outputSchema, output, 'policy.output');
  return output;
}

/** Executes a compiled declaration with per-run state and durable progress. */
export async function runPolicy(
  policy: Policy,
  options: PolicyExecutionOptions,
  invocation: PolicyInvocation = validatedInvocation(options),
): Promise<JsonValue> {
  if (policy.strategy) return runStrategy(policy, options);
  if (policy.isTypescript) {
    if (!options.policyExecution)
      throw new Error('TS Policy requires explicit policyExecution trust');
    validate(policyExecutionSchema, options.policyExecution, 'policyExecution');
  }
  const signal = options.context.signal;
  signal.throwIfAborted();
  const initial = initializePolicy(
    policy,
    options,
    options.recovery?.initialState,
  );
  const { application, config, input, state: initialState } = initial;
  const base = { application, config };
  let state = initialState;
  const identity =
    options.recovery?.identity ?? checkpointIdentity(policy, initial);
  const {
    journal,
    boundaries,
  }: { journal: JsonObject; boundaries: JsonObject } =
    options.restore === undefined
      ? { journal: {}, boundaries: {} }
      : readPolicyCheckpoint(options.restore, identity);
  const continuation = options.continuation;
  continuation?.checkRestored(boundaries);
  let queue = Promise.resolve();
  if (!options.checkpoint && !options.incrementalCheckpoint)
    throw new Error('Policy execution requires a checkpoint adapter');
  async function persist(
    change: Omit<PolicyCheckpointChange, 'identity'>,
  ): Promise<void> {
    // Snapshot-only callers retain their v1 contract; production stores append a single record.
    const append = options.incrementalCheckpoint;
    const snapshot = options.checkpoint;
    let write: () => Promise<void>;
    if (append) {
      const value = structuredClone({ identity, ...change });
      write = () => append.append(value);
    } else {
      if (!snapshot)
        throw new Error('Policy execution requires a checkpoint adapter');
      const value = structuredClone({
        schemaVersion: checkpointVersion,
        identity,
        journal,
        boundaries,
      });
      write = () => snapshot.call(options, value);
    }
    queue = queue.then(async () => {
      signal.throwIfAborted();
      await write();
      signal.throwIfAborted();
    });
    await queue;
  }
  const eventInfo = options.events && {
    ...options.events.info,
    policyId: policy.id,
  };
  function notify(eventName: string, publish: () => void): void {
    try {
      publish();
    } catch (error) {
      options.events!.diagnose(eventName, error);
    }
  }
  async function boundary(
    scope: { frames: readonly ExecutionFrame[] },
    key: string,
    event: Pick<
      PolicyBoundaryCompletedEvent,
      'boundary' | 'stepId' | 'stepPath' | 'iteration' | 'finalIteration'
    >,
  ): Promise<void> {
    signal.throwIfAborted();
    if (boundaries[key] === true && !continuation?.has(key)) return;
    continuation?.enter({
      key,
      policy,
      frames: scope.frames,
      ...(policy.isTypescript && event.stepId
        ? { checkpoint: event.stepId }
        : {}),
      state,
      inputs: { ...base, input },
    });
    const complete = boundaries[key] === true;
    if (options.dispatch) await options.dispatch.wait();
    if (eventInfo && !complete) {
      options.incrementalCheckpoint?.assertStateRecovered?.();
      // A pending boundary is redelivered on resume. Subscribers can reconcile
      // their own effects using the stable step path, boundary and iteration.
      if (boundaries[key] !== false) {
        boundaries[key] = false;
        await persist({ kind: 'boundary', path: key, value: false });
      }
      await options.context.event.serial('rsi/policy-boundary-completed', {
        ...eventInfo,
        ...event,
        hasTopLevelLoop:
          !policy.isTypescript &&
          policy.steps.some((step) => step.type === 'loop'),
      });
      signal.throwIfAborted();
    }
    const change = continuation?.leave();
    if (change) {
      policy = change.policy;
      state = change.state;
    }
    if (complete) return;
    boundaries[key] = true;
    await persist({ kind: 'boundary', path: key, value: true });
  }
  if (eventInfo)
    await options.context.event.serial('rsi/policy-started', {
      ...eventInfo,
      resumed: options.restore !== undefined,
    });
  signal.throwIfAborted();
  const runtime: PolicyRuntime = {
    get policy() {
      return policy;
    },
    get state() {
      return state;
    },
    set state(next) {
      state = next;
    },
    context: { input, config, application },
    signal,
    journal,
    options,
    boundary,
    admit(operation) {
      return options.dispatch ? options.dispatch.run(operation) : operation();
    },
    async invoke(
      binding,
      payload,
      path,
      parallel,
      sources,
      sourceBase,
      branches,
    ) {
      signal.throwIfAborted();
      options.incrementalCheckpoint?.assertStateRecovered?.();
      if (!Object.hasOwn(policy.requirements, binding))
        throw new Error(`${path}: undeclared dependency ${binding}`);
      const committed = options.routing?.committedOutput?.(path, binding);
      if (committed !== undefined) return structuredClone(committed);
      const request = structuredClone(payload());
      options.traceSources?.(path, [...sources], sourceBase, branches);
      const value = await invocation(
        policy.requirements[binding]!,
        binding,
        request,
        path,
        parallel,
      );
      signal.throwIfAborted();
      return structuredClone(value);
    },
    async record(path, value, settings) {
      journal[path] = value;
      await persist({
        kind: 'step',
        path,
        value,
        ...(settings?.stateWrite ? { stateWrite: true } : {}),
      });
      if (eventInfo && settings?.completed)
        notify('rsi/policy-step-completed', () =>
          options.context.event.emit('rsi/policy-step-completed', {
            ...eventInfo,
            stepPath: path,
          }),
        );
    },
  };
  const execute = policy.isTypescript ? runSegments : runYaml;
  const result = await execute(runtime);
  if (result.kind === 'break' || result.kind === 'continue')
    throw new Error('Policy control escaped its loop');
  signal.throwIfAborted();
  const completed = () => {
    if (eventInfo)
      notify('rsi/policy-completed', () =>
        options.context.event.emit('rsi/policy-completed', eventInfo),
      );
  };
  if (result.kind === 'unavailable') {
    const schema = policy.outputSchema;
    const fallback =
      typeof schema === 'object' ? structuredClone(schema.default) : undefined;
    if (fallback === undefined)
      throw new PolicyOutputUnavailableError(result.reason);
    try {
      validate(schema, fallback, 'policy.output.default');
    } catch (error) {
      if (error instanceof SchemaValidationError)
        throw new PolicyOutputUnavailableError(result.reason, { cause: error });
      throw error;
    }
    completed();
    return fallback;
  }
  const output = structuredClone(result.output);
  validate(policy.outputSchema, output, 'policy.output');
  completed();
  return output;
}

/** Internal Manager bridge: CallExecutor owns plugin input/output validation. */
export async function executeControlledPolicy(
  policy: Policy,
  options: PolicyExecutionOptions,
): Promise<JsonValue> {
  return runPolicy(
    policy,
    options,
    (_contract, binding, input, path, parallel) =>
      options.invoke(binding, input, path, parallel),
  );
}
