import { getLogger } from '@logtape/logtape';
import { randomUUID } from 'node:crypto';
import type {
  Binding,
  JsonObject,
  RuntimeContext,
} from '../../contracts/index.js';
import { string } from '../../shared/json.js';
import { acquireResourceGate } from '../evolution/exclusion.js';
import { Recipe } from '../loaders/recipe.js';
import { Policy } from '../policy/index.js';
import type { Registry } from '../registry/index.js';
import { ExperimentRecords } from '../storage/experiment-records.js';
import { BudgetLedger } from './budget.js';
import type { CallExecutor } from './calls.js';
import { assertDefinitionLock } from './definition-lock.js';
import { ExperimentExecution, waitForExecution } from './execution.js';
import { CleanupDeadlineExceeded, CleanupLifecycle } from './cleanup.js';
import { acquireExecutionLock, isWatchdogActive } from './execution-lock.js';
import type { Manager } from './index.js';
import { readRetryCalls } from './retry.js';

interface IndependentExecution {
  context: RuntimeContext;
  prior?: JsonObject;
  invoke: CallExecutor['invoke'];
  readonly usage: Record<string, number>;
  readonly diagnostics: readonly string[];
}

export interface SavedExperiment {
  definition: JsonObject;
  recipe: Recipe;
  registry: Registry;
  context: RuntimeContext;
  /** Acquire exclusive access only when the caller commits to running operations. */
  execute(
    bindings: Record<string, Binding>,
    selectPrior: (context: RuntimeContext) => Promise<JsonObject | undefined>,
    operation: (execution: IndependentExecution) => Promise<JsonObject>,
  ): Promise<JsonObject>;
}

/** Inspect a locked experiment without resuming its Policy or debiting its budget. */
export async function withSavedExperiment(
  manager: Manager,
  id: string,
  controller: AbortController,
  signal: AbortSignal,
  inspect: (experiment: SavedExperiment) => Promise<JsonObject>,
): Promise<JsonObject> {
  signal.throwIfAborted();
  const records = new ExperimentRecords(id, manager.records(id));
  const { registry } = manager.options;
  const definition = await records.definition();
  assertDefinitionLock(definition);
  const policy = new Policy(definition.policy, {
    sourcePath: string(definition.policySourcePath),
    contracts: registry,
  });
  const recipe = await Recipe.fromJSON(definition.recipe, registry, {
    sourcePath: string(definition.recipeSourcePath),
    policy,
    lockedEvolution: true,
  });
  const base = manager.experimentContext(id).extend({ signal });
  return inspect({
    definition,
    recipe,
    registry,
    context: base,
    async execute(bindings, selectPrior, operation) {
      signal.throwIfAborted();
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
      const owners = new Set<Promise<unknown>>();
      try {
        if ((await records.definition()).digest !== definition.digest)
          throw new Error(
            'Experiment definition changed. Run the command again.',
          );
        signal.throwIfAborted();
        const prior = await waitForExecution(selectPrior(base), signal);
        const retryCalls =
          typeof prior?.callId === 'string'
            ? await waitForExecution(
                readRetryCalls(base.facts, id, prior.callId),
                signal,
              )
            : undefined;
        signal.throwIfAborted();
        const diagnostics: string[] = [];
        const diagnose = (name: string, error: unknown): void => {
          diagnostics.push(name + ': ' + records.describeError(error));
        };
        const budget = new BudgetLedger(undefined, {}, (error) =>
          controller.abort(error),
        );
        const execution = new ExperimentExecution({
          base,
          records,
          registry,
          budget,
          signal,
          diagnose,
        });
        const cleanup = new AbortController();
        const { calls } = execution.bind({
          bindings,
          retryCalls,
          retryRef: retryCalls ? 'retry-' + randomUUID() : undefined,
          revisionRefs: {},
          cleanup: cleanup.signal,
          onFailure: (error, caller) => diagnose(caller.bindingId, error),
        });
        let result: JsonObject;
        let unconfirmed = false;
        const pendingReceiptIds = new Set<string>();
        let operationDone: Promise<void> | undefined;
        try {
          const work = operation({
            prior,
            context: execution.context('_root', 'root'),
            invoke(binding, input, caller, path, options) {
              caller.signal.throwIfAborted();
              return waitForExecution(
                calls.invoke(binding, input, caller, path, options),
                caller.signal,
              );
            },
            get usage() {
              return budget.usage;
            },
            diagnostics,
          });
          owners.add(work);
          operationDone = Promise.allSettled([work]).then(() => {
            owners.delete(work);
          });
          result = await waitForExecution(work, signal);
        } catch (error) {
          if (
            !signal.aborted ||
            controller.signal.aborted ||
            error !== signal.reason
          )
            throw error;
          result = {
            status: 'cancelled',
            reason: records.describeError(error),
          };
        } finally {
          calls.close();
          execution.events.stop();
          const drain = async () => {
            try {
              await operationDone;
              await calls.idle();
              await execution.instances.disposeAll();
            } finally {
              await execution.events.dispose();
            }
          };
          const reserve = recipe.budget.cleanupReserveMs ?? 5000;
          const deadline = performance.now() + reserve;
          try {
            // Leave time to reconcile both stalled calls and failed terminal writes.
            try {
              await CleanupLifecycle.bounded(
                drain(),
                calls.pending ? Math.floor(reserve / 2) : reserve,
              );
            } catch (error) {
              if (!(error instanceof CleanupDeadlineExceeded)) throw error;
              cleanup.abort(error);
              unconfirmed = true;
            }
            await CleanupLifecycle.bounded(
              calls.unconfirmed(pendingReceiptIds),
              Math.max(0, deadline - performance.now()),
            );
          } catch (error) {
            if (!(error instanceof CleanupDeadlineExceeded)) throw error;
            unconfirmed = true;
          } finally {
            cleanup.abort();
            const starts = calls.pendingStarts;
            if (starts) owners.add(starts);
          }
        }
        return unconfirmed || pendingReceiptIds.size
          ? {
              ...result,
              cleanupStatus: 'unconfirmed',
              pendingReceiptIds: [...pendingReceiptIds],
            }
          : result;
      } finally {
        if (owners.size) {
          // The caller can stop waiting before the store has finished publishing.
          void Promise.allSettled(owners)
            .then(() => unlock())
            .catch((error: unknown) => {
              getLogger(['arsi', 'runtime', 'manager']).error(
                'Could not release experiment {id} after pending writes: {error}',
                {
                  id,
                  error: records.describeError(error),
                },
              );
            });
        } else await unlock();
      }
    },
  });
}
