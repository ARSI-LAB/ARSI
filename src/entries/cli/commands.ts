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

import type { NativeOptions } from '../../runtime/loaders/native-inputs.js';
import {
  installationOptions,
  registerNativeDelivery,
} from './native-delivery.js';
import { statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { aborted } from 'node:util';
import {
  Argument,
  Command,
  InvalidArgumentError,
  Option,
  type CommanderError,
} from 'commander';
import type { RuntimeEvolutionKind } from '../../contracts/runtime-evolution.js';
import type { Runtime } from '../../runtime/context.js';
import { backfillMemory } from '../../runtime/evolution/memory-backfill.js';
import { ExperienceLibrary } from '../../runtime/storage/experience-library.js';
import {
  exportMemory,
  importMemory,
} from '../../runtime/services/memory-transfer.js';
import { string } from '../../shared/json.js';
import { optionalFact } from '../../shared/optional-fact.js';
import { formatDoctorSummary } from '../../runtime/doctor/report.js';
import {
  evaluatorTracerUrl,
  startEvaluatorTracer,
} from './evaluator-tracer.js';
import {
  addLogOptions,
  attachWebLogging,
  executeWithLogging,
  logDashboardListening,
  logDoctorChecks,
} from './logging/command.js';
import type { LogOptions } from './logging/index.js';

export interface CommandOptions extends LogOptions {
  pluginDir: string[];
}

export interface CommandContext {
  signal: AbortSignal;
  interactive?: boolean;
  openRuntime(pluginDirectories: string[]): Promise<Runtime>;
  releaseRuntime(): Promise<void>;
  defaults?: CommandOptions;
  writeOut?(text: string): void;
  writeErr?(text: string): void;
  dispatch?(
    name: string,
    options: CommandOptions,
    execute: () => Promise<CommandResult>,
    experimentId?: string,
  ): Promise<CommandResult>;
  openShell?(options: CommandOptions): Promise<number>;
}

export interface CommandResult {
  exitCode: number;
  stdout?: string;
  experimentStatus?: string;
}

export async function runCommand(
  argv: string[],
  context: CommandContext,
): Promise<CommandResult> {
  let result: CommandResult | undefined;
  let commanderExit: CommanderError | undefined;
  const writeOut =
    context.writeOut ??
    ((text) => {
      process.stdout.write(text);
    });
  const writeErr =
    context.writeErr ??
    ((text) => {
      process.stderr.write(text);
    });
  const program = new Command('arsi')
    .description('Make everything rsi-able')
    .allowExcessArguments(false)
    .showHelpAfterError()
    .configureOutput({ writeOut, writeErr })
    .exitOverride((error) => {
      commanderExit = error;
      throw error;
    })
    .option(
      '--plugin-dir <directory>',
      'Load extensions from a directory (repeatable)',
      (value: string, previous: string[]) => [...previous, value],
      context.defaults?.pluginDir ?? [],
    )
    .addHelpText(
      'after',
      '\nRun facts are saved in .rsi/ under the current directory.\nExtensions load from ~/.arsi/plugins/<name>/index.mjs by default.\nEach plugin directory must contain index.mjs exporting register(registry, contracts).',
    );
  const commandOptions = addLogOptions(program, context.defaults);
  registerNativeDelivery(program, runJson, runStandalone);
  const recipeCommands = program
    .command('recipe')
    .description('Inspect Recipes and export bundled starters');
  recipeCommands
    .command('schema')
    .description('Show the standard Recipe declaration schema')
    .action((_options: unknown, command: Command) =>
      runStandalone(
        command,
        async () =>
          (await import('../../contracts/recipe.js')).recipeDeclarationSchema,
      ),
    );
  recipeCommands
    .command('inspect <recipe.yaml>')
    .description(
      'Validate a Recipe and show resolved bindings and limits without running doctor',
    )
    .action((file: string, _options: unknown, command: Command) =>
      runJson(command, (runtime) => inspectRecipe(file, runtime)),
    );
  recipeCommands
    .command('export <id>')
    .description(
      'Copy a bundled Recipe and its resources without starting a run',
    )
    .requiredOption(
      '--to <directory>',
      'New directory under an existing parent',
    )
    .action((id: string, options: { to: string }, command: Command) =>
      runStandalone(command, async () => {
        const { exportRecipe } = await import('./recipes.js');
        return exportRecipe(id, options.to);
      }),
    );
  program
    .command('policy')
    .description('Check trusted Strategy directories and Recipe bindings')
    .command('check <directory>')
    .description(
      'Type-check and load a trusted Strategy without starting an experiment',
    )
    .option(
      '--trust-strategy',
      'Authorize loading a trusted directory without a Recipe',
    )
    .option(
      '--recipe <file>',
      'Check the selected Policy, bindings and configuration',
    )
    .option(
      '--cases <file>',
      'Check trusted TS Policy branches with scripted inputs and scalar metrics (requires --recipe)',
    )
    .action(
      (
        file: string,
        options: { recipe?: string; cases?: string; trustStrategy?: boolean },
        command: Command,
      ) =>
        runJson(command, async (runtime) => {
          if (options.cases !== undefined && !options.recipe)
            throw new Error('--cases requires --recipe');
          const directory = resolve(
            basename(file) === 'policy.ts' ? dirname(file) : file,
          );
          if (options.recipe) {
            const checked = await inspectRecipe(options.recipe, runtime, {
              directory,
              cases: options.cases,
            });
            return {
              valid: true,
              id: checked.policy,
              digest: checked.policyDigest,
              ...(checked.cases && { cases: checked.cases }),
            };
          }
          if (!options.trustStrategy)
            throw new Error(
              'Checking a Strategy runs trusted code. Use --trust-strategy or --recipe with policyExecution.trust: strategy.',
            );
          const { loadStrategyDirectory } = await import(
            '../../runtime/loaders/strategy-directory.js'
          );
          const loaded = await loadStrategyDirectory(
            directory,
            runtime.registry,
            {
              trust: 'strategy',
              runtimeDirectory: runtime.manager.directory,
              check: true,
              signal: context.signal,
            },
          );
          try {
            return {
              valid: true,
              id: loaded.policy.id,
              digest: loaded.policy.digest,
            };
          } finally {
            await loaded.registry.dispose();
          }
        }),
    );

  installationOptions(program.command('run <recipe.yaml>'))
    .description('Run or resume an experiment')
    .option('--id <experiment-id>', 'Set the experiment ID')
    .option('--resume', 'Resume an experiment using a compatible Recipe')
    .option(
      '--replace-strategy <directory>',
      'Check and replace the active Strategy on resume',
    )
    .option(
      '--allow-native-auth-in-docker',
      'Allow personal credentials in trusted local Docker tasks during this run',
    )
    .action(runExperiment);
  installationOptions(program.command('doctor <target> [name]'))
    .description('Check a Recipe, agents, or agent <name> [--model]')
    .addHelpText(
      'after',
      '\n  arsi doctor <recipe.yaml>\n  arsi doctor agents\n  arsi doctor agent codex --model',
    )
    .option('--model [id]', 'List visible Codex models or check a catalog ID')
    .option(
      '--id <experiment-id>',
      'Read baseline artifacts from this experiment',
    )
    .option('--json', 'Output the full report as JSON')
    .action(runDoctorCommand);
  program
    .command('list')
    .description('List experiments, bundled recipes, plugins, or policies')
    .addArgument(
      new Argument('[kind]').choices([
        'plugin',
        'plugins',
        'policy',
        'policies',
        'recipe',
        'recipes',
      ]),
    )
    .action(list);
  program
    .command('export-harness <experiment-id> <directory>')
    .description('Export a native Harness and a standalone evaluation file')
    .option(
      '--portable',
      'Interpret the first argument as a retained Evaluator run directory and extract its portable build',
    )
    .option(
      '--candidate <ref>',
      'Choose a specific candidate instead of the winner',
    )
    .action(
      (
        id: string,
        directory: string,
        options: { candidate?: string; portable?: boolean },
        command: Command,
      ) =>
        options.portable
          ? runStandalone(command, async () => {
              if (options.candidate)
                throw new Error('--portable cannot select a candidate');
              return (
                await import(
                  '../../plugins/shared/evaluator-adapter/harness-runtime.js'
                )
              ).exportPortableArtifact(id, directory);
            })
          : runJson(command, async ({ manager }) => {
              const { exportHarness } = await import(
                '../../runtime/manager/export-harness.js'
              );
              return exportHarness(manager, id, directory, options.candidate);
            }),
    );
  program
    .command('show <experiment-id>')
    .description('Show an experiment')
    .addOption(
      new Option(
        '--summary',
        'Show observed status, usage, limits and measurement outcomes',
      ).conflicts('checkpoint'),
    )
    .option(
      '--checkpoint',
      'Read committed partial output if the process did not save a terminal result',
    )
    .action(showExperiment);
  program
    .command('measurements <experiment-id>')
    .description('Read recorded candidate metrics and coverage')
    .option(
      '--items <measurement-ref>',
      'Read item metrics for one measurement',
    )
    .option('--offset <count>', 'Number of measurements to skip', '0')
    .option('--limit <count>', 'Page size (1–100)', '50')
    .action(
      (
        id: string,
        options: { offset: string; limit: string; items?: string },
        command: Command,
      ) =>
        runJson(command, ({ manager }) => {
          const offset = Number(options.offset);
          const limit = Number(options.limit);
          return options.items === undefined
            ? manager.observations.measurements(id, offset, limit)
            : manager.observations.metricRecords(
                id,
                offset,
                limit,
                options.items,
              );
        }),
    );
  program
    .command('history <experiment-id>')
    .description('Read committed experiment events after a sequence number')
    .option('--after <sequence>', 'Exclusive sequence cursor', '0')
    .option('--limit <count>', 'Page size (1–500)', '250')
    .action(
      (
        id: string,
        options: { after: string; limit: string },
        command: Command,
      ) =>
        runJson(command, async ({ manager }) =>
          manager.history(id, Number(options.after), Number(options.limit)),
        ),
    );
  program
    .command('attempts <experiment-id> <call-id>')
    .description('List call attempts in order or inspect one attempt')
    .option(
      '--attempt <attempt-id>',
      'Show the selected attempt with input and output previews',
    )
    .action(
      (
        id: string,
        callId: string,
        options: { attempt?: string },
        command: Command,
      ) =>
        runJson(command, async ({ manager }) =>
          options.attempt
            ? manager.observations.callDetail(id, callId, options.attempt)
            : manager.observations.attempts(id, callId),
        ),
    );
  program
    .command('cancel <experiment-id>')
    .description('Cancel an experiment')
    .action(cancelExperiment);
  program
    .command('cleanup [experiment-id]')
    .description(
      'Clean up a saved experiment or preview all experiments in this workspace',
    )
    .option(
      '--all',
      'Clean up all experiments in this workspace, skipping any in use',
    )
    .option(
      '--dry-run',
      'Preview eligible resources and reasons for retaining others',
    )
    .addHelpText(
      'after',
      '\nWith no ID or flags, cleanup previews the workspace. Checkpoints, results and logs are kept for --resume. Required images may be pulled or built again.',
    )
    .action(cleanup);
  const memory = registerSnapshotCommands(
    'memory',
    'versionID',
    'Memory ID',
  ).description(
    'Consolidate experiment calls and transfer local experience libraries',
  );
  memory
    .command('backfill <experiment-id>')
    .description('Review selected Sessions from a saved experiment')
    .option(
      '--config <file>',
      'Replace the saved Memory settings for this backfill',
    )
    .option(
      '--call <callId>',
      'Limit to this business call (repeatable)',
      (id: string, ids: string[] = []) => [...ids, id],
    )
    .option(
      '--dry-run',
      'Preview settings and source calls without writing, contacting Git, or running Agents',
    )
    .action(
      (
        id: string,
        options: { config?: string; call?: string[]; dryRun?: boolean },
        command: Command,
      ) =>
        runAction(command, async () => {
          const { manager } = await openRuntime();
          const report = await backfillMemory(manager, id, {
            signal: context.signal,
            config: options.config,
            callIds: options.call,
            dryRun: options.dryRun,
          });
          return {
            exitCode:
              report.status === 'cancelled'
                ? 130
                : report.status === 'rejected'
                  ? 1
                  : 0,
            stdout: JSON.stringify(report, null, 2) + '\n',
          };
        }),
    );
  for (const action of ['export', 'import'] as const) {
    const transfer = memory
      .command(action + ' <file>')
      .description(
        action === 'export'
          ? 'Export versioned topics and their referenced materials as JSON'
          : 'Import an exported experience library',
      )
      .option('--library <name>', 'Select the local library', 'default');
    if (action === 'import')
      transfer.option(
        '--replace',
        'Replace topics in a library that has never been shared',
      );
    transfer.action(
      (
        file: string,
        options: { library: string; replace?: boolean },
        command: Command,
      ) =>
        runJson(command, ({ manager }) => {
          const library = new ExperienceLibrary(
            manager.directory,
            options.library,
          );
          return action === 'export'
            ? exportMemory(library, resolve(file))
            : importMemory(library, resolve(file), options.replace);
        }),
    );
  }
  registerSnapshotCommands('reflection', 'revisionID', 'Revision ID');
  program
    .command('catalog')
    .description('Show registered contracts, plugins, and policies')
    .action((_options: unknown, command: Command) =>
      runJson(command, ({ registry }) => registry.catalog()),
    );
  program
    .command('dashboard')
    .description('Start the dashboard (localhost by default)')
    .option(
      '--public-read-only',
      'Listen on all IPv4 interfaces for read-only access',
    )
    .addOption(
      new Option('--tracer', 'Start the local Evaluator Tracer').conflicts(
        'publicReadOnly',
      ),
    )
    .option(
      '--port <port>',
      'Listening port (1..65535)',
      (value: string) => {
        const port = Number(value);
        if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
          throw new InvalidArgumentError('port must be 1..65535');
        return port;
      },
      4317,
    )
    .action(startDashboard);
  program
    .command('shell')
    .description('Open the interactive CLI')
    .action(openShell);

  function registerSnapshotCommands(
    kind: RuntimeEvolutionKind,
    idParameter: string,
    idLabel: string,
  ): Command {
    const group = program
      .command(kind)
      .description(`Inspect and apply ${kind} snapshots`);
    group
      .command('list [experiment-id]')
      .description(
        `List ${kind} snapshots${kind === 'memory' ? ' saved by earlier experiments' : ''}`,
      )
      .action((id: string | undefined, _options: unknown, command: Command) =>
        runJson(command, ({ manager }) =>
          manager.snapshots(kind).list(id || undefined),
        ),
      );
    if (kind === 'reflection')
      group
        .command('evidence <experiment-id>')
        .description('Show revision use and independent evaluation results')
        .action((id: string, _options: unknown, command: Command) =>
          runJson(command, ({ manager }) => manager.observations.adaptive(id)),
        );
    if (kind === 'reflection')
      group
        .command('export <experiment-id>')
        .description('Export an editable Strategy to a new directory')
        .requiredOption('--to <directory>', 'New directory for the Strategy')
        .option(
          '--revision <revision-id>',
          'Sealed Strategy revision (default: active)',
        )
        .action(
          (
            id: string,
            options: { to: string; revision?: string },
            command: Command,
          ) =>
            runJson(command, ({ manager }) =>
              manager.exportStrategy(id, options.to, options.revision),
            ),
        );
    for (const operation of ['show', 'apply'] as const) {
      group
        .command(`${operation} <${idParameter}>`)
        .description(
          `${operation === 'show' ? 'Preview' : 'Apply'} a ${kind} snapshot`,
        )
        .option('--to <directory>', 'Export to a dedicated directory')
        .action((id: string, options: { to?: string }, command: Command) => {
          if (!id) throw new Error(`${idLabel} is required`);
          return runJson(command, ({ manager }) =>
            manager.snapshots(kind)[operation](id, options),
          );
        });
    }
    return group;
  }

  function openRuntime(): Promise<Runtime> {
    return context.openRuntime(commandOptions().pluginDir);
  }

  function runJson(
    command: Command,
    execute: (runtime: Runtime) => unknown,
  ): Promise<void> {
    return runStandalone(command, async () => execute(await openRuntime()));
  }

  function runStandalone(command: Command, execute: () => unknown) {
    return runAction(command, async () => ({
      exitCode: 0,
      stdout: JSON.stringify(await execute(), null, 2) + '\n',
    }));
  }

  async function runAction(
    command: Command,
    execute: () => Promise<CommandResult>,
  ): Promise<void> {
    if (!context.dispatch) {
      result = await execute();
      return;
    }
    const name = commandPath(command);
    const experimentId =
      name === 'run' ? command.opts<{ id?: string }>().id : undefined;
    const target = name === 'run' ? command.args[0] : name;
    result = await context.dispatch(
      name,
      commandOptions(),
      () => executeWithLogging(target, context, execute),
      experimentId,
    );
  }

  function runExperiment(
    file: string,
    {
      id,
      resume = false,
      replaceStrategy,
      allowNativeAuthInDocker,
      home,
      scope,
      executable,
    }: NativeOptions & {
      id?: string;
      resume?: boolean;
      replaceStrategy?: string;
      allowNativeAuthInDocker?: boolean;
    },
    command: Command,
  ): Promise<void> {
    if (resume && !id) command.error('--resume requires --id');
    return runAction(command, async () => {
      const { manager } = await openRuntime();
      const { executeRun } = await import('./run/index.js');
      const experiment = await executeRun(manager, resolve(file), {
        native: overrides({ home, scope, executable }),
        ...(allowNativeAuthInDocker && { allowNativeAuthInDocker }),
        id,
        resume,
        ...(replaceStrategy ? { replaceStrategy } : {}),
        signal: context.signal,
        logging: context.dispatch !== undefined,
      });
      return {
        exitCode: 0,
        experimentStatus: string(experiment.status, 'experiment status'),
        stdout: context.interactive
          ? undefined
          : JSON.stringify(experiment, null, 2) + '\n',
      };
    });
  }

  function runDoctorCommand(
    recipePath: string,
    name: string | undefined,
    {
      model,
      json = false,
      id,
      home,
      scope,
      executable,
    }: NativeOptions & {
      json?: boolean;
      id?: string;
      model?: boolean | string;
    },
    command: Command,
  ): Promise<void> {
    return runAction(command, async () => {
      if (recipePath === 'agents' || recipePath === 'agent') {
        if (id || home || scope)
          throw new Error('--id, --home and --scope require a Recipe');
        if (
          recipePath === 'agents' &&
          (name || model !== undefined || executable)
        )
          throw new Error('Use arsi doctor agent <name> for a single agent');
        if (recipePath === 'agent' && !name)
          throw new Error('Expected arsi doctor agent <name>');
        const { diagnoseAgents } = await import('./agent-doctor.js');
        const { registry } = await openRuntime();
        return diagnoseAgents(registry, {
          name,
          model,
          executable,
          json,
          signal: context.signal,
        });
      }
      if (name !== undefined || model !== undefined)
        throw new Error(
          'Use arsi doctor agent codex --model for model discovery',
        );
      const { runDoctor } = await import('../../runtime/doctor/index.js');
      const report = await runDoctor(recipePath, {
        native: overrides({ home, scope, executable }),
        experimentId: id,
        signal: context.signal,
        openRuntime,
        releaseRuntime: context.releaseRuntime,
      });
      logDoctorChecks(report);
      return {
        exitCode: report.checks.some(({ status }) => status === 'failed')
          ? 1
          : 0,
        stdout: json
          ? JSON.stringify(report, null, 2) + '\n'
          : formatDoctorSummary(report, recipePath),
      };
    });
  }

  async function inspectRecipe(
    file: string,
    { registry, manager }: Runtime,
    check?: { directory: string; cases: string | undefined },
  ) {
    const { Recipe } = await import('../../runtime/loaders/recipe.js');
    const recipe = await Recipe.load(resolve(file), registry, {
      rootDirectory: manager.rootDirectory,
      runtimeDirectory: manager.directory,
      expectedStrategyDirectory: check?.directory,
      checkStrategy: !!check,
      signal: context.signal,
    });
    try {
      const cases =
        check?.cases !== undefined
          ? await (
              await import('./policy-cases.js')
            ).checkPolicyCases(recipe, resolve(check.cases), context.signal)
          : undefined;
      // Plugin settings and Policy inputs can contain private data.
      return {
        ...(cases && { cases }),
        id: recipe.id,
        application: recipe.application.pluginId,
        policy: recipe.policy.id,
        policyDigest: recipe.policy.digest,
        bindings: Object.fromEntries(
          Object.entries(recipe.bindings).map(([name, binding]) => [
            name,
            binding.pluginId,
          ]),
        ),
        budget: recipe.budget,
        watchdog: recipe.watchdog && recipe.watchdog.mode,
        memory: Boolean(recipe.memory),
        reflection: Boolean(recipe.reflection),
      };
    } finally {
      await recipe.localRegistry?.dispose();
    }
  }

  function list(
    kind: string | undefined,
    _options: unknown,
    command: Command,
  ): Promise<void> {
    if (kind === 'recipe' || kind === 'recipes')
      return runStandalone(command, async () =>
        (await import('./recipes.js')).listRecipes(),
      );
    return runJson(command, async ({ manager, registry }) => {
      if (!kind) {
        const { includeWatchdogStartups } = await import(
          '../../runtime/services/observation.js'
        );
        return includeWatchdogStartups(manager.facts, await manager.list());
      }
      const { describeCatalog } = await import('./catalog.js');
      const catalog = await describeCatalog(registry);
      return kind === 'plugin' || kind === 'plugins'
        ? catalog.plugins
        : catalog.policies;
    });
  }

  function showExperiment(
    id: string,
    options: { checkpoint?: boolean; summary?: boolean },
    command: Command,
  ): Promise<void> {
    return runJson(command, async ({ manager }) => {
      if (
        options.summary ||
        ((await optionalFact(manager.facts, 'watchdog-startups', id)) &&
          !(await optionalFact(manager.facts, 'experiments', id)))
      ) {
        return manager.observations.overview(id, {
          includeMeasurementCounts: options.summary,
        });
      }
      return manager.get(id, options);
    });
  }

  function cancelExperiment(
    id: string,
    _options: unknown,
    command: Command,
  ): Promise<void> {
    return runJson(command, async ({ manager }) => {
      await manager.cancel(id);
      return { id, cancellationRequested: true };
    });
  }

  function cleanup(
    id: string | undefined,
    { dryRun = false, all = false }: { dryRun?: boolean; all?: boolean },
    command: Command,
  ): Promise<void> {
    if (id !== undefined && all)
      command.error('--all cannot be combined with an experiment ID');
    return runAction(command, async () => {
      const { manager } = await openRuntime();
      const { cleanupExperiment, cleanupWorkspace } = await import(
        './cleanup.js'
      );
      const report =
        id === undefined
          ? await cleanupWorkspace(manager, dryRun || !all, context.signal)
          : await cleanupExperiment(manager, id, dryRun, context.signal);
      const incomplete =
        'experiments' in report
          ? report.experiments.some(
              ({ status }) => status === 'pending' || status === 'failed',
            )
          : report.results.some(({ status }) => status === 'pending');
      return {
        exitCode: context.signal.aborted ? 130 : incomplete ? 1 : 0,
        stdout: JSON.stringify(report, null, 2) + '\n',
      };
    });
  }

  function startDashboard(
    {
      port,
      publicReadOnly = false,
      tracer = false,
    }: { port: number; publicReadOnly?: boolean; tracer?: boolean },
    command: Command,
  ): Promise<void> {
    return runAction(command, async () => {
      if (!statSync('.rsi', { throwIfNoEntry: false })?.isDirectory())
        throw new Error(
          'Dashboard requires a .rsi directory in the current working directory. Run it from your experiment workspace.',
        );
      const directory = resolve('.rsi');
      const { createServer } = await import('../web/server.js');
      const tracerUrl = tracer ? evaluatorTracerUrl : undefined;
      const server = await createServer(
        { directory, openRuntime },
        { publicReadOnly, tracerUrl },
      );
      attachWebLogging(server);
      try {
        const address = await server.listen({
          host: publicReadOnly ? '0.0.0.0' : '127.0.0.1',
          port,
        });
        if (tracer) await startEvaluatorTracer(directory);
        logDashboardListening(address, port, publicReadOnly, tracerUrl);
        await aborted(context.signal, server);
      } finally {
        await server.close();
      }
      return { exitCode: 0 };
    });
  }

  async function openShell(_options: unknown, command: Command): Promise<void> {
    if (!context.openShell)
      command.error(
        context.defaults
          ? 'Already in the interactive CLI'
          : 'The interactive CLI requires a terminal outside CI',
      );
    result = { exitCode: await context.openShell(commandOptions()) };
  }

  try {
    await program.parseAsync(
      argv.length ? argv : [context.openShell ? 'shell' : '--help'],
      { from: 'user' },
    );
  } catch (error) {
    if (commanderExit === undefined || error !== commanderExit) throw error;
    return { exitCode: commanderExit.exitCode === 0 ? 0 : 2 };
  }
  if (!result)
    throw new Error('Choose a subcommand; use --help for available commands');
  return result;
}

function commandPath(command: Command): string {
  return command.parent?.parent
    ? `${commandPath(command.parent)} ${command.name()}`
    : command.name();
}

function overrides({ home, scope, executable }: NativeOptions) {
  if (!home && !scope && !executable) return;
  return {
    ...(home ? { home: resolve(home) } : {}),
    ...(scope ? { scope } : {}),
    ...(executable ? { executable: resolve(executable) } : {}),
  };
}
