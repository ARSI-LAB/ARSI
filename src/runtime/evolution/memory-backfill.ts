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
import { resolve } from 'node:path';
import type { JsonObject } from '../../contracts/index.js';
import { agentContract } from '../../contracts/plugin-types/agent.js';
import { digest } from '../../shared/json.js';
import { validate } from '../../shared/schema.js';
import type { Manager } from '../manager/index.js';
import { callIdentity } from '../manager/calls.js';
import {
  defaultSharedBranch,
  MemoryBindingError,
} from '../storage/memory-git.js';
import { experimentBindings } from './bindings.js';
import { memoryConstraints, remember } from './memory.js';
import { MemoryHistory } from './memory-history.js';
import { cycleInvoker } from './runner.js';
import { parseLockedConfig } from './schema.js';
import { validateRuntimeEvolution } from './validation.js';

export interface MemoryBackfillOptions {
  config?: string;
  callIds?: string[];
  dryRun?: boolean;
  signal?: AbortSignal;
}

/** Review saved business calls without resuming the experiment. */
export function backfillMemory(
  manager: Manager,
  id: string,
  options: MemoryBackfillOptions = {},
): Promise<JsonObject> {
  return manager.withSavedExperiment(id, options.signal, async (experiment) => {
    const { definition, recipe, registry, context } = experiment;
    const file =
      options.config === undefined ? undefined : resolve(options.config);
    const original = file === undefined ? definition.memory : undefined;
    const config = original
      ? parseLockedConfig('memory', original)
      : await validateRuntimeEvolution('memory', {
          policy: recipe.policy,
          bindings: recipe.bindings,
          registry,
          recipeDirectory: process.cwd(),
          backfill: true,
          memoryEnabled: false,
          override: file ? { configFile: file } : true,
        });
    if (!config) throw new Error('Backfill requires a Memory configuration.');
    const bindings = experimentBindings(recipe, { memory: config });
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
    const agentRef = config.config.agentRef;
    const agent = typeof agentRef === 'string' ? bindings[agentRef] : undefined;
    if (
      typeof agentRef === 'string' &&
      (!agent || registry.get(agent.plugin).contract.id !== agentContract.id)
    )
      throw new Error('Unknown Memory Agent binding: ' + agentRef);
    const callIds = options.callIds && [...new Set(options.callIds)];
    const history = new MemoryHistory(context, config, recipe.evidenceDataset);
    const warning = history.sharing?.bindingWarning();
    if (warning && !options.dryRun) throw new MemoryBindingError(warning);
    const selection = warning
      ? []
      : [...(await history.select('backfill', callIds)).values()];
    const preview: JsonObject = {
      origin: id,
      source: file ?? (original ? 'experiment' : 'default'),
      library: config.library,
      shared: config.shared ?? null,
      ...(config.candidateSnapshots
        ? { candidateSnapshots: config.candidateSnapshots }
        : {}),
      sharedBranch: config.shared
        ? (config.sharedBranch ?? defaultSharedBranch)
        : null,
      agent:
        agent && typeof agentRef === 'string'
          ? {
              ref: agentRef,
              plugin: agent.plugin,
              model:
                typeof agent.config.model === 'string'
                  ? agent.config.model
                  : null,
            }
          : null,
      sources: selection.map(({ summary }) =>
        summary.callStatus === 'running'
          ? {
              ...summary,
              callStatus: 'unknown',
              reason: 'No terminal receipt. The outcome is unknown.',
            }
          : summary,
      ),
      dryRun: !!options.dryRun,
      ...(warning ? { warnings: [warning] } : {}),
    };
    context.signal.throwIfAborted();
    if (options.dryRun) return preview;
    const stepPath =
      'backfill/' +
      digest({
        config: config.digest,
        calls: callIds ? [...callIds].sort() : null,
      });
    const outcome = await experiment.execute(
      bindings,
      // The preview can race another writer. Recover only under the experiment lock.
      (base) =>
        new MemoryHistory(
          base,
          config,
          recipe.evidenceDataset,
        ).preparedBackfill(stepPath),
      async (execution) => {
        const { context: root, prior } = execution;
        const result = await remember({
          config,
          dataset: recipe.evidenceDataset,
          context: root,
          directory: root.dataDirectory,
          bindings,
          revisionRefs: {},
          trigger: 'backfill',
          callIds,
          priorAttempts: prior ? [prior] : undefined,
          constraints: memoryConstraints(recipe),
          invocation: {
            policyScopeId: 'memory-backfill',
            stepPath,
            attempt: randomUUID(),
            triggerPath: 'backfill',
          },
          getDefinition: (name) => registry.get(name),
          callId: (binding, input, path) =>
            callIdentity(id, binding, path, input),
          invoke: cycleInvoker(root, execution.invoke),
        });
        root.signal.throwIfAborted();
        const record = await root.facts.read(
          'evolution-runs',
          result.evolutionId,
        );
        root.signal.throwIfAborted();
        const usage = execution.usage;
        await root.facts.write('evolution-runs', result.evolutionId, {
          ...record,
          usage,
        });
        return {
          status: result.status,
          reason: result.reason,
          usage,
          evolutionId: result.evolutionId,
          sourceSnapshot: record.sourceSnapshot ?? null,
          taskCount: record.taskCount ?? 0,
          findingCount: record.findingCount ?? 0,
          globalMemoryVersion: record.globalMemoryVersion ?? null,
          ...(record.syncStatus ? { syncStatus: record.syncStatus } : {}),
          warnings: [
            ...(Array.isArray(record.warnings) ? record.warnings : []),
            ...execution.diagnostics,
          ],
        };
      },
    );
    return { ...preview, ...outcome };
  });
}
