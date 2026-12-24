# Reflection guide

English | [简体中文](reflection_zh.md) · [Getting started](../getting-started.md)

Reflection can tune plugin parameters, edit resource files or do both in a single revision. The Runtime validates proposals and creates plugin instances with the revised configuration. Subsequent calls record the acquired revision.

## Enable or override Reflection

Reflection is **off** unless the Recipe opts in. Memory has its own switch. Omitting `reflection` or setting it to `false` creates no Reflection calls or runs.

- Set `reflection: true` to edit tunable plugin settings. If present, the Policy preset supplies the trigger, evidence filters, scalar constraints and budget. It cannot authorize file edits.
- Set `reflection: { configFile: ./reflection.yaml }` to use a complete configuration relative to the Recipe. This replaces the preset. Copy any evidence filters, limits and trigger rules you need.

### Built-in Policy defaults

The following presets apply only after opt-in. No preset grants access to prompts or Skills. Some example Recipes explicitly grant file access in their own configuration.

| Policy | Preset |
| --- | --- |
| `policy.wikiskill` | Training evidence excludes `baseline`, `baseline_score`, `validate` and `test`. |
| `policy.gym-rsi` | Training evidence excludes `baseline`, `baseline_score`, `validate` and `promotion`. |
| `policy.harness2` | Execution evidence after each task with a 3600-second timeout. |
| `policy.gepa` | Training evidence from `proposal` and `proposal_evaluation`. |
| `policy.operator-search` | After `before_metrics_proposal` from metrics round 2 onward, use cumulative training evidence. Tune `historyWindow` (nonnegative integer) and `embedding.similarityThreshold` (0–1). |
| `policy.parameter-agent`, `policy.parameter-grid`, `policy.parameter-optuna` | Runtime defaults, including `loop` and training evidence. |

## Configuration file reference

Omit `targets` to allow only settings marked `x-rsi-tunable: true`. This also applies to files containing only a trigger, evidence filters or budget. Explicit `targets` replaces the default selection. Use `config: '*'` to keep the default settings alongside file grants. Paths in the file resolve relative to its directory. See the [runtime evolution schema](../../../src/contracts/runtime-evolution.ts).

For example, this configuration can change only the repairer's tunable array before every third repair. The revised instance handles that same call if the revision is accepted.

```yaml
trigger: { on: before-step, step: repair, every: 3 }
targets:
  config:
    repairer: [/rules/enabled]
```

This Harness²-style configuration grants access to the local resources of its two Proposers:

```yaml
trigger: { on: loop, every: 2 }
evidence: { view: execution }
targets:
  include:
    invariantProposer: '*'
    domainProposer: '*'
budget: { timeoutSeconds: 3600 }
```

### Top-level fields

| Field | Required | Type / Values | Default | Purpose |
| --- | --- | --- | --- | --- |
| `targets` | No | Object | Tunable plugin settings | Explicit grants must be nonempty. |
| `trigger` | No | Object | `{ on: 'loop', every: 1 }` | Serial Policy boundary and cadence for running Reflection. |
| `evidence` | No | Object | `{ view: 'training' }` | Evidence view and binding/step filters for each reflection window. |
| `goal` | No | Nonempty path string | Built-in [`reflection-agent/goals/generic/prompt.md`](../../../src/plugins/reflection-agent/goals/generic/prompt.md) | UTF-8 nonempty text file describing what Reflection should improve. |
| `implementation` | No | Object | `reflection.agent` (`contract.reflection`) | Select and configure the Reflection generator plugin. |
| `budget` | No | Object | `{}` (no local caps) | Per-invocation limits (`timeoutSeconds`, `evidenceBytes`). |

### `targets` fields

