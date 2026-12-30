# Models, Memory and Reflection

For installation and the shared baseline, see [quickstart](quickstart.md). The complete opt-in variant is [evolution-recipe.yaml](../assets/evolution/evolution-recipe.yaml) with [evolution/policy.ts](../assets/evolution/evolution/policy.ts) and the editor prompts in the same directory. It uses real `agent.pi`, `proposer.agent`, `memory.experience`, `reflection.agent` and the demonstration text evaluator. It does not measure benchmark intelligence.

## Choose the smallest complete workflow

| Need                  | Recipe and Policy                                                                                                                                    | Model-backed operations                    |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Proposal only         | [model-recipe.yaml](../assets/evolution/model-recipe.yaml), [model-policy/policy.ts](../assets/evolution/model-policy/policy.ts)                     | Proposer, one round                        |
| Memory                | [memory-recipe.yaml](../assets/evolution/memory-recipe.yaml), [memory-policy/policy.ts](../assets/evolution/memory-policy/policy.ts)                 | Proposer + Memory, two rounds              |
| Reflection            | [reflection-recipe.yaml](../assets/evolution/reflection-recipe.yaml), [reflection-policy/policy.ts](../assets/evolution/reflection-policy/policy.ts) | Proposer + Reflection, two rounds          |
| Memory and Reflection | [evolution-recipe.yaml](../assets/evolution/evolution-recipe.yaml), [evolution/policy.ts](../assets/evolution/evolution/policy.ts)                   | Proposer + Memory + Reflection, two rounds |

Copy the base `assets/minimal/` as in quickstart, then copy the contents of `assets/evolution/` into the same destination. The overlay supplies its own `evolution-extension/`; pass both extension directories to the host. The model-only, Memory-only, Reflection-only and combined Recipes are alternatives, not a required sequence. These templates allow no-change; they do not guarantee that a stochastic model writes or activates a revision. To verify actual use, preserve the evidence chain described below and distinguish delivery from a subsequent observable effect.

## Model execution

