import { getLogger } from '@logtape/logtape';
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

interface IndependentExecution {
  context: RuntimeContext;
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
    async execute(bindings, operation) {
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
      let pendingStarts: Promise<void> | undefined;
      try {
        if ((await records.definition()).digest !== definition.digest)
          throw new Error(
            'Experiment definition changed. Run the command again.',
          );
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
          revisionRefs: {},
          cleanup: cleanup.signal,
          onFailure: (error, caller) => diagnose(caller.bindingId, error),
        });
        let result: JsonObject;
        let unconfirmed = false;
        const pendingReceiptIds = new Set<string>();
        try {
          result = await operation({
            context: execution.context('_root', 'root'),
            invoke(binding, input, caller, path, options) {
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
              await calls.idle();
              await execution.instances.disposeAll();
            } finally {
              await execution.events.dispose();
            }
          };
          const reserve = recipe.budget.cleanupReserveMs ?? 5000;
          const deadline = performance.now() + reserve;
          try {
            // Leave time for a final receipt when calls have not returned.
            await CleanupLifecycle.bounded(
              drain(),
              calls.pending ? Math.floor(reserve / 2) : reserve,
            );
          } catch (error) {
            if (!(error instanceof CleanupDeadlineExceeded)) throw error;
            cleanup.abort(error);
            unconfirmed = true;
            try {
              await CleanupLifecycle.bounded(
                calls.unconfirmed(pendingReceiptIds),
                Math.max(0, deadline - performance.now()),
              );
            } catch (writeError) {
              if (!(writeError instanceof CleanupDeadlineExceeded))
                throw writeError;
            }
          } finally {
            cleanup.abort();
            pendingStarts = calls.pendingStarts;
          }
        }
        return unconfirmed
          ? {
              ...result,
              cleanupStatus: 'unconfirmed',
              pendingReceiptIds: [...pendingReceiptIds],
            }
          : result;
      } finally {
        if (pendingStarts) {
          // A store may not support cancelling a start. Do not let another owner
          // take the lock until that write has either committed or failed.
          void pendingStarts
            .then(() => unlock())
            .catch((error: unknown) => {
              getLogger(['arsi', 'runtime', 'manager']).error(
                'Could not release experiment {id} after pending starts: {error}',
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
