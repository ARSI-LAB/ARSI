# Reflection guide

English | [简体中文](reflection_zh.md) · [Getting started](../getting-started.md)

Reflection can revise plugin settings, resources and implementations, Policy steps, State and triggers during a run. The Runtime validates each revision before activating it.

## Enable Reflection

Reflection is off by default. Choose one of these settings in the Recipe.

- `reflection: true` enables tuning with the Policy’s preset trigger, evidence filters, scalar limits and budget, if provided.
- `reflection: { configFile: ./reflection.yaml }` replaces the preset. Use this file to authorize edits to resources, plugins or the Policy. The path is relative to the Recipe.

### Built-in Policy defaults

| Policy | Preset |
| --- | --- |
| `policy.wikiskill` | Training evidence excludes `baseline`, `baseline_score`, `validate` and `test`. |
| `policy.gym-rsi` | Training evidence excludes `baseline`, `baseline_score`, `validate` and `promotion`. |
| `policy.harness2` | Execution evidence after every third task with a 3600-second timeout. |
| `policy.gepa` | Training evidence from `proposal` and `proposal_evaluation`. |
| `policy.operator-search` | Use cumulative training evidence after every third `before_metrics_proposal` match. Counting starts in metrics round 2. Tune `historyWindow` (nonnegative integer) and `embedding.similarityThreshold` (0–1). |
| `policy.parameter-agent`, `policy.parameter-grid`, `policy.parameter-optuna` | Runtime defaults, including `loop` and training evidence. |

## Configuration file reference

Default discovery inspects business plugin bindings. Marking a field in the Policy's own configuration schema does not make it an editable plugin setting. If no targets are available, the Runtime records a skipped cycle with `no editable configuration`.

Omitting `targets` allows edits to settings marked `x-rsi-tunable: true`. Setting `targets` replaces this default. Include `config: '*'` to keep all tunable settings editable. Paths resolve relative to the configuration file. See the [configuration schema](../../../src/contracts/runtime-evolution.ts).

