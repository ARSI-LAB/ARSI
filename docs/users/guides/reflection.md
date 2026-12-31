# Evolve a TypeScript Strategy with Reflection

English | [简体中文](reflection_zh.md) · [Getting started](../getting-started.md)

Reflection can propose changes to the [Policy](writing-policies.md), its business plugins, bindings, configuration, tests and dependencies. This includes the business Evaluator. The Application manages the optimization target. Memory, Watchdog, Reflection itself and independent acceptance remain outside the editable Strategy.

## Enable Reflection

Reflection is off by default. Add the following field to your Recipe to enable it.

```yaml
reflection: true
```

Enabling Reflection allows the Runtime to load and execute generated revisions in the experiment worker with its host permissions. Use an isolated host for code you cannot trust. The dependency installer defaults to `permissions.dependencies: locked`. Changing the install policy requires a separate explicit grant in the Recipe. See [configuration](configuration.md).

Business bindings can reuse the managed services authorized at startup. Runtime checks their addresses and credential references together when checking, activating or restoring a revision. Reloading modules must provide the selected implementations. Runtime uses the saved configuration even if a factory now returns different defaults. These checks apply to managed calls. Native Node.js access still runs with host permissions.

## Configure timing and evidence

Set `reflection: { configFile: ./reflection.yaml }` in the Recipe to replace the Policy preset. Paths are relative to the file declaring them. Runtime excludes the Memory and Reflection files selected by the Recipe, their local plugin resources and the Reflection goal from drafts and exports, even when they share the Strategy directory. Keep business resources separate. This example assumes bindings named `proposer` and `evaluator`.

```yaml
trigger: { on: session-completed, every: 2 }
evidence:
  view: training
  window: incremental
  includeBindings: [proposer]
  excludeSteps: [validation]
budget:
  timeoutSeconds: 300
  evidenceBytes: 65536
```

- Reflection can edit the whole Strategy, including shared modules and all business plugins. A Reflection file containing the old `permissions` section is rejected. Remove that section only if you approve this scope. Evidence filters still control what the Agent can read.
- Without a preset the default interval is three normally completed Sessions. Failed or cancelled attempts do not count. Use `on: coordination` to also consider yields, checkpoints and explicit safe points. Steps group observations. They never schedule generation.
- The default evidence view is `training`. The other views are `training-summary` and `execution`. Include and exclude filters for bindings and Steps can only narrow authorized evidence. Exclusions win. Use `window: cumulative` for earlier material or keep the default `incremental`.
- Set `goal` to a local instruction file. `implementation.ref` selects a Reflection plugin, defaulting to `reflection.agent`. Its `implementation.config.agentRef` selects a binding backed by a registered Agent. Reflection keeps its initial Agent configuration even when the Strategy replaces or removes that business binding. The local time and evidence limits above share the enclosing experiment budget.

## Trace a training proposal

GEPA includes the `proposal` Step by default so Reflection can see an analyzer called directly inside it. Custom Step filters match exact paths. Include both the parent and the relevant child paths when you need both.

Start in `context/evolution/index.json`. A proposal's `trainingInputs` identify the parent’s visible AgentBench measurements. Follow `analysisSource` to the analyzer, then check `trainingReads` and `deliveredTo`. A `training-receipt` gives a limited observation when the complete call is unavailable. Its file can include verified findings from an analyzer that received only visible training measurements. Delivery alone cannot establish model use.

Check the proposal’s `decision` and the candidate diff in `comparisons.json`. The Strategy supplies a history of delivered calls. `trainingResults` lists subsequent training measurements of the output candidate that list the proposal in that history within the same Session attempt and Strategy revision. This association cannot establish causality. A later Session's evaluation remains independently visible when the window includes it.

When details are missing from `context/evolution/training-summary.json`, call `evidence_read` with the measurement’s `measurementRef` and an `itemSummaries[].id` as `itemId`. The tool returns a bounded projection for that item in the current snapshot. It works without Memory and is unavailable in the execution-only view. Use a cumulative window to review earlier Sessions. Compare a recurring item's scores and failed checks in the summary, then inspect the relevant measurements individually if needed.

With a limited evidence budget, the Runtime writes the latest training receipts before older call bodies. The index remains chronological. Large files can still be truncated.

Evidence filters apply to observations and focused reads. The editable Strategy still contains its configuration, including any task IDs declared in `config.json`.

## From evidence to activation

The built-in `reflection.agent` [instructions](../../../src/plugins/reflection-agent/prompt.md) and [default goal](../../../src/plugins/reflection-agent/goals/generic/prompt.md) ask the Agent to trace a limitation to its cause and consider changes to the search algorithm, data flow or plugins. The Agent can consult the [Runtime API reference](../../../src/plugins/reflection-agent/runtime-api.md) at `context/runtime-api.md` in its project. The file stays outside the editable `candidate/` directory and its contents are loaded into the model's context only when read. A custom prompt can point to the same path.

The Policy waits during generation. An empty window or a pending proposal skips generation. The Agent works in a separate copy. It can inspect changes with `diffStrategy`, run `checkStrategy`, fix diagnostics and check again. `testStrategy` runs the checked copy's `tests/**/*.test.ts` files on demand. Only `submitStrategy` seals the exact checked draft. Editing a file after checking requires another check.

A custom [Reflection plugin](../../../src/contracts/plugin-types/reflection.ts) receives `draftId`, a single `parentRevision`, the editable copy’s `resourceRef`, the goal, evidence references and edit constraints. It returns `{ status: 'edited' | 'no-change', reason: string }` to describe the draft. An edit without a successful `submitStrategy` leaves the Strategy unchanged. A submission that was already recorded survives a later plugin error. The failed call and the activation decision remain separately inspectable. When updating a custom plugin, replace the `parentRevisionRefs` map with `parentRevision`, use `edited` for draft changes and omit the old `proposal` field.

`ctx.yield()` offers a generation opportunity. `ctx.checkpoint()` also saves state. Neither activates a proposal. At `ctx.safePoint()` or normal Session completion the Runtime drains managed calls, saves progress and prepares the new graph from the latest state. A failed migration keeps the current revision. On success the old entry exits, its instances retire and the new `run(ctx)` starts with the migrated state. A submitted proposal alone cannot demonstrate that revised code ran. Inspect later calls and their revision IDs.

## Export and recover manually

Export the active revision to a fresh directory. To select another sealed version, look up its `revisionID` in `arsi reflection list search-01` and add `--revision <revision-id>` to the export command. Edit that copy before running the last two commands. Keep the Policy ID, entry location and locked boundaries unchanged. Only unfinished experiments support manual replacement. Review the edited code and dependencies before checking or loading the replacement.

```sh
arsi show search-01 --checkpoint
arsi reflection export search-01 --to ./review
arsi policy check ./review
arsi run recipe.yaml --id search-01 --resume --replace-strategy ./review
```

The Runtime checks the replacement and migrates saved state. A successful replacement invalidates a pending proposal based on the previous revision. A normal resume keeps the active revision and any pending proposal. Budget increases retain prior charges. Start a new experiment to change the target, baseline, system bindings, acceptance protocol or dependency permissions. Earlier YAML and segmented TypeScript experiments support inspection only. See [Watchdog](watchdog.md) for recovery decisions.
