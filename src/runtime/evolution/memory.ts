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

import type {
  JsonObject,
  MemoryInput,
  MemoryOutput,
  RuntimeContext,
} from '../../contracts/index.js';
import { memoryContract } from '../../contracts/plugin-types/memory.js';
import { digest, string } from '../../shared/json.js';
import { payloadSecrets, redactText } from '../../shared/secrets.js';
import { SessionReader } from './session-reader.js';
import { publish, publicationVersion } from './memory-publication.js';
import { pinMemory } from './global-reader.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { asObject } from './evidence-window.js';
import { errorText, isUnknownOutcome } from '../../shared/errors.js';
import { parseConfig } from '../../shared/schema.js';
import type { Recipe } from '../loaders/recipe.js';
import { MemorySync } from '../services/memory-sync.js';
import { ExperienceLibrary } from '../storage/experience-library.js';
import { Dreaming, checkMemoryFailure } from './dreaming.js';
import { MemoryHistory } from './memory-history.js';
import { memoryProjection } from './memory-visibility.js';
import type { RuntimeEvolutionResult } from './records.js';
import { runEvolutionCycle, type CycleOptions } from './runner.js';
import type { MemoryConfig } from './schema.js';

/** A Policy input can contain a whole dataset. Give the Lead only the declared goal and experiment identity. */
export function memoryConstraints(recipe: Recipe): JsonObject {
  const brief: JsonObject = {
    recipe: recipe.id,
    application: recipe.application.pluginId,
    policy: recipe.policy.id,
  };
  const objective =
    recipe.policyInput.objective ?? recipe.policyConfig.objective;
  const goal = recipe.policyInput.goal ?? recipe.policyConfig.goal ?? objective;
  const target = asObject(objective);
  const secrets = payloadSecrets([recipe.policyInput, recipe.policyConfig]);
  for (const [field, value] of Object.entries({
    description: recipe.description,
    goal,
    metric: target.metric ?? recipe.policyInput.metric,
    direction: target.direction ?? recipe.policyInput.direction,
  })) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const safe = redactText(value, secrets);
    brief[field] = safe.length > 512 ? safe.slice(0, 511) + '…' : safe;
  }
  return brief;
}
export async function pullOnStartup(
  context: RuntimeContext,
  config: MemoryConfig,
  diagnose: (name: string, error: unknown) => void,
): Promise<void> {
  if (!config.shared) return;
  const sync = new MemorySync(
    new ExperienceLibrary(context.dataDirectory, config.library),
    config.shared,
    config.maxMaterialBytes,
    config.sharedBranch,
    context.signal,
  );
  try {
    await sync.pull();
    for (const warning of sync.warnings)
      diagnose('memory.shared', new Error(warning));
  } catch (error) {
    checkMemoryFailure(context, error);
    diagnose('memory.shared', error);
  }
}
interface MemoryOptions extends CycleOptions {
  config: MemoryConfig;
  trigger: MemoryInput['trigger'];
  constraints?: JsonObject;
  callIds?: string[];
}