This example grants access to the local resources of both Harness² Proposers.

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
| `trigger` | No | Object | `{ on: 'loop', every: 3 }` | Serial Policy boundary and cadence for running Reflection. |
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
| `targets.policy` | No | `true` | Edit YAML steps and output in `policy/flow.json` or revise [TS code](writing-policies.md#write-a-typescript-policy) in `policy/policy.ts`. |
| `targets.state` | No | `true` | Add typed fields and initialization rules in `policy/state.json`. Changing a writing step also requires `policy`. |
| `targets.triggers` | No | Nonempty list of `reflection` or `memory` | Edit only those enabled modules' rules in `policy/triggers.json`. |
| `targets.plugins.create` | No | `true` | Add a plugin and use it in the flow. Enable `targets.policy` and grant `evolutionScope.plugins.create` in the Recipe. |
| `targets.plugins.bindings` | No | Binding names mapped to lists of `modify` or `replace` | Allow edits or replacements within the Recipe’s `evolutionScope.plugins.bindings`. |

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

This configuration runs Reflection before every third call to `repair`. An accepted revision applies to that call.

```yaml
trigger: { on: before-step, step: repair, every: 3 }
targets:
  config:
    repairer: [/rules/enabled]
  include:
    repairer: [prompt]
  policy: true
  state: true
  triggers: [reflection]
```

In `policy/flow.json`, steps inserted after `boundary` can run on the current visit. Steps inserted before it run on the next visit. Completed results are retained. Changed triggers start counting at the next boundary.

The Runtime supplies initial `editConstraints.evolutionPermissions` in each Reflection input. The built-in Agent also sees it in the task message and `context/input.json`. Check resource operations, Policy, State, triggers, restore and plugin grants independently. `candidate/manifest.json` describes only resources and configuration. Official evaluation stays immutable.

Use `policy_inspect`, `policy_validate` and `policy_diff` to review the draft. A null `plugins` disables development. When available, `plugin_inspect` reports permitted contracts, per-binding modes, service and evidence grants, immutable bindings and `remainingSlots` after retained and staged additions. Check `canAddBinding` and refresh the draft ID and snapshot before each `plugin_scaffold` and `plugin_bind`. Run `plugin_build`, `plugin_test` and `plugin_validate` on the source before binding it. Inspect `plugin_diff` after binding. The Runtime rechecks the actual edits and grants at submission.

On POSIX systems you can keep a restrictive `umask` such as `077`. The Runtime applies the declared file modes when it stages a plugin draft. It checks both the contents and the mode of `candidate/plugins/changes.json`. Leave this file unchanged and run `plugin_bind` again after editing the plugin source.

To restore an earlier revision, set `revisionRef` in `policy/restore.json` to an ancestor listed in `policy/inspect.json` and make no other edits. Rollback preserves completed work, usage and Memory. Reactivated State fields retain their last values.

### Share training analysis with a Proposer

The built-in Reflection prompt asks the Agent to check whether earlier edits changed later behavior and compare prompts, Policy, State, plugins and leaving the draft unchanged. Creating a plugin is optional.

For a Policy call to `contract.proposer`, the optional `observations.trainingAnalysis` object accepts `evidenceRefs` and at least one nonempty list of strings from `failureClusters`, `severeRegressions`, `recurringFailures`, `previousAttempts` and `recommendedDirections`. The whole object has an 8192-byte UTF-8 JSON limit. Every reference must identify a successful training measurement of the proposal parent, belong to the experiment and occur in the proposal's own `evidenceRefs`. The Runtime checks the training split and recipient's evidence permissions. Observations grant no new access.

- For one proposal, Reflection with flow access can set the literal object in `policy/flow.json` under `with.observations.trainingAnalysis`. Copy exact references visible in the current Reflection training summary. The Runtime checks the active revision and drops the literal when none of its references apply to a later proposal. Other observations remain available.
- For repeated analysis, a dynamic plugin can read the cited evidence and return `{ trainingAnalysis: { sourceCallId: context.callId, evidenceRefs, failureClusters } }`. Pass the entire value through `${{ steps.diagnose.output.trainingAnalysis }}` if the step is named `diagnose`. The Runtime checks the upstream call, Policy revision, exact output and authorized read receipts for that attempt.

The file-editing Agent reads the object in `context/input.json`. It should verify findings against training evidence. Reflection's final reply stays in the revision record. Strategy export removes experiment-specific literal findings and preserves expressions that compute fresh analysis. The Runtime verifies provenance and access. It cannot establish that an interpretation is correct.

### `trigger` fields

With the default cadence, Reflection first runs on the third matching boundary. A shorter run can finish without a revision. For a TypeScript Policy, `loop` counts completed checkpoints. To count only a named checkpoint, set `trigger: { on: after-step, step: round-end }` in the Reflection file. Omit `every` to keep the default of 3.

| Field | Required | Allowed values | Default | Behavior |
| --- | --- | --- | --- | --- |
| `trigger.on` | No | `loop` \| `before-step` \| `after-step` | `loop` | `loop` counts completed iterations across top-level loops, including `break` and `continue`. With no top-level loop it matches once before final output evaluation. Declared loops with zero iterations contribute no matches. Step triggers run before input evaluation or after the step result commits, respectively. |
| `trigger.every` | No | Integer `>= 1` | `3` | Run on every *N*-th matching boundary (for example, `every: 2` runs on matches 2, 4, 6, ...). |
| `trigger.step` | Conditional | Nonempty step ID string | None | Required for `before-step` and `after-step`, forbidden for `loop`. Must identify one unique serial step. A parallel `foreach` can only be targeted as a whole. |

Memory runs before Reflection when both match the same boundary.

### `evidence` fields

| Field | Required | Allowed values | Default | Behavior |
| --- | --- | --- | --- | --- |
| `evidence.view` | No | `'training'` \| `'execution'` \| `'training-summary'` | `'training'` | `training` combines authorized feedback in `context/evolution/training-summary.json` with redacted execution files, call records, eligible child Agent diagnostics and workspaces.<br>`execution` omits scoring feedback.<br>`training-summary` provides compact call summaries, bounded previews and authorized feedback.<br>See [Evidence](../concepts/architecture.md#evidence). |
| `evidence.window` | No | `'incremental'` or `'cumulative'` | `'incremental'` | Cumulative mode reselects completed calls up to the current trigger across earlier rounds in the same experiment and Policy scope. Binding, step, visibility and byte limits still apply. |
| `evidence.includeBindings` | No | Unique `string[]` of Policy binding names and/or `'memory'` | All Policy bindings, plus `'memory'` when Memory is enabled | Restrict observed primary calls to the listed bindings. Explicitly listing `'memory'` requires Memory to be enabled. |
| `evidence.excludeBindings` | No | Unique `string[]` of Policy binding names and/or `'memory'` | None | Exclude calls from the listed bindings. A shared Reflection file may list `'memory'` in `excludeBindings` even when a Recipe disables Memory. |
| `evidence.includeSteps` | No | Unique `string[]` of Policy step IDs | All Policy steps | Restrict observed Policy calls to the listed steps (does not filter Memory update receipts). |
| `evidence.excludeSteps` | No | Unique `string[]` of Policy step IDs | None | Exclude Policy calls from the listed steps (for example, validation or test splits). |

The Runtime checks `taskId` and `taskIds` against the configured dataset splits. If an ID also appears in training, validation, test and holdout restrictions take precedence in both Reflection and Memory. The Runtime withholds the entire evaluation if any of its tasks are protected. Restrictions also apply to results derived through other steps, State or measurement references.

**Follow a training proposal**

In `context/evolution/index.json`, follow `trainingInputs` from a proposal to the parent's authorized AgentBench measurements. `trainingResults` lists visible training measurements of its output with a recorded dependency on the proposal. Check `comparisons.json` for the corresponding candidate changes. A `training-receipt` exposes only a scoped observation when selection or other dependencies prevent access to the full call. It does not authorize the original request, explanation, agent workspace or children. Its observation ID is local to the evidence view.

When the Runtime verifies an analyzer's successful reads and output at dispatch, `analysisSource` links to its observation. Check `trainingReads` and `deliveredTo` to trace delivery to the Proposer. This cannot establish model adoption or causal improvement. With default binding selection, a newly created analyzer can contribute a verified receipt. Explicit binding and step filters still apply.

`decision` records the proposal decision. For an evaluated change with diff projection enabled, follow `candidateChanges` to check the actual parent and child. A restricted analyzer call file may include the five categories of `trainingAnalysis` findings and `verifiedTrainingReads` when its inputs are authorized training measurements, the same attempt has matching read receipts and its output matches delivery. A missing evaluation or unchanged proposal cannot establish a gain.

When offered, call `evidence_read` with a `measurementRef` and `itemId` from the authorized training evidence to inspect one item in more detail. The tool accepts only matching pairs from the current snapshot, including when Memory is disabled. Each response uses the existing training summary projection and byte limit. Execution-only views have no such tool. Online selection can still influence the next parent. Use disjoint splits and defer selection until the candidate pool is frozen when the experiment requires zero validation feedback.

For a same-item comparison, add `compareTo` with another measurement from the same snapshot. Both sides must share the evaluator configuration and score definition and have successful scores for that item. The tool reads each side and returns both references and scores plus the current score minus the reference score. Use cumulative windows for earlier rounds. Same-item observations across batches are diagnostic only and cannot establish causality or select a winning batch.

**Memory and held-out data**

`excludeBindings: [memory]` removes consolidation receipts from the evidence window. With Memory enabled, Reflection can query both layers. The Runtime records activated changes automatically. Set `session.writers.reflection: true` in the Memory configuration for optional notes. Use separate libraries for isolated workloads. Empty Reflection windows skip generation.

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
| `budget.evidenceBytes` | No | Integer `>= 1` | No module-level cap | Maximum bytes in the projected evidence snapshot. The runtime limits projected files to 64 MiB and omits oversized artifacts from inline previews. Smaller configured limits take precedence. Original artifacts remain stored. |

Experiment-level Recipe budgets and Agent backend timeouts still apply; see [Limits and budgets](configuration.md#limits-and-budgets).

Reflection processes authorized execution files one at a time. The default `training` view includes files that fit and records omissions in the evidence index. In `training-summary`, previews share the projection budget with feedback and the index. Use `budget.evidenceBytes` to lower the 64 MiB ceiling. On resume, Reflection reuses the saved snapshot for the same invocation. Later invocations use earlier snapshots to identify calls already observed.

## Integrate a custom plugin with Reflection

1. In the plugin’s [`configSchema`](writing-plugins.md#configschema), mark non-sensitive settings such as `enabled: { type: 'boolean', 'x-rsi-tunable': true }`. Use `x-rsi-path` for editable files and directories.
2. Set initial values in the Policy or Recipe or supply schema defaults. The Recipe can narrow access with `targets.config`, constrain scalars with `targets.parameters` and grant file edits with `targets.include`.
3. Read the revised configuration in `create(config, context)` so subsequent calls use the new values.

If you implement `contract.reflection`, return the input `draftId` unchanged whenever it is present.

## Execution outcomes and persistence

`reflection.agent` edits the selected resources under `candidate/`. The Runtime verifies resource ownership and the revised binding configuration before activation.

| Status | Meaning |
| --- | --- |
| `activated` | Validated edits were saved as a joint revision, materialized under `.rsi/experiments/<experiment-id>/revisions/<revision-id>/resources/`, and activated for all affected bindings (`changedBindings`). |
| `no-change` | The proposal made no effective changes. Active revisions stay unchanged. |
| `skipped` | No editable settings or usable observations. The generator did not run. |
| `rejected` | Generator failed, timed out locally, or proposed invalid edits (such as editing outside `targets`, deleting files, changing file permissions, or writing non-UTF-8 content). Existing active revisions remain in effect and the experiment continues. |

Experiment cancellation, experiment-wide budget exhaustion, and critical persistence errors still stop the experiment. Versions and run results live under `.rsi/experiments/<experiment-id>/evolution/` (`revisions/`, `runs/`).

In the Dashboard, open **Reflection & Memory → Reflection** to compare revisions and inspect calls under each Policy. Plugins can report that they used a setting with `context.reportRevisionUse?.('/historyWindow')`. Run `arsi reflection evidence <experiment-id>` to check downstream use.

## Apply a revision to future experiments

### Start from an earlier strategy

Select an activated revision with `arsi reflection list <experiment-id>`. In the same store, specify the Policy ID and revision in the new Recipe. Use `overrides.bindings` to replace imported settings.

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

To export a single plugin, add `--binding <alias>` and load it with `bindings.<alias>.package`. New experiments initialize State from the strategy and use the new Recipe’s permissions and budget.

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

To restore the baseline, preview and apply the **Initial version**. Its preview compares every selected root with the current destination. Use `arsi reflection apply <initialRevisionID> --to ./baseline` to export the complete baseline. See [Memory](memory.md) for project libraries and sharing.
