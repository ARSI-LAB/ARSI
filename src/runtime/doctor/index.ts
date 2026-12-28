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

import { verifyBackend } from '../services/plugin-execution/executor.js';
import { NativeInputs } from '../loaders/native-inputs.js';
import { object } from '../../shared/json.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  DoctorBinding,
  DoctorContext,
  DoctorRegistry,
  DoctorReport,
  DoctorResult,
} from '../../contracts/index.js';
import {
  errorText,
  redactConfiguration,
  RuntimeCleanupInterruptedError,
} from '../../shared/errors.js';
import {
  createRuntime,
  type Runtime,
  type RuntimeOptions,
} from '../context.js';
import {
  pathContains,
  selectedResourceFields,
} from '../evolution/resources.js';
import { evolutionAgentBinding } from '../evolution/validation.js';
import { Recipe } from '../loaders/recipe.js';
import { ExperienceLibrary } from '../storage/experience-library.js';
import { readWatchdogPrompt } from '../loaders/watchdog-prompt.js';
import { withBindingInstance } from '../manager/instances.js';
import type { Registry } from '../registry/index.js';
import { openProbeRuntime } from './probe-runtime.js';
import {
  bindingReferenceRules,
  declaredPathRules,
  runDoctorRules,
} from './rules.js';
import {
  appendBindingResult,
  createFailureReport,
  redactDoctorReport,
} from './report.js';

export interface DoctorOptions
  extends Pick<
    RuntimeOptions,
    'pluginDirectories' | 'homeDirectory' | 'rootDirectory' | 'directory'
  > {
  signal?: AbortSignal;
  /** Read baseline artifacts from this experiment without writing to it. */
  native?: import('../loaders/native-inputs.js').NativeOptions;
  experimentId?: string;
}

/** Diagnose a Recipe using an owned Runtime. Failed checks are returned in the
 * report. Cancellation awaits Runtime disposal, then rejects with the signal reason
 * or an error carrying the interruption and cleanup cause. A bounded probe may
 * still be running after its 15-second cancellation grace period. */
export async function doctor(
  recipePath: string,
  {
    signal = new AbortController().signal,
    pluginDirectories,
    experimentId,
    native,
    homeDirectory,
    rootDirectory,
    directory,
  }: DoctorOptions = {},
): Promise<DoctorReport> {
  let runtime: Runtime;
  return runDoctor(recipePath, {
    signal,
    experimentId,
    native,
    openRuntime: async () =>
      (runtime = await createRuntime({
        pluginDirectories,
        homeDirectory,
        rootDirectory,
        directory,
      })),
    releaseRuntime: () => runtime.dispose(),
  });
}

export async function runDoctor(
  recipePath: string,
  {
    signal,
    experimentId,
    native,
    openRuntime,
    releaseRuntime,
  }: {
    signal: AbortSignal;
    native?: import('../loaders/native-inputs.js').NativeOptions;
    experimentId?: string;
    openRuntime(): Promise<Runtime>;
    releaseRuntime(): Promise<void>;
  },
): Promise<DoctorReport> {
  signal.throwIfAborted();
  let runtime: Runtime;
  try {
    runtime = await openRuntime();
  } catch (error) {
    signal.throwIfAborted();
    return createFailureReport('runtime.registration', error);
  }

  const cleanupFailures: Error[] = [];
  let result: DoctorReport | Error;
  let releaseFailure: Error | undefined;
  try {
    result = await doctorRecipe(runtime, recipePath, {
      signal,
      experimentId,
      native,
      cleanupFailures,
    });
  } catch (cause) {
    result = new Error('Doctor diagnostics failed', { cause });
  } finally {
    try {
      await releaseRuntime();
    } catch (cause) {
      releaseFailure = new Error('Doctor runtime disposal failed', { cause });
      cleanupFailures.push(releaseFailure);
    }
  }
  if (signal.aborted && cleanupFailures.length)
    throw new RuntimeCleanupInterruptedError(
      signal.reason,
      cleanupFailures.length === 1
        ? cleanupFailures[0].cause
        : new AggregateError(
            cleanupFailures.map((failure) => failure.cause),
            'Doctor cleanup failures',
          ),
    );
  signal.throwIfAborted();
  const report =
    result instanceof Error
      ? createFailureReport('doctor.runtime', result.cause)
      : result;
  if (releaseFailure)
    report.checks.push(
      ...createFailureReport('runtime.cleanup', releaseFailure.cause).checks,
    );
  return report;
}