export async function remember(
  options: MemoryOptions,
): Promise<RuntimeEvolutionResult> {
  const { context, config, trigger, callIds } = options;
  return runEvolutionCycle(options, 'memory', {
    async includes() {
      return false;
    },
    parentsMatch() {
      return true;
    },
    async execute(cycle) {
      const scoped = context.extend({ signal: cycle.signal });
      const history = new MemoryHistory(scoped, config, options.dataset);
      const { lib } = history;
      const { index } = await history.index();
      const prior = [...index.runs.values()]
        .reverse()
        .find(
          (run) =>
            run.kind === 'memory' &&
            run.library === config.library &&
            run.configDigest === config.digest &&
            run.policyScopeId === 'root' &&
            ['updated', 'no-change'].includes(String(run.status)),
        );
      const reader = await SessionReader.open(history, { callIds });
      const { sourceSnapshot, snapshots } = reader;
      if (callIds?.some((id) => !reader.selection.has(id)))
        throw new Error('Invalid backfill call selection');
      if (
        cycle.prior?.sourceSnapshot &&
        cycle.prior.sourceSnapshot !== sourceSnapshot
      )
        throw new Error('Prepared Memory source changed');
      const overview = reader.overview(
        trigger === 'backfill' ? {} : asObject(prior?.sessions),
      );
      const common = {
        library: config.library,
        origin: context.experimentId,
        trigger,
        sourceSnapshot,
        sessions: snapshots,
        taskCount: 0,
        findingCount: 0,
      };
      if (
        !reader.sessions.size ||
        (trigger !== 'backfill' && prior?.sourceSnapshot === sourceSnapshot)
      ) {
        return cycle.finish('skipped', {
          ...common,
          reason: 'No new visible Session material.',
        });
      }
      const input: MemoryInput = {
        origin: context.experimentId,
        library: config.library,
        trigger,
        sourceSnapshot,
        overview: overview.slice(0, 20),
        constraints: {
          experiment: memoryProjection(
            options.constraints ?? {},
            config.evidenceView,
          ),
        },
      };
      const warnings: string[] = [];
      let sync: MemorySync | undefined;
      if (config.shared) {
        sync = new MemorySync(
          lib,
          config.shared,
          config.maxMaterialBytes,
          config.sharedBranch,
          cycle.signal,
        );
        await sync.pull();
        if (sync.conflicts.size)
          throw new Error('Conflicting shared topics. Local changes retained.');
      }
      await pinMemory(scoped, config);
      const priorBase = cycle.prior?.base;
      const base =
        priorBase === undefined
          ? lib.head().version
          : priorBase === null
            ? null
            : string(priorBase);
      const previous = await optionalFact(
        context.facts,
        'budgets',
        context.experimentId,
      );
      const used = Number(
        asObject(asObject(previous?.scopes)[cycle.identity]).memoryTokens ?? 0,
      );
      const runtime = new Dreaming(reader, cycle, input, base, used);
      const sourceStamps = [...reader.selection.values()].map(
        ({ callId, fingerprint }) => ({
          origin: context.experimentId,
          callId,
          fingerprint,
        }),
      );
      await cycle.save('prepared', { ...common, sourceStamps, base, input });
      const operation = digest({
        id: cycle.identity,
        sourceSnapshot,
        library: config.library,
      });
      try {
        const confirmed =
          runtime.draft &&
          publicationVersion(lib, operation, digest(runtime.draft));
        const raw = confirmed
          ? cycle.prior?.proposal
          : await cycle.invoke(
              input,
              async () => {
                throw new Error('Memory cannot edit resources');
              },
              runtime,
            );
        const output = parseConfig<MemoryOutput>(
          memoryContract.output_schema,
          raw,
          'Memory output',
        );
        const proposal = runtime.output ?? cycle.prior?.proposal;
        if (
          config.plugin === 'memory.experience' &&
          (!proposal || digest(proposal) !== digest(output))
        )
          throw new Error('Unverified Dreaming output');
        if (output.status === 'updated' && !runtime.draft)
          throw new Error('Missing verified Memory publication');
        if (output.status === 'failed')
          return cycle.finish('rejected', {
            ...common,
            ...runtime.stats(),
            reason: output.reason,
          });
        let version = base;
        if (runtime.draft) {
          const check = await history.verify(
            reader.selection,
            reader.selection.keys(),
          );
          const validate = () => {
            cycle.assertScope();
            runtime.budget.check();
            check();
          };
          version = publish(lib, operation, runtime.draft, validate);
        }
        let syncStatus: string | undefined;
        if (sync) {
          try {
            syncStatus = await sync.publish();
            if (sync.conflicts.size)
              throw new Error('Concurrent Memory sync conflict');
          } catch (error) {
            checkMemoryFailure(scoped, error);
            syncStatus = 'failed';
            warnings.push(errorText(error));
          }
          warnings.push(...sync.warnings);
        }
        const counts = {
          taskCount: output.taskCount,
          findingCount: output.findingCount,
          globalMemoryVersion: version,
        };
        const result = await cycle.finish(output.status, {
          ...common,
          ...counts,
          ...runtime.stats(),
          reason: output.reason,
          warnings: [...warnings, ...(output.warnings ?? [])],
          ...(syncStatus ? { syncStatus } : {}),
        });
        context.event.emit('rsi/memory-consolidated', {
          experimentId: context.experimentId,
          evolutionId: cycle.identity,
          library: config.library,
          sourceSnapshot,
          ...counts,
        });
        return result;
      } catch (error) {
        checkMemoryFailure(context, error);
        if (isUnknownOutcome(error)) throw error;
        return cycle.finish('rejected', {
          ...runtime.stats(),
          reason: errorText(error),
          warnings,
        });
      }
    },
  });
}
