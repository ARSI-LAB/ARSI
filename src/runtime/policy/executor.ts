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
import {
  canonical,
  digest,
  object,
  string,
  strings,
  freezeSnapshot,
} from '../../shared/json.js';
import { SchemaValidationError, validate } from '../../shared/schema.js';
import { AgentDeliveryIncompleteError } from '../../contracts/runtime/errors.js';
import { PolicySources } from './sources.js';
import { evaluateTemplate } from './expression.js';
import {
  type ItemResult,
  type Step,
  type StepContext,
  type StepResult,
  type Template,
} from './steps.js';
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
  traceSources?(path: string, sources: string[]): void;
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
interface Environment {
  frames: readonly ExecutionFrame[];
  locals: JsonObject;
  control?: string[];
  returned?: Set<string>;
}

function changedFields(
  before: JsonObject,
  after: JsonObject,
  explicit: readonly string[] = [],
): JsonObject {
  const result: JsonObject = {};
  for (const [key, value] of Object.entries(after))
    if (
      explicit.includes(key) ||
      !Object.hasOwn(before, key) ||
      canonical(before[key]) !== canonical(value)
    )
      result[key] = structuredClone(value);
  return result;
}
/** The Policy finished its steps but a confirmed Agent rejection left a required output unavailable. */
export class PolicyOutputUnavailableError extends Error {}

/** A lazy output lets an unrelated step, or an unselected expression branch, proceed. */
function unavailableStep(reason: string): JsonObject {
  return Object.freeze({
    status: 'unavailable',
    reason,
    get output(): never {
      throw new PolicyOutputUnavailableError(reason);
    },
  });
}