/** Internal runner: never runs a Policy or writes to the invoking experiment store. */
export async function doctorRecipe(
  sourceRuntime: Runtime,
  recipePath: string,
  {
    signal = new AbortController().signal,
    cleanupFailures = [],
    experimentId,
    native,
  }: {
    native?: import('../loaders/native-inputs.js').NativeOptions;
    experimentId?: string;
    signal?: AbortSignal;
    cleanupFailures?: Error[];
  } = {},
): Promise<DoctorReport> {
  signal.throwIfAborted();
  const nativeInputs = new NativeInputs(
    native,
    experimentId ? sourceRuntime.manager.artifactsFor(experimentId) : undefined,
  );
  try {
    let recipe: Recipe;
    try {
      recipe = await Recipe.load(resolve(recipePath), sourceRuntime.registry, {
        rootDirectory: sourceRuntime.context.rootDirectory,
        runtimeDirectory: sourceRuntime.manager.directory,
        nativeInputs,
      });
      if (recipe.security.pluginRuntime)
        await verifyBackend(
          recipe.security.pluginRuntime.execution,
          signal,
          recipe.trust?.isolation,
        );
      await readWatchdogPrompt(recipe.sourcePath, recipe.watchdog);
    } catch (error) {
      signal.throwIfAborted();
      return createFailureReport('recipe.validate', error);
    }

    const redact = redactConfiguration({
      recipe: recipe.toJSON(),
      reflection: recipe.reflection?.config ?? {},
      memory: recipe.memory?.config ?? {},
    });
    const report: DoctorReport = {
      recipeId: recipe.id,
      checks: [{ id: 'recipe.validate', status: 'passed' }],
    };
    if (recipe.application.pluginId === 'application.harness') {
      const app = recipe.application.config;
      report.checks.push({
        id: 'harness.inputs',
        status: 'passed',
        details: {
          harness: app.harness ?? null,
          root: app.root ?? 'resources',
          ...(nativeInputs.metadata
            ? { installation: nativeInputs.metadata }
            : { baseline: app.baseline ?? null }),
          resources: app.resources ?? null,
          target: object(app.target).schema ?? null,
          operations: app.resourceOperations ?? null,
        },
      });
    }
    for (const name of recipe.disabledEvolution)
      report.checks.push({
        id: `${name}.status`,
        status: 'unchecked',
        reason: 'Not enabled for this Recipe.',
      });
    if (recipe.memory) {
      if (recipe.memory.dreaming === false)
        report.checks.push({
          id: 'memory.dreaming',
          status: 'unchecked',
          reason:
            'Automatic consolidation is disabled. Session recording and queries do not require a Dreaming Agent.',
        });
      const id = 'memory.library';
      try {
        const library = new ExperienceLibrary(
          sourceRuntime.manager.directory,
          recipe.memory.library,
        );
        const existing =
          library.read((state) => {
            for (const topic of state.topics)
              for (const observation of topic.observations)
                for (const ref of observation.evidence ?? [])
                  library.material(ref);
            return true;
          }) ?? false;
        report.checks.push({
          id,
          status: 'passed',
          details: { library: library.name, existing },
        });
      } catch (error) {
        report.checks.push({ id, status: 'failed', reason: errorText(error) });
      }
    }
    if (recipe.reflection) {
      const builtins = ['policies', 'plugins'].map((kind) =>
        fileURLToPath(new URL(`../../${kind}/`, import.meta.url)),
      );
      const protectedTarget = Object.entries(recipe.reflection.targets).some(
        ([name, target]) => {
          const binding = recipe.bindings[name]!;
          return selectedResourceFields(
            binding.definition.configSchema,
            binding.config,
            target.resources,
          ).some(({ reference }) =>
            builtins.some((root) => pathContains(root, reference)),
          );
        },
      );
      const editable =
        Object.keys(recipe.reflection.targets).length > 0 ||
        !!recipe.reflection.strategy ||
        !!recipe.reflection.plugins;
      report.checks.push({
        id: 'reflection.targets',
        status: editable ? 'passed' : 'unchecked',
        ...(!editable && {
          reason:
            'Reflection will skip generation: no editable configuration. Review the resolved tunable fields and authorized reflection.targets.',
        }),
        ...(protectedTarget
          ? {
              details: {
                note: 'Revisions activate in this experiment. Export built-in resources with arsi reflection apply <id> --to <directory>.',
              },
            }
          : {}),
      });
    }
    await checkBindings(
      sourceRuntime,
      recipe,
      report,
      signal,
      cleanupFailures,
      experimentId,
    );
    signal.throwIfAborted();
    return redactDoctorReport(report, redact);
  } finally {
    await nativeInputs.dispose();
  }
}

