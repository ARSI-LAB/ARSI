# Memory guide

English | [简体中文](memory_zh.md) · [Getting started](../getting-started.md)

Memory saves findings, their conditions and supporting evidence in a project library. Later Agents can receive relevant findings before starting work or search on demand.

Each experiment keeps its own records. A **library** groups the findings from those records by topic. A project can have several libraries. Experiments that select the same library can look up each other’s findings.

## First run

If a Recipe omits `memory`, ARSI inherits the Policy’s `defaults.memory`. **If both omit it, Memory is on without a configuration file.** The [built-in defaults](#built-in-defaults) store findings in the project’s `.rsi/memory/default/` directory. The library is named `default` and stays local.

1. **While the library is empty**, the Agent works on its original task and Memory skips recommendations.
2. **After each iteration**, Memory reviews execution records and training feedback and saves reusable findings. It also checks remaining records when the experiment finishes normally.
3. **On the next Agent call**, Memory can recommend relevant findings if available. The Agent can also search on demand. The next iteration of the same experiment can already use these findings.

[Configure an Agent](configuration.md) with tool support, then run these commands from the project directory. `doctor` checks configuration and prerequisites. `run` makes model calls. Consolidation and recommendations can incur extra usage.

```sh
arsi doctor ./recipe.yaml
arsi run ./recipe.yaml --id batch-01
arsi dashboard
```

In the Dashboard, open **Workspace → Memory** to browse findings. In the experiment, open **Reflection & Memory → Memory** to check each consolidation result. A review can complete without a new finding.

## How Memory works

### Consolidate experiment records

```mermaid
flowchart LR
    P["Pending calls"] --> L["Lead assigns tasks"]
    L --> A["Analyzers verify evidence"]
    A --> O["Organizer resolves conflicts"]
    A --> K[("Project library")]
    O --> K
```

- After each batch, the Runtime registers each business call by experiment ID and `callId`, including failures. Retries and child Agent traces stay with their parent call. The original records remain in `.rsi/experiments/<id>/`.
- The built-in [Dreaming Policy](../../../src/policies/memory/dreaming.yaml) can compare iterations and run up to four Analyzers concurrently. A topic holds aliases, distinct findings and directed links with reasons. Each finding has a stable ID and can carry conditions, advice and complete visible evidence.
- A call becomes `processed` once all responsible tasks finish their review and resolve write conflicts. A confirmed no-change counts. Missed, failed or timed-out work stays `pending`. Committed edits survive. Changed source material reopens a call.

### Deliver findings to a later Agent

Each eligible business or Reflection call to `ctx.invokeAgent` can trigger one recommendation. Child Agents, subsequent tool rounds, Dreaming and the Recommender itself do not trigger another.

```mermaid
sequenceDiagram
    participant R as Runtime
    participant M as Recommender
    participant K as Library
    participant A as Agent or Reflection
    opt Recommendations enabled and library populated
        R->>M: Current task and visible conditions
        M->>K: Search topics and read findings
        K-->>M: Findings, conditions and evidence references
        M-->>R: Finding IDs in relevance order
    end
    R->>A: Original task, findings or search guidance, read-only tools
    A->>K: Check counterexamples and evidence as needed
```

The Runtime keeps only IDs read during this recommendation, removes duplicates in order and injects the original text. Each topic’s first entry shows the number injected and the total. Eligible Agents retain four read-only tools when recommendations are disabled, time out, fail or return no matches.

| Tool | Use |
| --- | --- |
| `memory_search` | Search with space-separated terms, up to five topics per page. Omit the query to browse. |
| `memory_read` | Read one topic by `id` or 1–5 distinct topics with `ids`, including all findings and links. |
| `material_read` | Read evidence by `ref` from a finding. Use `offset` and `limit` for a range of lines starting at line 1. |
| `material_grep` | Search the same visible evidence with a regular expression. Requires `rg` on the execution host. |

## Configure Memory

Use the top level of the Recipe to enable or disable Memory and select a configuration file. Edit `memory.yaml` to change how Memory works.

| Goal | Set at the top level of the Recipe |
| --- | --- |
| Inherit the Policy settings | Omit `memory`. If the Policy also omits it, ARSI uses the built-in defaults. |
| Enable Memory explicitly | `memory: true` reuses the Policy’s configuration file if present. |
| Disable Memory and its model calls | `memory: false` disables consolidation, recommendations and Memory tools. |
| Choose a library or customize behavior | `memory: { configFile: ./memory.yaml }` replaces the entire Policy configuration file for Memory. |

Relative paths resolve from the file that declares them. When the Recipe supplies its own `configFile`, omitted fields take their built-in defaults. To keep the Policy’s evidence filters or other restrictions, start with a copy of its configuration file.

### Built-in defaults

When Memory is enabled and neither the Recipe nor the Policy specifies a file, the settings are equivalent to this `memory.yaml`. All fields are optional.

```yaml
library: default
targets: {}
recommendation:
  limit: 12
  timeoutSeconds: 600
  maxToolCalls: 6
trigger: { on: loop, every: 1 }
evidence:
  view: training
  maxMaterialBytes: 262144
implementation:
  contract: contract.memory
  ref: memory.experience
  config:
    policyRef: policy.memory.dreaming
budget: {}
```

- **Recipients** depend on `targets`. An empty object `{}` allows all business components that call an Agent to receive findings.
- **Consolidation** reviews training feedback and execution records after each top-level iteration. With `budget: {}`, the experiment budget applies without an extra time limit per consolidation.
- **Recommendations** can each supply up to 12 findings, make up to 6 tool calls and take up to 600 seconds.
- **Model selection** applies to both consolidation and recommendations. If the Policy declares exactly one Agent, Memory reuses it. With zero or multiple Agents, Memory uses the built-in `agent.pi`.
- **Sharing** is off by default. Omitting `shared` keeps the library local.

### Customize the configuration

Set `memory: { configFile: ./memory.yaml }` in the Recipe, then save `memory.yaml` beside it. This example uses the `batch-tuning` library and consolidates every two iterations. Among business components, only `proposer` receives findings. Substitute a binding name declared by your Policy.

```yaml
library: batch-tuning
targets: { include: [proposer] }
trigger: { on: loop, every: 2 }
```

This example turns off recommendations and keeps on-demand search. After each training step it reviews only execution material from that step. Replace `train` with the actual step ID.

```yaml
recommendation: false
trigger: { on: after-step, step: train }
evidence:
  view: execution
  includeSteps: [train]
budget: { timeoutSeconds: 300 }
```

| Setting | Usage |
| --- | --- |
| `library`, `shared` | Use a single directory name for the library. To reuse findings across machines, see [Enable sharing](#enable-sharing). |
| `targets.include`, `targets.exclude` | Specify business binding names. Include first, then exclude. `include: []` selects no business bindings. Enabled Reflection participates separately. |
| `trigger.on`, `trigger.every`, `trigger.step` | `loop` counts top-level iterations. `after-step` counts completions of the specified step. `every` sets how many to count before each review. `step` must identify a unique serial step outside parallel `foreach` branches. Targeting a loop counts once on loop exit. |
| `evidence.view` | `training` includes training feedback and execution material. `training-summary` allows only training feedback summaries. `execution` allows pure execution material only. |
| `includeSteps`, `excludeSteps`, `includeBindings`, `excludeBindings` under `evidence` | Filter sources by arrays of step IDs or binding names. Exclusions win. `targets` controls who receives findings. |
| `evidence.maxMaterialBytes` | The default limit is 256 KiB per new evidence item, including name, view and text. Larger items remain readable and cannot be attached as truncated evidence. |
| `goal` | Path to a nonempty UTF-8 file with instructions for consolidating findings. Omit it to use the [built-in instructions](../../../src/plugins/memory-agent/goal.md). |
| `implementation.contract`, `implementation.ref` | Register any replacement for the built-in plugin under `contract.memory`. |
| `policyRef`, `agentRef` under `implementation.config` | `policyRef` selects the consolidation workflow. `agentRef` selects an Agent binding declared by the Policy. |
| `budget.timeoutSeconds` | Set an extra time limit in seconds per consolidation. |

**Normal completion checks remaining calls** even without a top-level loop or before reaching `every`. A coincident final trigger runs only once. Ordinary triggers skip previously failed or unassigned calls with unchanged material. Completion retries them once.

### Tune recommendations separately

Omit `recommendation`, set it to `true` or supply an object to enable recommendations. This example overrides only the recommendation backend’s model for `agent.pi`. Use a lightweight model name available on your service.

```yaml
recommendation:
  limit: 6
  timeoutSeconds: 60
  maxToolCalls: 4
  config: { model: your-lightweight-model }
```

`limit` caps the number of findings delivered. `timeoutSeconds` sets a time limit in seconds, also capped at half the remaining task time. `maxToolCalls` limits tool calls. A batch read counts once. Page requests and failed attempts also count. Use `recommendation: false` to turn off recommendations while keeping consolidation and read-only tools. Use positive integers for counts, sizes and time limits. Timeouts are capped at `2147483` seconds.

## Backfill an existing experiment

Use backfill if Memory was disabled, consolidation stopped early or you want to review the records for a different library. You can do this without rerunning the experiment.

```sh
arsi memory backfill batch-01 --dry-run
arsi memory backfill batch-01
arsi memory backfill batch-01 --config ./memory.yaml --call "$CALL_ID"
```

Use `--dry-run` to check the configuration source, library, Git repository, Agent and pending calls without writing to the library, calling a model or contacting Git. Backfill processes only pending calls in the target library. It never reruns business steps or calls the Recommender.

Backfill uses the experiment’s locked Memory settings, or built-in defaults if Memory was disabled. `--config` replaces the settings for this invocation and resolves from the current directory. Set `CALL_ID` to a business call ID from the preview. Repeat `--call` to select several. Backfill respects `evidence` and `budget` and ignores `trigger` and `targets`.

## Enable sharing

To reuse findings across machines, point each machine’s `memory.yaml` at the same Git repository. Set `library` to the local library name and `shared` to the URL of an existing repository.

**The first push uploads all existing topics, links and complete referenced evidence from the selected library.** Choose a fresh library name to keep earlier experience local.

```yaml
library: team
shared: git@github.com:my-team/my-project.git
```

```mermaid
flowchart LR
    G["Git · arsi-memory"] -->|"Pull at startup and before review"| M["Three-way merge"]
    M -->|"Clean"| K[("Local library")]
    M -->|"Conflict"| O["Organizer checks evidence"]
    O -->|"Resolved"| K
    K -->|"Push changes once conflicts are resolved"| G
```

- Use noninteractive Git credentials over SSH or HTTPS. HTTPS also accepts `ARSI_MEMORY_GIT_TOKEN` from the environment. The first push needs permission to create `arsi-memory`. Keep tokens out of URLs and YAML.
- One repository represents one shared graph, even with different local library names. The last sync is the merge base. Edits to different findings merge independently. The Organizer reviews incompatible edits to the same finding. Unresolved conflicts pause pushes. Git failures preserve local work. Backfill can sync manual edits even with no pending calls.
- Only `experiences/` and referenced `evidence/` travel on this branch. SQLite, processing state and experiment directories stay local. Oversized remote material is retained with a warning. Oversized new material pauses the push.

### Transfer offline

```sh
arsi memory export ./team.json --library team
arsi memory import ./team.json --library review
```

`--library` defaults to `default`. An ordinary import rejects the whole bundle if the same ID has different content. Only a local library that has never been bound to a repository permits `--replace`. Import leaves experiment processing state intact.

## Browse and edit project Memory

Run `arsi dashboard` and open **Workspace → Memory**. Search ranks a full match in one finding first, followed by a match split between that finding and its topic or aliases, then a topic-only match. Terms from separate findings never combine.

In the sample library below, choose `team` and search for `Concurrency 116`. The alias matches the first term and a finding matches the second. **Matches only** keeps the original numbering. Open the [execution log](../assets/memory-evidence.png) under **Evidence** to verify the conditions.

![Dashboard showing a combined alias and finding match, conditions, advice, evidence and directed links](../assets/memory-search.png)

- Use **New topic** to create a topic with its first finding, **Add finding** for another and **Add link** for related topics. Edit incoming links at their source. Choose **Save changes** to update the selected library. On a conflict, compare the retained draft with the latest content. Keep at least one finding per topic.
- In an experiment, **Reflection & Memory → Memory** shows consolidation results and pending reasons. **Open project Memory** selects the corresponding library.
- In **Call history**, open the Agent and expand [Injected findings and Agent lookups](../assets/memory-delivery.png). **Recommender** shows its own queries. If the recommendation was skipped or failed, check the reason and whether the Agent searched on its own. Delivery confirms receipt. To establish use, check subsequent actions, candidate changes and measurements.

## Precautions

- `evidence.view` restricts supporting material. Finding text remains visible across the library. Separate training and held-out workloads with distinct libraries and repositories or disable sharing. A public read-only Dashboard hides evidence references and editing controls while exposing finding text.
- Compare measured models, versions, hardware and workloads. `updatedAt` records editing time. A topic match, timestamp or reference count cannot establish applicability.
- Libraries live under `.rsi/memory/<library>/`. Omitting `shared` pauses sync for this run. A later sync includes intervening local edits. Removing the last reference drops the file from the next branch tip. Git history retains it.
- When migrating configurations, remove `directory` and `implementation.config.prompt`. Select a library with `library` and adjust `trigger` as needed. Omit `goal` to use the built-in consolidation instructions. Historical snapshot commands do not manage this library. For plugin resource revisions see [Reflection](reflection.md).
