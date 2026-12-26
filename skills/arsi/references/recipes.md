# Recipes, Target and baseline

For a new comparison pair the [Recipe](../assets/minimal/recipe-ts.yaml) with a [local TS Policy](typescript-policy.md). See the example [Policy](../assets/minimal/policy.ts), [Target](../assets/minimal/target.yaml) and [plugin](../assets/minimal/baseline/plugins/instructions/package.json). All referenced resources are included in this skill.

| Recipe field       | Shape                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| schemaVersion, id  | `rsi.recipe/v1`, nonempty identity                                                                                                                                                   |
| application        | `{ plugin, config }`                                                                                                                                                                 |
| policy             | `{ id, config, input }` or `{ file: ./policy.ts }` with [explicit execution trust](typescript-policy.md)                                                                             |
| bindings           | Binding name → `{ plugin?, config? }`                                                                                                                                                |
| budget             | Numeric usage limits and durations                                                                                                                                                   |
| watchdog           | CLI and [SDK runs](programmatic.md) with file-backed plugins default to `basic`. Choose `{ mode: repair }` to allow private configuration changes or `false` to disable supervision. |
| memory, reflection | `false`, `true`, or `{ configFile: ./memory.yaml }` (see [advanced](advanced.md))                                                                                                    |

Omitting a module inherits `defaults.memory` or `defaults.reflection` from the Policy. When omitted in both, Memory is off for TS and uses built-in defaults for YAML. Reflection stays off. Set `memory: false` or `reflection: false` to disable a module. Setting `true` reuses the Policy's `configFile` if declared (or built-in defaults for Memory; for TS Policy editing, supply a Reflection file with `targets: { policy: true }`). Supplying `{ configFile: <path> }` completely replaces the Policy's file without merging nested fields; omitted fields inside that file use built-in defaults. Paths resolve relative to the declaring file.

Overrides recursively merge plain configuration objects when `plugin` is inherited or unchanged. Arrays, scalars and null replace their previous values; null is then checked by the final schema. Changing `plugin` replaces the binding and discards the old implementation configuration. A config-only override inherits the default implementation. The final binding must resolve a registered plugin matching the required contract. Keep `policy.config` (algorithm parameters), `policy.input` (call input) and binding config (implementation settings) distinct. Use [public schema lookup](plugins.md#discover-schemas-through-public-apis) when adapting a binding.

## Target

`application.harness.config` requires `target: { schema: path-or-object }` and exactly one of `baseline: { directory: path }` or `{ artifactRef: ref }`.

Target requires `schemaVersion: rsi.target/v1`, nonempty `id`, nonempty `entries`. Each entry requires `path`, `kind: file|directory`, nonempty `description`, and nonempty unique `changes` from `create`, `modify`, `delete`. Paths are normalized relative paths without `..` or symlinks. A file entry must already exist in baseline. For new files, use a directory entry with create permission, for example:

```yaml
- path: skills
  kind: directory
  description: Editable markdown skills
  changes: [create, modify, delete]
  include: ['**/*.md']
  content: { encoding: utf-8, minBytes: 1, maxBytes: 8192 }
```

This is an entry fragment inside `entries`. Optional `protected` globs prohibit changes even within an allowed entry. Optional `constraints` contains `maxChangedFiles` and `maxChangedBytes`. Per-call `editConstraints` can further narrow scope. New files must have mode 0644; mode changes and special files are rejected. The Application validates and seals edits after proposal.

## Plain files

For a custom evaluator that reads a plain file tree, try `application.harness` with `root: source` and no `harness` field. Put only the editable project copy and required source files in `baseline/`. An ordinary file like `baseline/rules.json` has Target path `rules.json`. Use the same relative path under `workspace.directory` in the proposer and under `execution.directory` inside the evaluator's `context.withInstance(input.candidateRef, 'harness', callback)`. Keep the fixed evaluation data and scoring code outside this tree.

```yaml
application:
  plugin: application.harness
  config:
    root: source
    baseline: { directory: ./baseline }
    target: { schema: ./target.yaml }
```

`root: project` packages source under `source/` alongside optional resources. `root: resources` is for native harness resources. Do not add a dummy plugin manifest to a plain file project.

## Native DSH resources

The baseline contains a plugin package with a JavaScript entry, a Cordis patch and an editable prompt. Use `application.harness` with `root: resources` and `harness: dsh`. The Target allows only the prompt to change. The Evaluator installs each candidate's plugin into an isolated DSH profile.

## Paths, models and budgets

Fields annotated `x-rsi-path: file|directory` resolve relative to their declaring Recipe or Policy file; names alone do not confer path behavior. Overrides retain origin per concrete schema path field, including fields inherited through recursive merges. Copy resources together and stay inside the host's resource bases.

`agent.pi` config uses `model`, `base_url`, `api_key`; the key must be an environment reference such as `${MODEL_API_KEY}`, never a literal secret. `${MODEL_NAME}` differs from Policy `${{ config.name }}` expressions. Not every string supports environment substitution. See the complete [runtime evolution recipe](../assets/evolution/evolution-recipe.yaml).

Set explicit `evaluationRuns`, `operations`, `elapsedWallMs`, `cleanupReserveMs`. Counts may be zero; durations are milliseconds and positive. Omitted limits are not zero. Include baseline calls, nested calls and calls from Memory and Reflection; rounds are not operation counts. `doctor` checks schemas, wiring and the prerequisites covered by each binding's `rsi/doctor` handler, including the DSH plugin lifecycle in temporary storage. Review each check's scope and any `unchecked` entries; a passing report does not establish experiment or benchmark success.