async function checkBindings(
  sourceRuntime: Runtime,
  recipe: Recipe,
  report: DoctorReport,
  signal: AbortSignal,
  cleanupFailures: Error[],
  experimentId?: string,
): Promise<void> {
  const bindings = getDoctorBindings(recipe, sourceRuntime.registry);
  const probeRuntime = await openProbeRuntime(
    sourceRuntime,
    signal,
    experimentId,
  );
  try {
    for (const [bindingIndex, binding] of bindings.entries()) {
      signal.throwIfAborted();
      const bindingContext = await probeRuntime.createBindingContext(
        bindingIndex,
        binding.name,
      );
      await checkBinding(
        {
          binding,
          recipe,
          registry: sourceRuntime.registry,
          runtime: bindingContext,
          directory: bindingContext.directory,
          signal,
        },
        report,
        cleanupFailures,
      );
    }
  } finally {
    for (const { id, error } of await probeRuntime.dispose()) {
      cleanupFailures.push(new Error(id, { cause: error }));
      if (!signal.aborted)
        report.checks.push({
          id,
          status: 'failed',
          reason: errorText(error),
        });
    }
  }
}

function getDoctorBindings(
  recipe: Recipe,
  registry: DoctorRegistry,
): DoctorBinding[] {
  // A read-only Recipe can retain the fallback Agent for explicit backfill.
  // Check it here only if Reflection also needs it to run this experiment.
  const readOnly = recipe.memory?.dreaming === false;
  const bindings: DoctorBinding[] = [
    recipe.application,
    ...Object.values(recipe.bindings).filter(
      (binding) =>
        binding.name !== evolutionAgentBinding ||
        !readOnly ||
        !!recipe.reflection?.agentBinding,
    ),
  ];
  for (const name of ['memory', 'reflection'] as const) {
    if (name === 'memory' && readOnly) continue;
    const module = recipe[name];
    if (module)
      bindings.push({
        name,
        pluginId: module.plugin,
        definition: registry.get(module.plugin),
        config: module.config,
      });
  }
  return bindings;
}

async function checkBinding(
  context: DoctorContext & { registry: Registry; recipe: Recipe },
  report: DoctorReport,
  cleanupFailures: Error[],
): Promise<void> {
  const { binding, signal } = context;
  const rules = [
    ...declaredPathRules(binding),
    ...bindingReferenceRules(context),
  ];
  const prerequisites = await runDoctorRules(rules, signal);
  appendBindingResult(report, binding, prerequisites);
  if (prerequisites.checks.some((check) => check.status === 'failed')) {
    appendBindingResult(report, binding, {
      checks: [
        {
          id: 'plugin',
          status: 'unchecked',
          reason:
            'Plugin diagnostics were not executed because a declared prerequisite failed. Fix it and rerun doctor.',
        },
      ],
    });
    return;
  }

  try {
    const bindingResult = await diagnoseBinding(
      context.registry,
      context,
      (failure) => cleanupFailures.push(failure),
    );
    signal.throwIfAborted();
    appendBindingResult(report, binding, bindingResult);
  } catch (error) {
    if (error instanceof RuntimeCleanupInterruptedError) throw error;
    signal.throwIfAborted();
    appendBindingResult(report, binding, {
      checks: [
        {
          id: 'script',
          status: 'failed',
          reason: `${errorText(error)} Plugin availability is unknown.`,
        },
      ],
    });
  }
}

export async function diagnoseBinding(
  registry: Registry,
  context: DoctorContext,
  onDisposeError?: (failure: Error) => void,
): Promise<DoctorResult> {
  const { binding, signal, directory } = context;
  try {
    const result = await withBindingInstance(
      registry,
      { plugin: binding.pluginId, config: binding.config },
      context.runtime.extend({ bindingId: binding.name, signal, directory }),
      'rsi/doctor',
      async (target, event, runtime) => {
        const rules = await target.serial(target, event, {
          ...context,
          runtime,
        });
        if (!rules) throw new Error('Doctor returned no check definitions.');
        return runDoctorRules(rules, signal);
      },
      onDisposeError,
    );
    return (
      result ?? {
        checks: [
          {
            id: 'plugin',
            status: 'unchecked',
            reason: `Binding ${binding.name}, implementation ${binding.pluginId}, has no doctor capability.`,
          },
        ],
      }
    );
  } catch (error) {
    // A failed asynchronous disposer suppresses an error from the diagnostic body.
    const disposal = error instanceof SuppressedError ? error.error : error;
    if (disposal instanceof RuntimeCleanupInterruptedError) throw disposal;
    signal.throwIfAborted();
    return {
      checks: [{ id: 'script', status: 'failed', reason: errorText(error) }],
    };
  }
}