Provide `MODEL_NAME`, `MODEL_ENDPOINT` (the provider's compatible API base) and `MODEL_API_KEY` in the launching environment without printing credentials. With user authorization for real requests:

```sh
arsi doctor .rsi/skill-demo/evolution-recipe.yaml --plugin-dir .rsi/skill-demo/extension --plugin-dir .rsi/skill-demo/evolution-extension
arsi run .rsi/skill-demo/evolution-recipe.yaml --plugin-dir .rsi/skill-demo/extension --plugin-dir .rsi/skill-demo/evolution-extension --id evolution-01
arsi show evolution-01
```

This variant permits at most 3 evaluations and 150 operations within 600000 ms, with 5000 ms cleanup reserve. Reflection allows 90 seconds per update. These are bounds, not expected usage. A model can return no-change or time out; do not increase budgets or retry indefinitely to force a demo to pass.

For proposer-only use, run the complete [model-recipe.yaml](../assets/evolution/model-recipe.yaml) and [model-policy/policy.ts](../assets/evolution/model-policy/policy.ts) variant. The Policy declares `agent: 'contract.agent'` in `require`. The Recipe binds that key to `agent.pi` and gives `proposer.agent` `agentRef: agent`. Declare every Recipe binding in the owning Policy’s `require`, including indirect calls through a proposer. The default name `agent.default` also needs an explicit declaration. Do not add an Agent binding to the unchanged deterministic `policy.skill-search`.

## Configure runtime evolution in a Recipe

Follow the [Recipe rules](recipes.md#memory-and-reflection). Omit both keys by default. Enable a requested module with `true`. Enabling Reflection allows the Runtime to check and run generated revisions with the experiment worker's permissions. The examples above demonstrate custom settings for short runs. Do not copy their files or trigger frequencies into new Recipes without an explicit customization request. When both modules match the same serial boundary, Memory runs first and Reflection second.

Put workflow-specific Memory settings such as `evidence` and `targets` under `defaults.memory` in `definePolicy`. The [Memory starter](../assets/evolution/memory-policy/policy.ts) uses `targets: { include: ['proposer'] }`. The Recipe accepts a boolean or a configuration file. A Recipe file replaces all Policy settings for that module. Paths in Policy defaults resolve from the directory containing `policy.ts`. Paths in a module configuration file resolve from that file’s directory.

New projects use the local `default` library. Omit `categories` to let Dreaming derive the first categories from verified findings. If a downstream project supplies headings, put them under `defaults.memory.categories` in its Policy. They only seed a library with no existing version. Use a separate workspace for a demo when its findings must stay isolated.

| Field                               | Applies to | Required | Allowed values / defaults                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------- | ---------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `library`, `shared`, `sharedBranch` | Memory     | No       | `library` names a local directory (default `default`). Set `shared` to a Git repository and optionally set `sharedBranch` to a short branch name (default `arsi-memory`). The first push publishes the whole library with referenced evidence. Choose a new library when changing repositories or branches.                                                                                            |
| `trigger`                           | Both       | No       | Memory defaults to `policy-completed`. For periodic work use `{ on: session-completed, every: 3 }`.                                                                                                                                                                                                                                                                                                    |
| `evidence`                          | Both       | No       | `view` defaults to `training`. Use `execution` for pure execution material or `training-summary` for feedback summaries. Select steps and bindings with `includeSteps`, `excludeSteps`, `includeBindings` and `excludeBindings`. Memory limits each newly attached or pushed item with `maxMaterialBytes` (262144 by default). Reflection also accepts `memory` as a source of consolidation receipts. |
| `targets`                           | Memory     | No       | Use `include` and `exclude` to select business callers for query tools. Enabled Reflection and Watchdog get scoped read access separately.                                                                                                                                                                                                                                                             |
| `session.writers`                   | Memory     | No       | Permit `write_session_note` using `bindings`, `reflection` or `watchdog`. All are disabled by default.                                                                                                                                                                                                                                                                                                 |
| `dreaming`, `history`, `categories` | Memory     | No       | Set `dreaming: false` for recording and queries without automatic consolidation. List authorized completed experiments in `history`. Optionally seed a new library with `categories`.                                                                                                                                                                                                                  |
| `goal`                              | Reflection | No       | Path to a nonempty UTF-8 file. Defaults to the generic Reflection goal. Memory uses the experiment context and visible call evidence.                                                                                                                                                                                                                                                                  |
| `implementation`                    | Both       | No       | Specify `contract`, `ref` and `config`. Defaults are `memory.experience` under `contract.memory` and `reflection.agent` under `contract.reflection`. Both accept `config.agentRef`, defaulting to the only declared Agent or `agent.pi`. Memory accepts `config.policyRef` (default `policy.memory.dreaming`). Reflection accepts `config.prompt` and `config.skills`.                                 |
| `budget`                            | Both       | No       | `timeoutSeconds` limits one invocation. Reflection also accepts `evidenceBytes`.                                                                                                                                                                                                                                                                                                                       |

- Memory records calls, activated revisions and incidents without extra model calls. Agents may use `session_index`, `session_query`, `global_index` and `global_query`. ARSI briefly introduces the available tools at the start of a new Agent session. Queries are optional. No findings are injected automatically. Open a Session record by `sessionId` and `id`, a published snapshot by `topicId` and `evidenceId`, or raw authorized history with `source: "history"`. Dreaming runs the Lead, optionally dispatches questions to Analyzers, and invokes the Organizer once if any verified findings remain.
- Reflection reviews the current Strategy and may revise TypeScript code, bindings, plugin settings and resources. This includes business Evaluators. Application, Watchdog, Memory, Reflection and independent acceptance remain outside that scope.
- A rejected proposal leaves the prior Strategy active. A pending proposal takes effect only after the Runtime activates it at a safe point. Recovery uses committed state.

## Acceptance evidence

For Memory, check the source material, publication, library version pinned by the next experiment, queries and subsequent behavior. For Reflection, verify the candidate revision, successful validation, activation and a later call using that version within the same unfinished experiment. Compare the call inputs and output with the proposed change.

## Budgeting real editing calls

A single `agent.pi` invocation can read files, edit a candidate, and reply over multiple model requests. Include baseline and per-round Proposer, Memory, and Reflection operations when setting `budget.operations`. Prefer the smallest mode needed: model-only, Memory-only, Reflection-only, or the combined example. Do not enable Memory merely to test Reflection.

An edit can fail validation, leave files unchanged, or time out. Follow [bounded recovery](validation-and-troubleshooting.md#bounded-recovery) and retain task-level attempt limits across experiment IDs.

## Observe the right Reflection layer

Inspect the current and pending revisions in the experiment record and check the recorded outcome of each proposal. A successful generator call alone does not establish adoption. A later Session must execute the revised code to demonstrate its effect.
