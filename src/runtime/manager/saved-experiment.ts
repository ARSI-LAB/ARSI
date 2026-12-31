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
import { join } from 'node:path';
import type {
  Binding,
  JsonObject,
  RuntimeContext,
} from '../../contracts/index.js';
import { acquireResourceGate } from '../evolution/exclusion.js';
import type { Recipe } from '../loaders/recipe.js';
import type { Registry } from '../registry/index.js';
import { ExperimentRecords } from '../storage/experiment-records.js';
import { BudgetLedger } from './budget.js';
import type { CallExecutor } from './calls.js';
import { assertDefinitionLock } from './definition-lock.js';
import { restoreDefinition } from './restore-definition.js';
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
  const baseRegistry = manager.options.registry;
  const definition = await records.definition();
  assertDefinitionLock(definition);
  // Memory uses the original control Agent, even after an activated revision
  // has changed or removed the corresponding business binding.
  const { recipe } = await restoreDefinition(
    definition,
    undefined,
    undefined,
    baseRegistry,
    manager.artifactsFor(id),
    manager.directory,
    join(manager.directory, 'experiments', id, 'resources'),
    undefined,
    signal,
  );
  const registry = recipe.localRegistry ?? baseRegistry;
  const base = manager.experimentContext(id).extend({ signal });
  try {
    return await inspect({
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
        try {
          if ((await records.definition()).digest !== definition.digest)
            throw new Error(
              'Experiment definition changed. Run the command again.',
            );
          signal.throwIfAborted();
          const prior = await selectPrior(base);
          const retryCalls =
            typeof prior?.callId === 'string'
              ? await readRetryCalls(base.facts, id, prior.callId)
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
            cleanup: cleanup.signal,
            onFailure: (error, caller) => diagnose(caller.bindingId, error),
          });
          let result: JsonObject;
          let timedOut = false;
          let pendingReceiptIds: string[];
          try {
            result = await operation({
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
            try {
              await CleanupLifecycle.bounded(
                drain(),
                recipe.budget.cleanupReserveMs ?? 5000,
              );
            } catch (error) {
              if (!(error instanceof CleanupDeadlineExceeded)) throw error;
              timedOut = true;
            } finally {
              cleanup.abort();
            }
            pendingReceiptIds = await calls.unconfirmed();
          }
          if (timedOut || pendingReceiptIds.length)
            return {
              ...result,
              cleanupStatus: 'unconfirmed',
              pendingReceiptIds,
            };
          return result;
        } finally {
          await unlock();
        }
      },
    });
  } finally {
    await recipe.localRegistry?.dispose();
  }
}