| Field | Required | Allowed values | Behavior |
| --- | --- | --- | --- |
| `targets.include` | For file edits | Nonempty map of `<bindingName>: '*' \| ['*'] \| string[]` | Grant access to configured local `x-rsi-path` resources. |
| `targets.exclude` | No | Map with the same selectors as `include` | Exclude selected resource fields. Excluding a binding with `'*'` or `['*']` conflicts with a parameter grant for that binding. |
| `targets.config` | No | `'*'` or binding names mapped to nonempty JSON pointer lists | Allow tunable scalars, objects or arrays. Pointers cannot overlap each other or `parameters`. |
| `targets.parameters` | No | Binding names mapped to pointers and JSON Schema constraints | Restrict configured tunable scalars. |
| `targets.policy` | No | `true` | Edit steps and final output in `policy/flow.json`. Policy ID, contracts, dependencies and binding set stay fixed. |
| `targets.state` | No | `true` | Add typed fields and initialization rules in `policy/state.json`. Changing a writing step also requires `policy`. |
| `targets.triggers` | No | Nonempty list of `reflection` or `memory` | Edit only those enabled modules' rules in `policy/triggers.json`. |

Per-binding selector syntax:

- `'*'` or `['*']`: Select all configured local `x-rsi-path` resources on that binding. On `proposer.agent`, this covers the main `prompt`, `messageTemplates`, `skills` directories and `subagents` role prompts. Remote URLs are skipped by wildcards; a wildcard with no local matches fails validation.
- `[field, ...]` (nonempty list of unique field names or JSON pointers starting with `/`, without `'*'`): Narrow access to specific `x-rsi-path` fields, such as `proposer: [prompt]`, `proposer: [promptsDirectory]`, `summarizer: [promptFile]`, or `proposer: ['/subagents/0/prompt']`. Selecting a collection field such as `skills` or `subagents` includes all configured `x-rsi-path` paths beneath it. Naming a field that is not in the plugin's `configSchema`, is not configured, or points to a remote URL fails validation.
- Each resource selected through `include` must be a regular local file or directory. Symbolic links are rejected.

**Shared and nested resources.** When two selected fields refer to the same file, Reflection edits one copy. A selected directory also covers selected files inside it. If the project is reached through a symbolic link, use the same path to the project for all fields that share a resource. For example, a proposer can use `prompts/` while a summarizer uses `prompts/summarize.md`. Editing that file reloads both bindings. Editing another file in the directory reloads only the proposer. Each accepted update produces one joint revision for the experiment, covering all affected bindings.

**Parameter-only tuning.** Suppose a custom `sampler` binding marks these three fields as tunable. This configuration authorizes a boolean switch, a choice of modes and a nested numeric setting without granting file access. The initial values must satisfy both the plugin and Reflection constraints.

```yaml
targets:
  parameters:
    sampler:
      /enabled: {}
      /mode: { enum: [fast, precise] }
      /sampling/temperature: { minimum: 0, maximum: 1 }
```

Use `{}` to inherit the plugin constraints. Additional restrictions can use `type`, `enum`, `const`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`, `minLength`, `maxLength` and `pattern`. Numeric bounds must stay within the plugin bounds. Select individual configured scalars, including array elements. Whole objects, arrays, resource paths and binding references cannot be edited as parameters.

**Joint edits.** This operator search example authorizes prompt and parameter changes in the same revision.

```yaml
targets:
  include: { proposer: [promptsDirectory] }
  parameters:
    proposer:
      /historyWindow: { minimum: 0, maximum: 20 }
      /embedding/similarityThreshold: { minimum: 0.4, maximum: 0.9 }
```

The Agent edits JSON pointers in `candidate/parameters/<binding>.json`. Optional settings may be added or removed under `config`. The Runtime verifies the entire plugin configuration and any Policy binding schema. Resource paths, binding references, credentials, environment and budget remain protected.

### Revise a running Policy

Use a Recipe-supplied configuration to authorize a joint edit. This example permits changing the flow, adding State, revising the repair prompt and rule list, and changing the Reflection trigger.

```yaml
trigger: { on: after-step, step: propose, every: 3 }
targets:
  config:
    repairer: [/rules/enabled]
  include:
    repairer: [prompt]
  policy: true
  state: true
  triggers: [reflection]
