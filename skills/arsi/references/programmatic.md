# Embed the Runtime

The fully runnable [run.mjs](../assets/minimal/run.mjs) creates a host, loads extensions, assembles an experiment configuration ([Recipe](recipes.md)), awaits execution, checks facts and disposes in finally. Copy its entire directory as described in [quickstart](quickstart.md). For experiment preflight, run `arsi doctor <recipe.yaml>` in the intended environment with the same extension directories.

```js
import { resolve } from 'node:path';
import { createRuntime, Recipe } from 'arsi';
// Load the example extension into the host Runtime.
const runtime = await createRuntime({
  rootDirectory: process.cwd(),
  directory: resolve('.rsi'),
  pluginDirectories: [resolve('.rsi/skill-demo/extension')],
});
try {
  const path = resolve('.rsi/skill-demo/recipe.yaml');
  const recipe = await Recipe.load(path, runtime.registry);
  console.log({ recipeId: recipe.id, policyId: recipe.policy.id });
  const result = await runtime.manager.run(path, { id: 'embedded-01' });
  console.log(result);
  console.log(await runtime.manager.get('embedded-01'));
} finally {
  // Release the host even if loading or execution fails.
  await runtime.dispose();
}
```

Register in this host using `pluginDirectories` or the corresponding `runtime.registry` method. Use `registerApplication(definition)` for Applications, `registerOperation(definition)` for other plugins, and `registerPolicy(id, absolutePath)` for Policies. `runtime` exposes context, registry, manager and dispose; there are no recipes/definitions/runs/queries service facades. A separate CLI process does not inherit registrations.

With standard runtime services, `manager.run()` supervises experiments using built-ins and extensions loaded via `pluginDirectories`. The worker reloads those extensions on restart. Watchdog defaults to `basic` and also supports `repair`. Set `watchdog: false` for in-memory registrations or injected services that the worker cannot recreate.

Await `manager.run(path, options)` with the Recipe path as a string. Omit the second argument to use the defaults, or pass an object with the following fields.

- `id` is an experiment ID string. A new run without an ID uses the Recipe ID followed by a random suffix.
- `resume` is a boolean that defaults to `false`. Set it to `true` and supply the existing `id` to resume.
- `signal` is an optional `AbortSignal`. Abort its controller or await `manager.cancel(id)` to request cancellation. Observe completion and cleanup in either case.

`manager.get(id)` returns the record; `manager.list()` returns records. Read [recovery](cli.md#resume-an-existing-experiment) before resuming uncertain effects.

Use execution-scoped [services](runtime-services.md) inside plugins. Host context does not grant permission to create arbitrary experiment facts. Inspect records and artifacts with `manager.records(id)` and `manager.artifactsFor(id)`. Do not mutate facts directly.

## Stage handoff

Keep the selected `candidateRef` and its paired `measurementRef`. Use `runtime.manager.artifactsFor(id).materialize(candidate.artifactRef, destination)` to export the baseline to a new or empty directory. Symlinks are rejected. For another experiment, use `baseline.directory` or copy the artifact into its store before using `baseline.artifactRef`. A Policy shape change requires a new experiment ID. Record the prior selection because the new baseline has no inherited `parentRef`.

## Validation and error boundaries

`Recipe.load(path, runtime.registry)` checks Recipe/Policy configuration, registrations, contracts and enabled Memory and Reflection resources, returning the assembled definition without creating plugin instances. Doctor uses this loading path and creates a temporary instance for each binding whose declared local paths pass validation, invokes its optional `rsi/doctor` handler and disposes it. Its CLI report includes the results.

Neither Recipe loading nor doctor evaluates the final Policy input against `input_schema`; defaults may depend on the initialized Application. A Recipe with an invalid explicit `policy.input` can therefore load successfully and fail during `manager.run`. Doctor may also leave prerequisite checks `unchecked`, so zero failed checks does not guarantee execution success.

`manager.run` rejects on execution failure or cancellation rather than returning a failed record normally. When the experiment record has been persisted, `manager.get(id)` exposes its failed/cancelled status afterward. Earlier setup errors may leave no record. Catch the run rejection, inspect a known record if available, and always await disposal. For a deliberate bad-input test:

```js
await assert.rejects(
  runtime.manager.run(badRecipePath, { id: 'invalid-input-01' }),
  /policy\.input/,
);
```

Import `assert` from `node:assert/strict`; prepare the bad-input fixture before executing the test. Match the expected failure boundary, not an assumption that every invalid input is rejected by `Recipe.load` or doctor.
