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
import type { RuntimeEvolutionResult } from './records.js';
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
      const history = new MemoryHistory(scoped, config);
      const recovered: MemoryCallResult[] = [];
      const selected = await history.select(
        trigger,
        callIds,
        false,
        cycle.prior ? { prior: cycle.prior, results: recovered } : undefined,
      );
      const warnings: string[] = [];
      let sync: MemorySync | undefined;
      if (config.shared) {
        sync = new MemorySync(
          history.lib,
          config.shared,
          config.maxMaterialBytes,
          cycle.signal,
        );
        try {
          await sync.pull();
        } catch (error) {
          checkMemoryFailure(scoped, error);
          warnings.push(errorText(error));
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
      const confirmed = (results: MemoryCallResult[]) =>
        results
          .filter((r) => r.status === 'processed')
          .map(({ origin, callId }) => ({ origin, callId }));
      const earlierChanges = Array.isArray(cycle.prior?.changes)
        ? cycle.prior.changes
        : [];
      if (!selected.size && sync && !sync.conflicts.size) {
        try {
          await sync.publish();
        } catch (error) {
          checkMemoryFailure(scoped, error);
          warnings.push(errorText(error));
        }
      }
      // A concurrent push can introduce conflicts even when there was no work at pull time.
      if (!selected.size && !sync?.conflicts.size) {
        if (sync) warnings.push(...sync.warnings);
        const processedRefs = confirmed(recovered);
        if (recovered.length) {
          return cycle.finish(
            processedRefs.length < recovered.length
              ? 'rejected'
              : earlierChanges.length
                ? 'updated'
                : 'no-change',
            {
              ...info,
              reason:
                'Recovered ' + recovered.length + ' confirmed Memory results.',
              warnings,
              results: recovered,
              processedRefs,
              changes: earlierChanges,
            },
          );
        }
        return cycle.finish('skipped', {
          ...info,
          reason: 'No eligible Memory calls.',
          warnings,
          results: [],
          processedRefs: [],
        });
      }
      const input: MemoryInput = {
        origin: context.experimentId,
        library: config.library,
        trigger,
        goal: config.goal,
        constraints: {
          experiment: memoryProjection(
            options.constraints ?? {},
            config.evidenceView,
          ),
        },
        callIds: selectedIds,
      };
      const runtime = new Dreaming(history, selected, sync, async (results) => {
        cycle.assertScope();
        await cycle.save('prepared', {
          results: [...recovered, ...results],
          changes: [...earlierChanges, ...runtime.changes],
        });
      });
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
        return cycle.finish('rejected', {
          ...info,
          reason,
          warnings,
          results,
          processedRefs: confirmed(results),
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
      if (config.plugin === 'memory.experience') {
        if (
          digest([...runtime.results.values()]) !== digest(output.results) &&
          !cycle.prior
        )
          throw new Error('Unverified Memory processing result.');
      } else {
        for (const { callId } of processed)
          if (!(await history.complete(selected, callId)))
            throw new Error('Memory call already processed: ' + callId);
      }
      const results: MemoryCallResult[] = [
        ...recovered,
        ...[...selected.values()].map(
          ({ callId, fingerprint }): MemoryCallResult => ({
            origin: context.experimentId,
            callId,
            fingerprint,
            status: completed.has(callId) ? 'processed' : 'pending',
            reason: details.get(callId)?.reason ?? output.reason,
          }),
        ),
      ];
      const processedRefs = confirmed(results);
      const result = await cycle.finish(
        output.status === 'failed' || processedRefs.length < results.length
          ? 'rejected'
          : output.status,
        {
          ...info,
          ...object({
            ...output,
            processedRefs,
            results,
            warnings: [...warnings, ...(output.warnings ?? [])],
          }),
          changes: [...earlierChanges, ...runtime.changes],
        },
      );
      context.event.emit('rsi/memory-consolidated', {
        experimentId: context.experimentId,
        evolutionId: result.evolutionId,
        library: config.library,
        processedRefs,
      });
      return result;
    },
  });
}