```

The editor receives a read-only `policy/inspect.json` with the current scopes, dependencies, editable categories and ancestor references. Keep every `boundary` separator in its original block. Insert steps on its right to run them on this visit. Steps inserted on its left first run on the next visit. A deleted completed step stays committed. A new check cannot depend on a skipped review, even in an optional branch. Keep active containers, selected branches and existing trigger and evidence targets valid.

The Runtime checks the final draft and each affected plugin before committing the complete revision. Custom Reflection plugins must echo the input `draftId` in the proposal when provided. It identifies the parent, execution boundary, grants and evidence. Changed triggers start counting at the next boundary. Unchanged rules retain their counts.

The built-in editor also supports rollback with configuration-only permission. If it receives `policy/restore.json`, it can request an earlier full revision by setting `revisionRef` to a listed ancestor and making no other edits. The Runtime rejects ambiguous continuation points. Rollback keeps committed work, consumption, Memory and the latest State. The active Policy sees only its fields. Reactivating a field restores its value. A retry uses the original Policy and bindings plus committed switches. File-only application cannot reproduce changes to flow, State or triggers.

For a strategy draft, the built-in Reflection Agent offers three read-only tools. Call each with `{}`. `policy_inspect` lists scopes, pending steps, available output names and permissions. `policy_validate` checks the current candidate. `policy_diff` reports changed declarations, files, affected bindings, new fields and the next steps in each active block. These previews do not activate a revision. The Runtime validates the captured final draft again before committing.

On resume, the local store reconstructs committed checkpoints and activations from experiment history. The history pins the exact call attempts and verified artifacts. Missing revision directories are recreated from the committed snapshot. Unexpected edits stop recovery. When both copies of a large State write are lost, the Runtime replays that pure step from earlier progress and requires the original digest before continuing. The history records the repair as `checkpoint.recovered`. A missing required receipt or an unconfirmed business call stops recovery pending reconciliation. Usage and completed external calls stay recorded. Partial output uses the active State view, including newly initialized fields and excluding fields hidden by rollback.

### `trigger` fields

| Field | Required | Allowed values | Default | Behavior |
| --- | --- | --- | --- | --- |
| `trigger.on` | No | `loop` \| `before-step` \| `after-step` | `loop` | `loop` counts completed iterations across top-level loops, including `break` and `continue`. With no top-level loop it matches once before final output evaluation. Declared loops with zero iterations contribute no matches. Step triggers run before input evaluation or after the step result commits, respectively. |
| `trigger.every` | No | Integer `>= 1` | `1` | Run on every *N*-th matching boundary (for example, `every: 2` runs on matches 2, 4, 6, ...). |
| `trigger.step` | Conditional | Nonempty step ID string | None | Required for `before-step` and `after-step`, forbidden for `loop`. Must identify one unique serial step. A parallel `foreach` can only be targeted as a whole. |

Memory runs before Reflection when both match the same boundary.

### `evidence` fields

| Field | Required | Allowed values | Default | Behavior |
| --- | --- | --- | --- | --- |
| `evidence.view` | No | `'training'` \| `'execution'` \| `'training-summary'` | `'training'` | `training`: combines authorized feedback in `context/evolution/training-summary.json` with redacted execution files, call records, eligible child Agent diagnostics and workspaces, and the updated Memory snapshot when available.<br>`execution`: full redacted execution files, call records, eligible child Agent diagnostics/workspaces, and Memory snapshot without scoring feedback. Use for verifier-blind Reflection.<br>`training-summary`: compact call summaries, bounded previews, authorized feedback, and only the Memory update receipt (no snapshot text).<br>See [Evidence](../concepts/architecture.md#evidence). |
| `evidence.window` | No | `'incremental'` or `'cumulative'` | `'incremental'` | Cumulative mode reselects completed calls up to the current trigger across earlier rounds in the same experiment and Policy scope. Binding, step, visibility and byte limits still apply. |
| `evidence.includeBindings` | No | Unique `string[]` of Policy binding names and/or `'memory'` | All Policy bindings, plus `'memory'` when Memory is enabled | Restrict observed primary calls to the listed bindings. Explicitly listing `'memory'` requires Memory to be enabled. |
| `evidence.excludeBindings` | No | Unique `string[]` of Policy binding names and/or `'memory'` | None | Exclude calls from the listed bindings. A shared Reflection file may list `'memory'` in `excludeBindings` even when a Recipe disables Memory. |
| `evidence.includeSteps` | No | Unique `string[]` of Policy step IDs | All Policy steps | Restrict observed Policy calls to the listed steps (does not filter Memory update receipts). |
| `evidence.excludeSteps` | No | Unique `string[]` of Policy step IDs | None | Exclude Policy calls from the listed steps (for example, validation or test splits). |

Runtime checks actual `taskId` and `taskIds` against the task splits in the Policy configuration’s `dataset`. It tracks dependencies through calls, control flow, State fields and measurement references. Reading all of State combines the sources of every visible field. Renaming a step preserves these restrictions. An independent training evaluation can be shared while its selection rationale stays withheld.

Reflection also checks the evidence windows and ancestors of observed Memory versions against its own permissions. Unknown sources, excluded results or broader views than an authorized `execution` view withhold the derived content. Use `excludeBindings: [memory]` to exclude Memory. Empty evidence windows skip the generator.

For operator search, training views include a round summary file when its summarizer, proposal, repairs, measurements and decision are in the authorized scope. Follow `summaryPath` in the call index. Completed profile feedback carries an `OPERATOR_PROFILE` diagnostic with measured kernel observations.

### `implementation` fields

| Field | Required | Allowed values | Default | Behavior |
| --- | --- | --- | --- | --- |
| `implementation.contract` | No | `'contract.reflection'` | `'contract.reflection'` | Public contract required of the selected plugin. |
| `implementation.ref` | No | Registered plugin ID | `'reflection.agent'` | Plugin implementing `contract.reflection`. |
| `implementation.config` | No | Plugin config object | `{}` | Configuration validated against the plugin's `configSchema` (see fields for `reflection.agent` below). |

Built-in `reflection.agent` accepts these fields under `implementation.config` (see [shared agent-editing schema](../../../src/plugins/shared/agent-editing/schema.ts)). It also includes a built-in `reflection-reviewer` subagent for delegating focused evidence checks:

| Field | Required | Allowed values | Default | Behavior |
| --- | --- | --- | --- | --- |
| `implementation.config.agentRef` | No | Declared `contract.agent` binding name | Sole Policy `contract.agent` binding, else `_evolutionAgent` | Select which Agent runs Reflection. When omitted, `reflection.agent` reuses the only `contract.agent` binding declared by the Policy; if the Policy declares zero or multiple `contract.agent` bindings, Runtime creates `_evolutionAgent` using built-in `agent.pi` (`MODEL_NAME`, `MODEL_ENDPOINT`, `MODEL_API_KEY`). |
| `implementation.config.prompt` | No | Nonempty file path string | Built-in [`reflection-agent/prompt.md`](../../../src/plugins/reflection-agent/prompt.md) | Custom instruction file telling Reflection how to analyze evidence and edit target resources. |
| `implementation.config.messageTemplates.default` | No | Local Markdown file path | Built-in task message | Override the task text. |
| `implementation.config.skills` | No | Array of directory path strings | `[]` | Local skill directories copied into `.agents/skills/` inside the Reflection Agent workspace. |

### `budget` fields

| Field | Required | Allowed values | Default | Behavior |
| --- | --- | --- | --- | --- |
| `budget.timeoutSeconds` | No | Integer `1`–`2147483` | No local cap | Maximum wall time in seconds for one Reflection invocation. |
| `budget.evidenceBytes` | No | Integer `>= 1` | No module-level cap | Maximum bytes in the projected evidence snapshot. |

Experiment-level Recipe budgets and Agent backend timeouts still apply; see [Limits and budgets](configuration.md#limits-and-budgets).

## Integrate a custom plugin with Reflection

1. In the plugin’s [`configSchema`](writing-plugins.md#configschema), mark non-sensitive settings such as `enabled: { type: 'boolean', 'x-rsi-tunable': true }`. Use `x-rsi-path` for editable files and directories.
2. Set initial values in the Policy or Recipe or supply schema defaults. The Recipe can narrow access with `targets.config`, constrain scalars with `targets.parameters` and grant file edits with `targets.include`.
3. Read the revised configuration in `create(config, context)` so subsequent calls use the new values.

## Execution outcomes and persistence

`reflection.agent` edits the selected resources under `candidate/`. The Runtime verifies resource ownership and the revised binding configuration before activation.

| Status | Meaning |
| --- | --- |
| `activated` | Validated edits were saved as a joint revision, materialized under `.rsi/experiments/<experiment-id>/revisions/<revision-id>/resources/`, and activated for all affected bindings (`changedBindings`). |
| `no-change` | The proposal made no effective changes. Active revisions stay unchanged. |
| `skipped` | No editable settings or usable observations. The generator did not run. |
| `rejected` | Generator failed, timed out locally, or proposed invalid edits (such as editing outside `targets`, deleting files, changing file permissions, or writing non-UTF-8 content). Existing active revisions remain in effect and the experiment continues. |

Experiment cancellation, experiment-wide budget exhaustion, and critical persistence errors still stop the experiment. Versions and run results live under `.rsi/experiments/<experiment-id>/evolution/` (`revisions/`, `runs/`).

In the Dashboard, open **Reflection & Memory → Reflection** to filter attempts by step, version or outcome. Each attempt has a stable identity and shows its trigger, cumulative count, duration, permissions, evidence reference and reason when available. A rollback retains its parent and restoration source. Pending activation or missing history leaves use unconfirmed.

**Show Policy graph** switches between the parent and the selected version. The graph opens the blocks active at the switch. Public read-only dashboards hide snapshot application controls. Nodes mark additions, changes, removals and the next step. The boundary lists completed and skipped steps for this visit. Configuration and resource comparisons use historical snapshots. **View Reflection call** opens the proposing call. Links in **Execution under this Policy** open exact business attempts. Return to their Policy and binding versions from **Call information**.

Plugins can call `context.reportRevisionUse?.('/historyWindow')` after consuming a setting or resource. Runtime retains only granted fields. The Dashboard distinguishes recorded calls, delivery and plugin-reported use. Assess improvements separately by comparing quality and cost.

With no records, the Dashboard distinguishes disabled Reflection from an enabled rule that has not fired. Older experiments without a recorded setting show an unknown status.

## Apply a revision to future experiments

### Start from an earlier strategy

Choose an activated revision with `arsi reflection list <experiment-id>`. Use either source below. Both require the matching registered Policy and compatible plugin identities. Keep the new experiment's Application, dataset, environment, credentials and budget in its Recipe.

```yaml
policy:
  id: policy.operator-search
  revision: revision-<64-hex-digits>
  overrides:
    bindings:
      proposer:
        config: { historyWindow: 5 }
