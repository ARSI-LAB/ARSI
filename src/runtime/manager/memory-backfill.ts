import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import type {
  Binding,
  JsonObject,
  RuntimeContext,
} from '../../contracts/index.js';
import { agentContract } from '../../contracts/plugin-types/agent.js';
import { agentExecutionTimeoutMs } from '../../shared/agent-deadline.js';
import { string } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import { acquireResourceGate } from '../evolution/exclusion.js';
import { memoryConstraints, remember } from '../evolution/memory.js';
import { MemoryHistory } from '../evolution/memory-history.js';
import {
  evolutionAgentBinding,
  validateRuntimeEvolution,
} from '../evolution/validation.js';
import { Recipe } from '../loaders/recipe.js';
import { Policy } from '../policy/index.js';
import { agentProcessLauncher } from '../services/agent-execution/process.js';
import { ManagedEvents } from '../services/events.js';
import { ExperimentRecords } from '../storage/experiment-records.js';
import { BudgetLedger } from './budget.js';
import { createCallExecutor, callIdentity } from './calls.js';
import { assertDefinitionLock, parseLockedMemory } from './definition-lock.js';
import { acquireExecutionLock, isWatchdogActive } from './execution-lock.js';
import { ExperimentFacts } from './facts.js';
import type { Manager } from './index.js';
import { Instances } from './instances.js';
import { createAgentInvoker } from './invoke-agent.js';

export interface BackfillOptions {
  config?: string;
  callIds?: string[];
  dryRun?: boolean;
  signal?: AbortSignal;
}

