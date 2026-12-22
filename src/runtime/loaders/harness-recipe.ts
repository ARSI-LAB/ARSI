import type { JsonObject } from '../../contracts/json.js';
import { object, string } from '../../shared/json.js';
import { harnessBinding } from '../../plugins/shared/evaluator-adapter/harness-runtime.js';
import {
  readHarnessTemplate,
  type ProgramSelection,
} from '../../plugins/shared/evaluator-adapter/harness-template.js';
import {
  shortOptimization,
  greedyDeclaration,
  shorthandIdentity,
} from './greedy-recipe.js';

export type ResolvedHarness = Awaited<ReturnType<typeof readHarnessTemplate>>;

// Both syntaxes resolve original inputs exactly once. The lock later pins mutable releases.
export async function prepareHarnessRecipe(
  raw: JsonObject,
  sourcePath: string,
  selection?: ProgramSelection,
): Promise<JsonObject> {
  const short = shorthandIdentity(raw);
  const binding = short ? undefined : harnessBinding(raw);
  if (!short && !binding) return raw;
  const optimization = short ? shortOptimization(raw) : undefined;
  const app = binding?.app;
  if (binding && app) {
    app.harness ??= binding.name;
    if (app.resources !== undefined) app.root ??= 'project';
    // A full Recipe can already own a directory or artifact. Preserve its
    // projection and fixed Solver settings for the binding at lock time.
    if (app.baseline !== undefined || app.resources !== undefined) return raw;
  }
  const resolved = await readHarnessTemplate(
    binding?.config ?? raw.evaluation,
    sourcePath,
    selection,
  );
  const { name, project, runtime, config, role } = resolved;
  const target = {
    name,
    path: resolved.path,
    program: resolved.runtimeFile,
    sourceDirectory: project ? string(runtime.path) : undefined,
    sourceCommit: resolved.repositoryCommit,
    resourceCommits: resolved.resolved?.commits,
    skill: config.skills === 'disabled' ? undefined : role,
  };
  const { planHarnessTarget, bindHarnessInputs } = await import(
    '../builtins.js'
  );
  if (optimization)
    return greedyDeclaration(
      raw,
      optimization,
      resolved,
      await planHarnessTarget(optimization, target),
    );
  await bindHarnessInputs(object(app), target);
  return raw;
}
