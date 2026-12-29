# Models, Memory and Reflection

For installation and the shared baseline, see [quickstart](quickstart.md). The complete opt-in variant is [evolution-recipe.yaml](../assets/evolution/evolution-recipe.yaml) with [evolution.yaml](../assets/evolution/evolution.yaml) and the editor prompts in the same directory. It uses real `agent.pi`, `proposer.agent`, `memory.experience`, `reflection.agent` and the demonstration text evaluator. It does not measure benchmark intelligence.

## Choose the smallest complete workflow

| Need                     | Recipe and Policy                                                                           | Model-backed operations                    |
| ------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Proposal only            | [model-recipe.yaml](../assets/evolution/model-recipe.yaml), model-policy.yaml                | Proposer, one round                        |
| Memory                   | [memory-recipe.yaml](../assets/evolution/memory-recipe.yaml), memory-policy.yaml             | Proposer + Memory, two rounds              |
| Reflection               | [reflection-recipe.yaml](../assets/evolution/reflection-recipe.yaml), reflection-policy.yaml | Proposer + Reflection, two rounds          |
| Memory and Reflection    | evolution-recipe.yaml, evolution.yaml                                                         | Proposer + Memory + Reflection, two rounds |

Copy the base `assets/minimal/` as in quickstart, then copy the contents of `assets/evolution/` into the same destination. The overlay supplies its own `evolution-extension/`; pass both extension directories to the host. The model-only, Memory-only, Reflection-only and combined Recipes are alternatives, not a required sequence. These templates allow no-change; they do not guarantee that a stochastic model writes or activates a revision. To verify actual use, preserve the evidence chain described below and distinguish delivery from a subsequent observable effect.

## Model execution