/** Reuse the experiment journal and its locked inputs, without executing any business steps. */
export async function backfillMemory(
  manager: Manager,
  id: string,
  options: BackfillOptions,
  controller: AbortController,
): Promise<JsonObject> {
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  signal.throwIfAborted();
  const records = new ExperimentRecords(id, manager.records(id));
  const { registry } = manager.options;
  const locked = await records.definition();
  assertDefinitionLock(locked);
  const policy = new Policy(locked.policy, {
    sourcePath: string(locked.policySourcePath),
    contracts: registry,
  });
  const recipe = await Recipe.fromJSON(locked.recipe, registry, {
    sourcePath: string(locked.recipeSourcePath),
    policy,
    lockedEvolution: true,
  });
  const file =
    options.config === undefined ? undefined : resolve(options.config);
  const original = !file && locked.memory;
  const config = original
    ? parseLockedMemory(original)
    : await validateRuntimeEvolution('memory', {
        policy,
        bindings: recipe.bindings,
        registry,
        recipeDirectory: process.cwd(),
        ignoreDefaults: true,
        memoryEnabled: false,
        override: file ? { configFile: file } : true,
      });
  if (!config) throw new Error('Backfill requires a Memory configuration.');
  const bindings: Record<string, Binding> = Object.fromEntries(
    Object.entries(recipe.bindings).map(([name, binding]) => [
      name,
      binding.toJSON(),
    ]),
  );
  if (config.agentBinding)
    bindings[evolutionAgentBinding] = config.agentBinding;
  bindings._memory = { plugin: config.plugin, config: config.config };
  registry.assertContract(
    registry.contract('contract.memory'),
    config.plugin,
    'memory',
  );
  validate(
    registry.get(config.plugin).configSchema,
    config.config,
    'memory.implementation.config',
  );
  const backend = (ref: string): Binding => {
    const binding = bindings[ref];
    if (
      !binding ||
      registry.get(binding.plugin).contract.id !== agentContract.id
    )
      throw new Error('Unknown Memory Agent binding: ' + ref);
    return binding;
  };
  const agentRef = config.config.agentRef;
  const agent = typeof agentRef === 'string' ? backend(agentRef) : undefined;
  const source = file ?? (original ? 'experiment' : 'default');
  const callIds = options.callIds && [...new Set(options.callIds)];
  const base = manager.experimentContext(id).extend({ signal });
  const selection = await new MemoryHistory(base, config).select(
    'backfill',
    callIds,
    true,
  );
  const preview: JsonObject = {
    origin: id,
    source,
    library: config.library,
    shared: config.shared ?? null,
    agent: agent
      ? {
          ref: agentRef,
          plugin: agent.plugin,
          model:
            typeof agent.config.model === 'string' ? agent.config.model : null,
        }
      : null,
    pending: [...selection.values()].map((item) => item.summary),
    dryRun: !!options.dryRun,
  };
  signal.throwIfAborted();
  if (options.dryRun) return preview;
  const gate = await acquireResourceGate(manager.directory);
  let unlock: () => Promise<void>;
  try {
    if (await isWatchdogActive(manager.directory, id))
      throw new Error('Experiment execution is active');
    unlock = await acquireExecutionLock(
      manager.directory,
      id,
      gate,
      controller,
    );
  } finally {
    await gate.release();
  }
  try {
    if ((await records.definition()).digest !== locked.digest)
      throw new Error(
        'Experiment definition changed during backfill. Run the command again.',
      );
    const diagnostics: string[] = [];
    const diagnose = (name: string, error: unknown): void => {
      diagnostics.push(name + ': ' + records.describeError(error));
    };
    const facts = new ExperimentFacts(
      records,
      base.artifacts,
      registry,
      (name) => bindings[name]?.plugin,
    );
    const context = (
      bindingId: string,
      callId: string,
      parent = services,
    ): RuntimeContext =>
      parent.extend({
        callId,
        bindingId,
        idempotencyKey: callId,
        directory: join(manager.directory, 'experiments', id, 'traces', callId),
      });
    const events = new ManagedEvents({
      context: (name, listener, instanceSignal) =>
        context(name, listener).extend({
          signal: AbortSignal.any([signal, instanceSignal]),
        }),
      diagnostic: ({ eventName, error }) => diagnose(eventName, error),
    });
    const instances = new Instances(registry, events, (name) =>
      context(name, 'instance-' + randomUUID()),
    );
    // Backfill has its own usage totals. Never debit or replace the original experiment's counters.
    const ledger = new BudgetLedger(undefined, {}, (error) =>
      controller.abort(error),
    );
    const calls = createCallExecutor({
      records,
      registry,
      context,
      revisionRefs: {},
      binding: (name) => bindings[name],
      operation: (name, binding) => instances.acquire(name, binding),
      admit: (ctx, publish) => ledger.admit(ctx, () => publish()),
      diagnose,
      onFailure: (error) => diagnose('backfill', error),
    });
    const invokeAgent = createAgentInvoker(calls, undefined, (name) => {
      const binding = backend(name);
      return agentExecutionTimeoutMs(
        registry.get(binding.plugin).configSchema,
        binding.config,
      );
    });
    const cleanup = new AbortController();
    const services: RuntimeContext = base.extend({
      event: events.event,
      cleanup: cleanup.signal,
      invokeAgent,
      runAgentProcess(this: RuntimeContext, spec, onLine) {
        return agentProcessLauncher({
          project: this.agentProject ?? this.directory,
          signal: this.signal,
        })(spec, onLine);
      },
      charge(this: RuntimeContext, metric, amount) {
        return ledger.charge(metric, amount, this);
      },
      readCandidate(this: RuntimeContext, ref) {
        return facts.readCandidate(ref, this);
      },
      readMeasurement(this: RuntimeContext, ref) {
        return facts.readMeasurement(ref, this);
      },
      readEvidence(this: RuntimeContext, refs, settings) {
        return facts.readEvidence(refs, settings, this);
      },
    });
    const root = context('_root', 'root');
    try {
      const result = await remember({
        config,
        context: root,
        directory: manager.directory,
        bindings,
        revisionRefs: {},
        trigger: 'backfill',
        callIds,
        constraints: memoryConstraints(recipe),
        invocation: {
          policyScopeId: 'memory-backfill',
          stepPath: 'backfill/' + randomUUID(),
          triggerPath: 'backfill',
        },
        getDefinition: (name) => registry.get(name),
        callId: (binding, input, path) =>
          callIdentity(id, binding, path, input),
        invoke: (binding, input, path, scope, validateResourceEdit, memory) =>
          calls.invoke(
            binding,
            input,
            root.extend({
              scope,
              signal: scope.signal,
              validateResourceEdit,
              memory,
            }),
            path,
          ),
      });
      const record = await records.store.read(
        'evolution-runs',
        result.evolutionId,
      );
      const usage = ledger.usage;
      await records.store.write('evolution-runs', result.evolutionId, {
        ...record,
        usage,
      });
      return {
        ...preview,
        status: result.status,
        reason: result.reason,
        usage,
        evolutionId: result.evolutionId,
        results: record.results ?? [],
        processedRefs: record.processedRefs ?? [],
        warnings: [
          ...(Array.isArray(record.warnings) ? record.warnings : []),
          ...diagnostics,
        ],
      };
    } finally {
      calls.close();
      events.stop();
      try {
        await calls.idle();
        await calls.unconfirmed();
        await instances.disposeAll();
      } finally {
        cleanup.abort();
        await events.dispose();
      }
    }
  } finally {
    await unlock();
  }
}