```

For a separate store, run `arsi reflection export <revisionID> --to ./optimized-strategy` with a new directory. Copy that directory and select it relative to the new Recipe.

```yaml
policy:
  package: ./optimized-strategy
```

The package contains a digest-checked `strategy.json` with the flow, State declarations and initializers, trigger rules, binding identities, selected tunable settings and embedded resources. Review imported strategy contents as you would a Recipe. A digest checks integrity only. Keep credentials out of prompts and Skills. Selected resource lists retain their order and empty directories. Relative resource overrides resolve from the new Recipe. The exporter rejects detected local paths, experiment references, known credentials and common credential assignments.

Each experiment starts with fresh State and records its source in the definition lock. It inherits no candidates, measurements, progress, Memory or permissions. Omit conflicting binding values or replace imported fields explicitly in `policy.overrides.bindings`. Ordinary defaults cannot replace them. Reflection stays off until enabled in the new Recipe. Enabled modules validate historical triggers against the new Policy and reject conflicting explicit triggers. Resume uses the locked source and preserves progress.

### Export resource files only

If parameter values differ from the initial revision, `arsi reflection apply` rejects the entire revision, including any file edits. Inspect the parameter files in the `snapshot` returned by `arsi reflection show <revisionID>` and set them in the Policy or Recipe for future experiments.

Use `arsi reflection list <experiment-id>` to find a revision, newest first. A generated revision lists its affected bindings in `changedBindings`. Once all experiments in the same store have finished or been recovered, preview the cumulative changes with `arsi reflection show <revisionID>`. Use `arsi reflection apply <revisionID>` to write them to their recorded destinations.

> [!IMPORTANT]
> **Protected paths and in-place writes.** During an experiment, Reflection stores accepted revisions under `.rsi/` and hot-reloads the affected bindings for subsequent calls. The original files stay intact, including resources supplied by a built-in Policy.
>
> In-place `apply` refuses to overwrite the framework's `src/policies/` and `src/plugins/` trees, paths under `dist/`, `node_modules/`, `.rsi/` or `.git/`, the whole project root or a filesystem root. It also rejects a destination if the path itself or any ancestor is a symbolic link or Windows junction.
>
> A generated joint revision writes only resource roots whose contents or file modes differ from the initial snapshot. If only user-owned roots changed, an unchanged built-in root does not block their write-back. If a protected root changed, export the revision.

**To reuse a revised built-in resource in future experiments**

1. Run `arsi reflection show <revisionID> --to ./exported-resources`. Review the changes, use `sourceRoots` to identify each binding and resource, and check `destinations` for the actual export paths. In the Dashboard, open **Reflection & Memory → Reflection → Preview application**, enter the export directory, and select **Preview destination**.
2. Run `arsi reflection apply <revisionID> --to ./exported-resources` to export to a dedicated user-owned directory whose path contains no symbolic links or junctions. A revision with one directory root places its contents directly there. Bindings that share a root share its export path.
3. Edit the corresponding binding in `recipe.yaml` to point to the exported files or directories. For a Proposer, this might mean changing `prompt`, an entry in `skills`, or a role's `subagents[].prompt`. Later experiments can load and revise those copies in place.

**For repeated in-place updates**, put every resource you intend to evolve in a dedicated subdirectory of your own project when you first write the Recipe. Point the binding at those copies before starting the experiment. Run `arsi doctor recipe.yaml` and check `reflection.targets` for a built-in resource export notice. Use `reflection show` to verify the write destinations for a particular revision.

To restore the baseline, preview and apply the **Initial version**. Its preview compares every selected root with the current destination. Use `arsi reflection apply <initialRevisionID> --to ./baseline` to export the complete baseline. See [Memory](memory.md) for the shared experience directory.

## Plugin edit scope

Use `targets.plugins.create` and `targets.plugins.bindings` in the Recipe-selected file. Each mode (`modify` or `replace`) must be allowed by `evolutionScope.plugins.bindings`. Creation also requires `targets.policy` and `evolutionScope.plugins.create`. Freeze aliases or all copies of an implementation under `evolutionScope.plugins.immutable.bindings` or `implementations`. Reflection cannot grant itself additional rights.

### Develop a plugin in a draft

With an explicit plugin target, use `plugin_inspect` for the current `draftId` and `snapshot`. Refresh both after editing. Supply them to `plugin_scaffold` with an implementation ID and a contract, then edit the private files. Run `plugin_build`, `plugin_test` and `plugin_validate` with the same plugin and config. Each requires a tested build. Use `plugin_bind` with a binding name, plugin and config, then review `plugin_diff`. The host owns `plugins/changes.json`. Binding alone changes no active operation. Rebind after source edits.

To confirm use in one round, match the Revision's artifact digest to the loaded worker and its call receipt. Check the training reference, the new operation's output and the next Proposer's actual input. Official adoption needs its own validation decision.

### Bounded repair

The Runtime journals tested plugin registrations and records a repair request before dispatching Reflection. A repair receives the failed step, contract, source location when known, and input digest. It cannot edit Policy flow, State, the official protocol or recovery controls. Publication is reconciled with the active revision before retrying the same call. Use the [Watchdog guide](watchdog.md) for prerequisites.

### Export code

Run `arsi reflection export <revisionID> --to <directory>` for a committed strategy. Add `--binding <alias>` to write one plugin and its source tree. Code-bearing strategies use `rsi.strategy/v2` with one copy under `plugins/<digest>/` per unique package. Data-only strategies keep `rsi.strategy/v1`. File application refuses generated code. Exports contain source, tests, declared resources and dependency identities. Review source for private data before sharing. Destination experiments rebuild under local permissions and start from declared State.

The `permissions` result from `plugin_inspect` lists the allowed edit modes and service grants, exact approved dependencies and binding limit. It omits source directories and credentials. The Runtime checks the actual operation against the original grants. Usage evidence requires a downstream request after the producer finished. Matching status fields or a copied input alone leave usage unknown.

Validation checks earlier active plugin dependencies and their consumers together with the draft. Recovery reuses confirmed service writes for the same logical request. An unresolved write or a previously failed version blocks automatic replay.
