# Memory guide

English | [简体中文](memory_zh.md) · [Getting started](../getting-started.md)

Memory saves findings, their conditions and supporting evidence in a project library. Later Agents can receive relevant findings before starting work or search on demand. For example, when a process runs out of memory, check the worker count and batch size in previous runs before following a recommendation.

## Quick start

If a Recipe omits `memory`, it inherits the Policy’s `defaults.memory`. **If both omit it, consolidation and recommendations are enabled in the local `default` library.** No configuration file is required for these defaults.

| Goal | Set at the top level of the Recipe |
| --- | --- |
| Enable Memory explicitly | `memory: true` reuses the Policy’s configuration file if present. |
| Disable Memory and its model calls | `memory: false` disables consolidation, recommendations and Memory tools. |
| Choose a library or customize behavior | `memory: { configFile: ./memory.yaml }` replaces the entire Policy configuration file for Memory. |

For example, to deliver findings only to `proposer` and consolidate every two iterations, use the third option and save this `memory.yaml` beside the Recipe. Use a binding name declared by your Policy.

```yaml
library: batch-tuning
targets: { include: [proposer] }
trigger: { on: loop, every: 2 }
```

[Configure an Agent](configuration.md) with tool support. Run these commands from the project directory. `doctor` checks configuration and prerequisites. `run` makes model calls.

```sh
arsi doctor ./recipe.yaml
arsi run ./recipe.yaml --id batch-01
arsi dashboard
```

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

## Configure memory.yaml

All fields are optional. Relative paths resolve from the file that declares them. This example turns off recommendations, keeps on-demand search and reviews only execution material from the training step. Replace `train` with the actual step ID.

```yaml
recommendation: false
trigger: { on: after-step, step: train }
evidence:
  view: execution
  includeSteps: [train]
budget: { timeoutSeconds: 300 }
```

| Setting | Defaults and usage |
| --- | --- |
| `library`, `shared` | `library` is one local directory name, default `default`. Omitting `shared` skips Git for this run. |
| `targets.include`, `targets.exclude` | Specify business bindings that call an Agent. Include first, then exclude. All are eligible by default. `include: []` selects none. Enabled Reflection participates automatically. |
| `trigger.on`, `trigger.every`, `trigger.step` | `loop` runs every `1` top-level iteration by default. `after-step` needs a unique serial step outside parallel `foreach` branches. Targeting a loop counts once on loop exit. |
| `evidence.view` | `training` includes training feedback and execution material by default. `training-summary` allows only training feedback summaries. `execution` allows pure execution material only. |
| `includeSteps`, `excludeSteps`, `includeBindings`, `excludeBindings` under `evidence` | Filter sources by arrays of step IDs or binding names. Exclusions win. `targets` controls who receives findings. |
| `evidence.maxMaterialBytes` | `262144` bytes per complete item, including name, view and text. Larger items remain readable and cannot be attached as truncated evidence. |
| `goal` | Path to a nonempty UTF-8 goal file. Defaults to the [built-in goal](../../../src/plugins/memory-agent/goal.md). |
| `implementation.contract`, `implementation.ref` | Defaults to `contract.memory` and `memory.experience`. Register any replacement under the same contract. |
| `policyRef`, `agentRef` under `implementation.config` | The built-in plugin runs `policy.memory.dreaming` by default. Choose a declared Agent binding with `agentRef`. If omitted, the Runtime reuses the sole Agent binding or falls back to `agent.pi`. |
| `budget.timeoutSeconds` | Optional extra time limit per consolidation. The experiment budget still applies. |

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

Defaults are `limit: 12` findings, `timeoutSeconds: 600` seconds and `maxToolCalls: 6`. A recommendation can use at most half the remaining task time. A batch read counts once. Page requests and failed attempts also count. `config` inherits the consolidation Agent’s settings. Use positive integers for counts, sizes and time limits. Timeouts are capped at `2147483` seconds.

## Backfill an existing experiment

```sh
arsi memory backfill batch-01 --dry-run
arsi memory backfill batch-01
arsi memory backfill batch-01 --config ./memory.yaml --call "$CALL_ID"
```

Use `--dry-run` to check the configuration source, library, Git repository, Agent and pending calls without writing to the library, calling a model or contacting Git. Backfill processes only pending calls in the target library. It never reruns business steps or calls the Recommender.

Backfill uses the experiment’s locked Memory settings, or built-in defaults if Memory was disabled. `--config` replaces the settings for this invocation and resolves from the current directory. Set `CALL_ID` to a business call ID from the preview. Repeat `--call` to select several. Backfill respects `evidence` and `budget` and ignores `trigger` and `targets`.

## Enable sharing

**The first push uploads all existing topics, links and complete referenced evidence from the selected library.** Choose a fresh library name to keep earlier experience local. Put these settings in `memory.yaml` and substitute an existing Git repository.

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
- When migrating configurations, remove `directory` and `implementation.config.prompt`. Use `library`, `goal` and current triggers. Historical snapshot commands do not manage this library. For plugin resource revisions see [Reflection](reflection.md).
