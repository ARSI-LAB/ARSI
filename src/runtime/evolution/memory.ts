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
  MemoryCallResult,
  RuntimeContext,
} from '../../contracts/index.js';
import { memoryContract } from '../../contracts/plugin-types/memory.js';
import { digest, object } from '../../shared/json.js';
import { errorText, isUnknownOutcome } from '../../shared/errors.js';
import { parseConfig } from '../../shared/schema.js';
import type { Recipe } from '../loaders/recipe.js';
import { MemorySync } from '../services/memory-sync.js';
import { ExperienceLibrary } from '../storage/experience-library.js';
import { Dreaming, checkMemoryFailure } from './dreaming.js';
import { MemoryHistory } from './memory-history.js';
import { memoryProjection } from './memory-visibility.js';
import type {
  RuntimeEvolutionResult,
  RuntimeEvolutionTerminalStatus,
} from './records.js';
import { runEvolutionCycle, type CycleOptions } from './runner.js';
import type { MemoryConfig } from './schema.js';

/** Online and backfill reviews use the same locked experiment identity. Never pass backend configuration. */
export function memoryConstraints(recipe: Recipe): JsonObject {
  return {
    recipe: recipe.id,
    ...(recipe.description ? { description: recipe.description } : {}),
    application: recipe.application.pluginId,
    policy: recipe.policy.id,
    input: recipe.policyInput,
  };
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
      context.signal.throwIfAborted();
      const scoped = context.extend({ signal: cycle.signal });
      const history = new MemoryHistory(scoped, config, options.dataset);
      const recovered: MemoryCallResult[] = [];
      const selected = await history.select(
        trigger,
        callIds,
        false,
        cycle.prior ? { prior: cycle.prior, results: recovered } : undefined,
      );
      // A saved running receipt has no confirmed outcome. Retain it for later backfill
      // without presenting incomplete material to an Analyzer as a completed task.
      for (const [callId, source] of selected) {
        if (source.summary.callStatus !== 'running') continue;
        selected.delete(callId);
        recovered.push({
          callId,
          origin: context.experimentId,
          fingerprint: source.fingerprint,
          status: 'pending',
          reason: 'No terminal receipt. The business outcome is unknown.',
        });
      }
      const earlierChanges =
        recovered.some((entry) => entry.status === 'processed') &&
        Array.isArray(cycle.prior?.changes)
          ? cycle.prior.changes
          : [];
      const warnings: string[] = [];
      let sync: MemorySync | undefined;
      let syncStatus: Dreaming['syncStatus'];
      if (config.shared) {
        sync = new MemorySync(
          history.lib,
          config.shared,
          config.maxMaterialBytes,
          config.sharedBranch,
          cycle.signal,
        );
        try {
          await sync.pull();
          for (const change of earlierChanges)
            sync.restoreResolution(object(change));
        } catch (error) {
          checkMemoryFailure(scoped, error);
          warnings.push(errorText(error));
          syncStatus = 'failed';
          sync = undefined;
        }
      }
      const selectedIds = [...selected.keys()];
      const sourceStamps = [...recovered, ...selected.values()].map(
        ({ callId, fingerprint }) => ({
          origin: context.experimentId,
          callId,
          fingerprint,
        }),
      );
      const info = {
        library: config.library,
        origin: context.experimentId,
        trigger,
        callIds: sourceStamps.map((s) => s.callId),
        sourceStamps,
      };
      const finish = async (
        status: RuntimeEvolutionTerminalStatus,
        results: MemoryCallResult[],
        data: JsonObject,
      ): Promise<RuntimeEvolutionResult> => {
        const processedRefs = results
          .filter((r) => r.status === 'processed')
          .map(({ origin, callId }) => ({ origin, callId }));
        const result = await cycle.finish(status, {
          ...info,
          ...data,
          results,
          processedRefs,
          ...(syncStatus ? { syncStatus } : {}),
        });
        if (results.length || status !== 'skipped')
          context.event.emit('rsi/memory-consolidated', {
            experimentId: context.experimentId,
            evolutionId: result.evolutionId,
            library: config.library,
            processedRefs,
          });
        return result;
      };
      if (!selected.size && sync && !sync.conflicts.size) {
        try {
          syncStatus = await sync.publish();
        } catch (error) {
          checkMemoryFailure(scoped, error);
          syncStatus = 'failed';
          warnings.push(errorText(error));
        }
      }
      // A concurrent push can introduce conflicts even when there was no work at pull time.
      if (!selected.size && !sync?.conflicts.size) {
        if (sync) warnings.push(...sync.warnings);
        if (recovered.length) {
          const pending = recovered.find((entry) => entry.status === 'pending');
          return finish(
            pending
              ? 'rejected'
              : earlierChanges.length
                ? 'updated'
                : 'no-change',
            recovered,
            {
              reason:
                pending?.reason ??
                `Recovered ${recovered.length} confirmed Memory results.`,
              warnings,
              changes: earlierChanges,
            },
          );
        }
        return finish('skipped', [], {
          reason:
            syncStatus === 'pushed'
              ? 'No eligible Memory calls. Published local changes.'
              : 'No eligible Memory calls.',
          warnings,
        });
      }
      const input: MemoryInput = {
        origin: context.experimentId,
        library: config.library,
        trigger,
        constraints: {
          experiment: memoryProjection(
            options.constraints ?? {},
            config.evidenceView,
          ),
        },
        callIds: selectedIds,
      };
      const runtime = new Dreaming(history, selected, sync, async () => {
        await cycle.save('prepared', {
          changes: [...earlierChanges, ...runtime.changes],
        });
      });
      context.signal.throwIfAborted();
      await cycle.save('prepared', {
        ...info,
        input,
        warnings,
        results: recovered,
      });
      let output: MemoryOutput;
      try {
        const raw = await cycle.invoke(
          input,
          async () => {
            throw new Error('Memory does not edit file resources.');
          },
          runtime,
        );
        output = parseConfig<MemoryOutput>(
          memoryContract.output_schema,
          raw,
          'Memory output',
        );
      } catch (error) {
        checkMemoryFailure(context, error);
        if (isUnknownOutcome(error)) throw error;
        const reason = errorText(error);
        const results = [...recovered, ...selected.values()].map(
          (source) =>
            runtime.results.get(source.callId) ??
            ('status' in source
              ? source
              : {
                  origin: context.experimentId,
                  callId: source.callId,
                  fingerprint: source.fingerprint,
                  status: 'pending' as const,
                  reason,
                }),
        );
        syncStatus = runtime.syncStatus ?? syncStatus;
        return finish('rejected', results, {
          reason,
          warnings,
          changes: [...earlierChanges, ...runtime.changes],
        });
      }
      const processed = output.processedRefs;
      const completed = new Set(processed.map((r) => r.callId));
      const details = new Map(output.results?.map((r) => [r.callId, r]));
      if (
        processed.some(
          (r) => r.origin !== context.experimentId || !selected.has(r.callId),
        ) ||
        output.results?.some(
          (r) =>
            r.origin !== context.experimentId ||
            !selected.has(r.callId) ||
            (r.status === 'processed') !== completed.has(r.callId),
        ) ||
        details.size !== (output.results?.length ?? 0)
      )
        throw new Error(
          'Memory returned inconsistent or out-of-scope call receipts.',
        );
      let errors: Map<string, string> | undefined;
      if (config.plugin === 'memory.experience') {
        if (
          digest([...runtime.results.values()]) !== digest(output.results) &&
          !cycle.prior
        )
          throw new Error('Unverified Memory processing result.');
      } else {
        errors = await history.complete(selected, [...completed]);
      }
      const results: MemoryCallResult[] = [
        ...recovered,
        ...[...selected.values()].map(
          ({ callId, fingerprint }): MemoryCallResult => ({
            origin: context.experimentId,
            callId,
            fingerprint,
            status:
              completed.has(callId) && !errors?.has(callId)
                ? 'processed'
                : 'pending',
            reason:
              errors?.get(callId) ??
              details.get(callId)?.reason ??
              output.reason,
          }),
        ),
      ];
      syncStatus = runtime.syncStatus ?? syncStatus;
      return finish(
        output.status === 'failed' ||
          results.some((entry) => entry.status === 'pending')
          ? 'rejected'
          : output.status,
        results,
        {
          reason: output.reason,
          warnings: [...warnings, ...(output.warnings ?? [])],
          changes: [...earlierChanges, ...runtime.changes],
        },
      );
    },
  });
}