Provide `MODEL_NAME`, `MODEL_ENDPOINT` (the provider's compatible API base) and `MODEL_API_KEY` in the launching environment without printing credentials. With user authorization for real requests:

```sh
arsi doctor .rsi/skill-demo/evolution-recipe.yaml --plugin-dir .rsi/skill-demo/extension --plugin-dir .rsi/skill-demo/evolution-extension
arsi run .rsi/skill-demo/evolution-recipe.yaml --plugin-dir .rsi/skill-demo/extension --plugin-dir .rsi/skill-demo/evolution-extension --id evolution-01
arsi show evolution-01
```

This variant permits at most 3 evaluations and 150 operations within 600000 ms, with 5000 ms cleanup reserve. Reflection allows 90 seconds per update. These are bounds, not expected usage. A model can return no-change or time out; do not increase budgets or retry indefinitely to force a demo to pass.

For proposer-only use, run the complete [model-recipe.yaml](../assets/evolution/model-recipe.yaml) and [model-policy.yaml](../assets/evolution/model-policy.yaml) variant. It declares `agent: { contract: contract.agent }`, binds that key to `agent.pi`, and gives `proposer.agent` `agentRef: agent`. Every Recipe binding must appear in the owning Policy’s `require`, even if called indirectly through a proposer. The default name `agent.default` is not an implicit registration or an exemption from this rule. Do not add an Agent binding to the unchanged deterministic `policy.skill-search`.

## Configure runtime evolution in a Recipe

Follow the [Recipe rules](recipes.md#memory-and-reflection). Omit both keys by default. A request to enable a module requires only `true`. The examples above demonstrate custom settings for short runs. Do not copy their files or trigger frequencies into new Recipes without an explicit customization request. When both modules match the same serial boundary, Memory runs first and Reflection second.

Put workflow-specific Memory settings such as `evidence` and `targets` directly under `defaults.memory` in a Policy. The Recipe accepts a boolean or a configuration file. A Recipe file replaces all Policy settings for that module. Relative paths resolve from the file that declares them.

New projects use the local `default` library. For optional starting headings, run `arsi memory init --preset harness` or `arsi memory init --preset infra` once in the project directory. Repeat `--category` for custom headings. Existing versions remain unchanged. Use a separate workspace for a demo when its findings must stay isolated.

| Field | Applies to | Required | Allowed values / defaults |
| --- | --- | --- | --- |
| `library`, `shared`, `sharedBranch` | Memory | No | `library` names a local directory (default `default`). Set `shared` to a Git repository and optionally set `sharedBranch` to a short branch name (default `arsi-memory`). The first push publishes the whole library with referenced evidence. Choose a new library when changing repositories or branches. |
| `trigger` | Both | No | Memory defaults to `{ on: policy-completed }`. For periodic runs use `loop` or `after-step` with `every`. Reflection also supports `before-step`. Periodic Memory checks for changed material at completion. |
| `evidence` | Both | No | `view` defaults to `training`. Use `execution` for pure execution material or `training-summary` for feedback summaries. Select steps and bindings with `includeSteps`, `excludeSteps`, `includeBindings` and `excludeBindings`. Memory limits each newly attached or pushed item with `maxMaterialBytes` (262144 by default). Reflection also accepts `memory` as a source of consolidation receipts. |
| `targets` | Memory | No | Use `include` and `exclude` to select business callers for query tools. Enabled Reflection and Watchdog get scoped read access separately. |
| `session.writers` | Memory | No | Permit `write_session_note` using `bindings`, `reflection` or `watchdog`. All are disabled by default. |
| `dreaming`, `history`, `categories` | Memory | No | Set `dreaming: false` for recording and queries without automatic consolidation. List authorized completed experiments in `history`. Existing configuration files may still seed a new library with `categories`. |
| `targets` | Reflection | No | Omission allows only `x-rsi-tunable` settings. Explicit targets replace the default. Use `config: '*'` or a map of bindings to tunable JSON pointers. Use `include` with optional `exclude` to grant selected local resources such as `{ proposer: [prompt] }`. Grant flow, additive State declarations or trigger edits separately with `policy: true`, `state: true` or `triggers: [memory, reflection]` for enabled modules. |
| `goal` | Reflection | No | Path to a nonempty UTF-8 file. Defaults to the generic Reflection goal. Memory uses the experiment context and visible call evidence. |
| `implementation` | Both | No | Specify `contract`, `ref` and `config`. Defaults are `memory.experience` under `contract.memory` and `reflection.agent` under `contract.reflection`. Both accept `config.agentRef`, defaulting to the only declared Agent or `agent.pi`. Memory accepts `config.policyRef` (default `policy.memory.dreaming`). Reflection accepts `config.prompt` and `config.skills`. |
| `budget` | Both | No | `timeoutSeconds` limits one invocation. Reflection also accepts `evidenceBytes`. |

- Memory records calls, activated revisions and incidents without extra model calls. Agents may use `session_index`, `session_query`, `global_index` and `global_query`. ARSI briefly introduces the available tools at the start of a new Agent session. Queries are optional. No findings are injected automatically. Open a Session record by `sessionId` and `id`, a published snapshot by `topicId` and `evidenceId`, or raw authorized history with `source: "history"`. Dreaming runs the Lead, optionally dispatches questions to Analyzers, and invokes the Organizer once if any verified findings remain.
- Default Reflection discovers tunable fields on business plugin bindings. Adding `x-rsi-tunable` to a TypeScript Policy's own config schema does not create an editable binding. If the selected plugins expose no eligible fields, report the skipped cycle. Editing a proposer prompt or Policy code requires an explicit grant. Preserve default permissions when the user requests them.
- Reflection edits shared resource roots once and produces a joint revision covering affected bindings (`changedBindings`). Filtering Memory receipts out of Reflection’s evidence window does not isolate library text. Use separate libraries when isolation matters.
- Memory keeps committed changes and retries missed or failed calls at normal completion. Reflection retains the previous revision after rejected edits. Cancellation, critical persistence errors and experiment-wide budget exhaustion still stop execution.

Inspect **Reflection & Memory** and **Call history** in the Dashboard. Use `arsi memory backfill <id> --dry-run` to preview source records and `arsi reflection list <id>` to inspect revisions.

## Acceptance evidence

For Memory, check the evidence, publication, version pinned by the next experiment, query results and subsequent actions. For Reflection, verify the proposed revision, acceptance, loading, delivery and execution in the same unfinished task. Report partial evidence honestly. A final update alone cannot establish later use.

By default, Dreaming runs once at normal completion. Reflection defaults to every third match. The two-round examples explicitly set Reflection to `every: 1` so that the second round can acquire revised resources. Check the later Agent receipts for delivery.

Edit authorized files under `candidate/`. For ranked Proposer batches, edit `candidates/01/`, `candidates/02/`, and so on in priority order. Each copy can have a matching note such as `notes/01.md`. For a single edit, explain the decision in the final reply. Treat `context/` and `sources/` as read-only. Reflection preserves existing files and file modes.

## Budgeting real editing calls

A single `agent.pi` invocation can read files, edit a candidate, and reply over multiple model requests. Include baseline and per-round Proposer, Memory, and Reflection operations when setting `budget.operations`. Prefer the smallest mode needed: model-only, Memory-only, Reflection-only, or the combined example. Do not enable Memory merely to test Reflection.

An edit can fail validation, leave files unchanged, or time out. Follow [bounded recovery](validation-and-troubleshooting.md#bounded-recovery) and retain task-level attempt limits across experiment IDs.

## Observe the right Reflection layer

Inspect `evolution-runs` and the experiment’s `evolution.revisionRefs` for accepted revisions. Use `evolution.memoryLibrary` to identify the selected project library. Keep the selected candidate and measurement alongside those references.

A raw generator receipt (the internal Reflection generator call, often binding `_reflection`) can return `{ status: 'proposed', proposal, reason }`. That is the generator contract, **not** the Runtime activation result. Do not assert that this raw output must equal `activated`. Link the evolution run's `revisionRefs` with the later proposer's call revisionRef and loaded Proposer instructions, then inspect its produced candidate and subsequent measurement. A revision fact labelled `validated` by itself is insufficient to show later use; the downstream evidence is required.