/** Indexing a successful slot is independent of missing siblings. Reading the entire array visits them all. */
function partialForEachStep(items: ItemResult[]): JsonObject {
  const output: JsonValue[] = [];
  for (const [index, item] of items.entries()) {
    if (item.kind === 'completed') output[index] = structuredClone(item.output);
    else
      Object.defineProperty(output, index, {
        enumerable: true,
        get() {
          throw new PolicyOutputUnavailableError(item.reason);
        },
      });
  }
  return { status: 'partial', output };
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
  const application = freezeSnapshot(
    structuredClone(object(options.application, 'application')),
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
  validate(policy.stateSchema, state, 'policy.state');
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
  const origins = options.traceSources ? new PolicySources() : undefined;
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
  function updateState(patch: JsonObject, parallel: boolean): JsonObject {
    if (parallel)
      throw new Error('parallel execution cannot write shared state');
    continuation?.assertWritable(patch);
    const before = state;
    const proposed = structuredClone({ ...state, ...patch });
    validate(policy.stateSchema, proposed, 'policy.state');
    const committed = changedFields(before, proposed, Object.keys(patch));
    state = freezeSnapshot(proposed);
    return committed;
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
    scope: Environment,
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
        hasTopLevelLoop: policy.steps.some((step) => step.type === 'loop'),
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
  function environment(scope: Environment, extra: JsonObject = {}): JsonObject {
    const outputs: JsonObject = {};
    for (const frame of scope.frames) {
      for (const name of frame.declared) delete outputs[name];
      for (const [name, value] of Object.entries(frame.outputs))
        if (frame.declared.has(name)) outputs[name] = value;
    }
    return {
      ...base,
      input,
      state,
      steps: outputs,
      ...scope.locals,
      ...extra,
    };
  }
  function evaluate(
    template: Template,
    scope: Environment,
    extra?: JsonObject,
    sources?: Set<string>,
    fields?: Map<string, Set<string>>,
  ): JsonValue {
    return structuredClone(
      evaluateTemplate(
        template,
        environment(scope, extra),
        origins && sources
          ? (parts, key) => {
              for (const path of origins.read(parts, scope.frames, state)) {
                sources.add(path);
                if (fields && key) {
                  const refs = fields.get(key) ?? new Set<string>();
                  refs.add(path);
                  fields.set(key, refs);
                }
              }
            }
          : undefined,
      ),
    );
  }
  async function executeStep(
    step: Step,
    scope: Environment,
    path: string,
    parallel: boolean,
    stepPath: string,
  ): Promise<StepResult> {
    let result: StepResult;
    const frame = scope.frames.at(-1)!;
    const replayContainer =
      Object.hasOwn(journal, stepPath) &&
      (continuation?.contains(stepPath) ||
        options.incrementalCheckpoint?.needsStateReplay?.(stepPath));
    if (Object.hasOwn(journal, stepPath) && !replayContainer) {
      const record = object(journal[stepPath]);
      const patch = object(record.patch);
      origins?.restore(stepPath, record);
      if (Object.keys(patch).length) updateState(patch, parallel);
      result = readStepResult(record.result);
    } else {
      const before = state;
      const dependencies = new Set(scope.control ?? []);
      const fields = new Map<string, Set<string>>();
      const returned = new Set<string>();
      const context: StepContext = {
        input,
        config,
        application,
        get state() {
          return state;
        },
        signal,
        stepPath,
        parallel,
        currentStep: () => frame.active ?? step,
        evaluate(template, locals) {
          return evaluate(
            template,
            scope,
            locals,
            dependencies,
            step.type === 'state' ? fields : undefined,
          );
        },
        async decision(key, choose) {
          const path = `${stepPath}/@${key}`;
          const previous = journal[path];
          if (previous !== undefined) {
            for (const source of strings(object(previous).sources ?? []))
              dependencies.add(source);
            const saved = readStepResult(object(previous).result);
            if (saved.kind !== 'completed')
              throw new Error(`Invalid saved decision ${path}`);
            return saved.output;
          }
          const value = choose();
          if (!options.routing || value === false) return value;
          const record = {
            result: { kind: 'completed', output: value },
            patch: {},
            ...(origins ? { sources: [...dependencies] } : {}),
          };
          journal[path] = record;
          await persist({ kind: 'step', path, value: record });
          return value;
        },
        async invoke(binding, payload) {
          signal.throwIfAborted();
          options.incrementalCheckpoint?.assertStateRecovered?.();
          const contract = policy.requirements[binding];
          if (!contract)
            throw new Error(`${stepPath}: undeclared dependency ${binding}`);
          const committed = options.routing?.committedOutput?.(
            stepPath,
            binding,
          );
          if (committed !== undefined) return structuredClone(committed);
          const request = structuredClone(payload());
          options.traceSources?.(stepPath, [...dependencies]);
          const value = await invocation(
            contract,
            binding,
            request,
            stepPath,
            parallel,
          );
          signal.throwIfAborted();
          return structuredClone(value);
        },
        updateState(patch) {
          signal.throwIfAborted();
          const changes = updateState(patch, parallel);
          origins?.write(changes, fields, scope.control ?? []);
          return changes;
        },
        runSteps(children, settings) {
          return runSteps(
            children,
            {
              frames: scope.frames,
              ...(origins ? { control: [...dependencies], returned } : {}),
              locals: { ...scope.locals, ...settings.locals },
            },
            `${stepPath}/${settings.scope}`,
            parallel || (settings.parallel ?? false),
            settings.output,
          );
        },
        async boundary(iteration, finalIteration) {
          if (path === 'steps')
            await boundary(scope, `${stepPath}/iteration-${iteration}`, {
              boundary: 'iteration-completed',
              stepId: step.id,
              stepPath,
              iteration,
              ...(finalIteration ? { finalIteration: true } : {}),
            });
        },
      };
      try {
        result = await step.execute(context);
      } catch (error) {
        if (
          !(
            error instanceof AgentDeliveryIncompleteError ||
            error instanceof PolicyOutputUnavailableError
          )
        )
          throw error;
        result = {
          kind: 'unavailable',
          reason:
            error instanceof AgentDeliveryIncompleteError
              ? `${stepPath}: ${error.message}`
              : error.message,
        };
      }
      signal.throwIfAborted();
      if (replayContainer) {
        const saved = object(journal[stepPath]);
        if (canonical(saved.result) !== canonical(result))
          throw new Error(
            'Committed container result differs on replay at ' + stepPath,
          );
        origins?.restore(stepPath, saved);
        return result;
      }
      for (const path of returned) dependencies.add(path);
      journal[stepPath] = {
        ...origins?.commit(
          stepPath,
          step.type === 'invoke' ? [stepPath] : dependencies,
          !parallel && step.type !== 'invoke' && step.type !== 'control',
        ),
        result: structuredClone(result),
        patch: changedFields(before, state),
      };
      await persist({
        kind: 'step',
        path: stepPath,
        value: journal[stepPath]!,
        ...(step.type === 'state' && origins ? { stateWrite: true } : {}),
      });
      if (eventInfo)
        notify('rsi/policy-step-completed', () =>
          options.context.event.emit('rsi/policy-step-completed', {
            ...eventInfo,
            stepPath,
          }),
        );
    }
    return result;
  }
  async function runSteps(
    steps: readonly Step[],
    inherited: Environment,
    path: string,
    parallel: boolean,
    output: Template = null,
  ): Promise<Exclude<StepResult, { kind: 'partial' }>> {
    const frame: ExecutionFrame = {
      path,
      next: 0,
      block: { steps, output },
      visited: new Set(),
      declared: new Set(steps.map((step) => step.id)),
      outputs: {},
    };
    const scope: Environment = {
      ...inherited,
      frames: [...inherited.frames, frame],
    };
    while (frame.next < frame.block.steps.length) {
      signal.throwIfAborted();
      const step = frame.block.steps[frame.next]!;
      const stepPath = path + '/' + step.id;
      const location = { stepId: step.id, stepPath };
      const start = stepPath + '/@step-starting';
      if (
        eventInfo &&
        !parallel &&
        (!Object.hasOwn(journal, stepPath) || continuation?.has(start))
      ) {
        await boundary(scope, start, {
          ...location,
          boundary: 'step-starting',
        });
        // A before-step switch may replace the entire pending suffix.
        if (frame.block.steps[frame.next] !== step) continue;
      }
      frame.next++;
      frame.active = step;
      if (options.dispatch && step.type !== 'invoke')
        await options.dispatch.wait();
      const execute = () => executeStep(step, scope, path, parallel, stepPath);
      const result =
        options.dispatch && step.type === 'invoke'
          ? await options.dispatch.run(execute)
          : await execute();
      frame.active = undefined;
      frame.visited.add(step.id);
      if (result.kind === 'partial')
        frame.outputs[step.id] = partialForEachStep(result.items);
      else if (result.kind === 'unavailable')
        frame.outputs[step.id] = unavailableStep(result.reason);
      else if (result.kind === 'completed')
        frame.outputs[step.id] = freezeSnapshot({
          status: 'completed',
          output: structuredClone(result.output),
        });
      else frame.control = result.kind;
      if (!parallel) {
        if (step.type === 'loop' && path === 'steps')
          await boundary(scope, stepPath + '/@loop-completed', {
            ...location,
            boundary: 'loop-completed',
          });
        await boundary(scope, stepPath + '/@step-completed', {
          ...location,
          boundary: 'step-completed',
        });
      }
      if (result.kind === 'break' || result.kind === 'continue') return result;
    }
    signal.throwIfAborted();
    if (path === 'steps')
      await boundary(scope, 'policy-completed', {
        boundary: 'policy-completed',
      });
    try {
      return {
        kind: 'completed',
        output: evaluate(frame.block.output, scope, undefined, scope.returned),
      };
    } catch (error) {
      if (!(error instanceof PolicyOutputUnavailableError)) throw error;
      return { kind: 'unavailable', reason: error.message };
    }
  }
  if (eventInfo)
    await options.context.event.serial('rsi/policy-started', {
      ...eventInfo,
      resumed: options.restore !== undefined,
    });
  signal.throwIfAborted();
  const result = await runSteps(
    policy.steps,
    { frames: [], locals: {} },
    'steps',
    false,
    policy.output,
  );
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
