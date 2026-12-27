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
    A --> O["Organizer reviews topics and resolves conflicts"]
    A --> K[("Project library")]
    O --> K
```

- After each batch, the Runtime registers each business call by experiment ID and `callId`, including failures. Retries and child Agent traces stay with their parent call. The original records remain in `.rsi/experiments/<id>/`.
- The built-in [Dreaming Policy](../../../src/policies/memory/dreaming.yaml) can compare iterations and run up to four Analyzers concurrently. A topic holds aliases, distinct findings and directed links with reasons. Each finding has a stable ID and can carry conditions, advice and complete visible evidence.
- The Lead prioritizes questions that could change what a future Agent tries, checks or avoids. Even a failure seen once at a specific input size can merit investigation. Analyzers verify the evidence and decide whether to add or revise a finding.
- The Lead must assign every call in the batch at least once. A reference in `compare` alone does not count. Separate tasks can review the same call. If the plan still falls short after all supplements, the batch stays `pending` and no Analyzer starts.
- All four roles submit through `submit_result`. The Lead, each Analyzer and the Organizer can each receive up to three supplements. Library edits still go through the existing write tools. Analyzers and the Organizer can report incomplete work with `reviewed: false` and a reason. Local conflicts affect the calls assigned to the tasks involved. Shared conflicts pause publication.
- Correct rejected inputs before retrying. Edit each existing topic separately by ID. If a write reaches persistence and fails, check the current state before retrying the same operation. A different edit to the same topic cannot confirm it. An unresolved write blocks `reviewed: true` even after resuming. Report incomplete work if the original operation cannot be confirmed safely.
- Analyzers check the Lead's assumptions against actual actions and measurements. A missed acceptance threshold alone cannot establish that an approach had no effect. New evidence can strengthen an existing finding or warrant a separate finding under different conditions. Analyzers can retry their own conflicting edit once.
- The Organizer reviews changes across tasks. It can merge topics that answer the same question while keeping findings with different conditions or results separate. It can split or link topics when that helps future readers and leave useful entries unchanged. Only the Organizer can move findings, merge or delete topics and resolve shared conflicts.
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
    R->>A: Original task, guidance, any findings and read-only tools
    A->>K: Check counterexamples and evidence as needed
```

The Recommender searches for findings that help with the current task, including overlooked prerequisites, risks and counterexamples. The caller receives the original findings without the Recommender's explanation. The prompt asks it to skip misleading or redundant findings and keep those that add useful information. It can return fewer than the limit, several findings from one topic or none.

The Recommender can correct unread IDs, duplicate IDs and selections over the limit. Runtime preserves the submitted order. Each topic’s first entry shows the number injected and the total.

Eligible Agents receive the same guidance and read-only tools with or without findings. Memory summarizes past experience for reference. Agents can use relevant findings directly when conditions match and treat partial matches as leads. Lookups and verification are optional. A different approach, changed conditions or new evidence can justify retrying a past failure. Keep past observations separate from current results.

If recommendations are disabled, skipped, time out, fail or return no matches, the findings list is empty. The reason stays in the call record.

| Tool | Use |
| --- | --- |
| `memory_search` | Search with space-separated terms, up to five topics per page. Omit the query to browse. |
| `memory_read` | Read one topic by `id` or 1–5 distinct topics with `ids`, including all findings and links. |
| `material_path` | Pass a visible `ref` from an injected finding, a topic you read or a material list. Get the name, byte size and temporary file path. |

During consolidation, `memory_read({origin,callId})` lists authorized materials by `ref`, name and byte size without writing any files. The Agent calls `material_path({ref})` for a selected item. ARSI then creates a sanitized, read-only copy and returns its project-relative `path`. The Agent manages searches, excerpt size and context with its native tools.

The Analyzer must list materials for each assigned call and obtain at least one path for each nonempty list. If no path can be obtained, the review remains pending for backfill. Check subsequent read or search events to verify that the Agent inspected the copy.

Use `ref` for evidence. Paths expire at the end of the current Agent round, before ARSI saves a delivery checkpoint. If ARSI asks the Agent to complete a delivery in a later round, call `material_path` again. ARSI resolves evidence from the original record even if a native tool modifies a copy. A `readOnly` flag in the catalog means the material exceeds the storage limit and can only be inspected.

Execution files listed by one `memory_read` share a 64 MiB budget across measurements and attempts, subject to smaller configured evidence limits. The index retains references to omitted archives.

**The Agent retains its native tools and permissions.** The copies limit what Memory supplies. Shell access outside the project depends on the Agent and its host. Run the Agent in an appropriate sandbox when the original records need isolation. See [Agent permissions](configuration.md#agent-permissions).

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
- **Recommendations** can each supply up to 12 findings and take up to 600 seconds. Tool calls have no default count limit.
- **Consolidation and recommendations share an Agent by default.** If the Policy declares exactly one Agent, Memory reuses it. With zero or multiple Agents, Memory uses the built-in `agent.pi`.
- **Choose an Agent** that can use the supplied Memory tools and read local files. DSH and OpenCode can also perform consolidation and recommendation.
- **Sharing** is off by default. Omit both `shared` and `sharedBranch` to keep the library local.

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
| `library`, `shared`, `sharedBranch` | Use a single directory name for the library. For a Git repository and optional branch, see [Enable sharing](#enable-sharing). |
| `targets.include`, `targets.exclude` | Specify business binding names. Include first, then exclude. `include: []` selects no business bindings. Enabled Reflection participates separately. |
| `trigger` | Set the [consolidation timing and frequency](#consolidation-timing-and-frequency). The default is once per top-level iteration. |
| `evidence.view` | `training` includes training feedback and execution material. `training-summary` allows only training feedback summaries. `execution` allows pure execution material only. |
| `includeSteps`, `excludeSteps`, `includeBindings`, `excludeBindings` under `evidence` | Filter sources by arrays of step IDs or binding names. Exclusions win. `targets` controls who receives findings. |
| `evidence.maxMaterialBytes` | The default limit is 256 KiB per new evidence item, including name, view and text. Larger items remain readable and cannot be attached as truncated evidence. |
| `implementation.contract`, `implementation.ref` | Register any replacement for the built-in plugin under `contract.memory`. |
| `policyRef`, `agentRef` under `implementation.config` | `policyRef` selects the consolidation workflow. `agentRef` selects an Agent binding declared by the Policy. |
| `budget.timeoutSeconds` | Set an extra time limit in seconds per consolidation. |

Analyzers in the same Memory batch share an in-progress read of the same authorized call. Each receives an independent material list. Once the read succeeds or fails, a new request reads the artifacts again. ARSI processes execution files one at a time against the shared evidence budget. `evidence.maxMaterialBytes` applies separately to each item saved to Memory.

### Consolidation timing and frequency

`trigger` determines **when to consolidate**. Omitting it is equivalent to `trigger: { on: loop, every: 1 }`, which runs after each top-level iteration. `on` selects what to count. `every` is a positive integer and defaults to `1`.

| `trigger.on` | What counts | `trigger.step` |
| --- | --- | --- |
| `loop` (default) | Count completed top-level iterations and consolidate when the count reaches a multiple of `every`. Without a top-level loop, consolidate at normal completion. | Omit this field. |
| `after-step` | Count completions of the selected step. If the step is a loop, exiting the whole loop counts once. | Required. Use an ID that identifies one serial step outside parallel `foreach` branches. |

- **Every two iterations.** Set `trigger: { on: loop, every: 2 }`. In a five-iteration experiment, Memory consolidates after iterations 2 and 4 and checks remaining calls from iteration 5 at completion.
- **After every third training step.** Set `trigger: { on: after-step, step: train, every: 3 }`. Replace `train` with the actual step ID. To review records from that step alone, also set `evidence.includeSteps` to `[train]`.
- **Only at completion.** Without a top-level loop, keep the defaults. With a top-level loop, use `after-step` to select the last business step if every execution path reaches it exactly once. Without such a step, you cannot guarantee a single trigger at completion.

**Normal completion checks pending calls independently** before generating the final output, even if the count falls short of `every`. A coincident final trigger runs only once. Ordinary triggers skip previously failed or unassigned calls whose material is unchanged. Completion retries those calls once. [Backfill](#backfill-an-existing-experiment) can retry any that remain pending.

### Choose an Agent for recommendations (Recommender)

Recommendations are on by default and reuse the consolidation Agent. To choose a different Agent, set `recommendation.agentRef` to a `contract.agent` binding declared in the Policy’s `require` section. The binding supplies the model, backend and credentials.

Suppose the Policy declares two Agents, `agent` and `reviewer`. This `memory.yaml` uses `agent` for consolidation and `reviewer` for recommendations. Omit `recommendation.agentRef` to adjust only the limits.

```yaml
implementation:
  config:
    agentRef: agent
recommendation:
  agentRef: reviewer
  limit: 6
  timeoutSeconds: 60
  maxToolCalls: 4
```

| Option | Meaning |
| --- | --- |
| `recommendation` | Omit it, set it to `true` or provide a settings object to enable recommendations. Set it to `false` to keep consolidation and read-only tools without recommendations. |
| `agentRef` | Defaults to the consolidation Agent. Unknown bindings and bindings of the wrong type fail at startup. |
| `limit` | Maximum findings to deliver, default 12. |
| `timeoutSeconds` | Time limit per recommendation, default 600 seconds and capped at half the remaining task time. |
| `maxToolCalls` | Optional cap on Memory tool calls per recommendation. Omit it for no call count limit. Time limits still apply. A batch read counts once. Parallel requests count separately. Pagination and failed requests also count. The Agent manages its own native tools separately. |

The Recommender has at most one supplement within the same deadline. `submit_result` consumes no `maxToolCalls` allowance. The caller's `metadata.memory.delivery` records launches, session reuse, and the number, serialized bytes and duration of Runtime journal writes. Match `callId` and `round` to `usage.reported` in the recommendation trace. Follow the backend's cumulative or incremental token accounting. Usage is unknown when the backend omits it.

Use positive integers for counts, sizes and time limits. Timeouts are capped at `2147483` seconds. The old `recommendation.config` field has been removed. To change the model, configure an Agent binding and reference it with `agentRef`.

## Backfill an existing experiment

Use backfill if Memory was disabled, consolidation stopped early or you want to review the records for a different library. You can do this without rerunning the experiment.

```sh
arsi memory backfill batch-01 --dry-run
arsi memory backfill batch-01
arsi memory backfill batch-01 --config ./memory.yaml --call "$CALL_ID"
```

Use `--dry-run` to check the configuration source, library, Git repository, effective branch, Agent and pending calls without writing to the library, calling a model or contacting Git. If the library is bound to a different repository or branch, the preview reports a warning and leaves `pending` empty without checking that library’s processing state. Experiment startup and actual backfill stop on this mismatch. Backfill processes only pending calls in the target library. It never reruns business steps or calls the Recommender.

Backfill uses the experiment’s locked Memory settings, or built-in defaults if Memory was disabled. `--config` replaces the settings for this invocation and resolves from the current directory. Set `CALL_ID` to a business call ID from the preview. Repeat `--call` to select several. Backfill respects `evidence` and `budget` and ignores `trigger` and `targets`.

Press Ctrl+C to cancel backfill. The CLI exits with code `130`. Unfinished calls stay `pending`. Repeat the command with the same settings and call selection to reuse completed reviews when the source material is unchanged.

## Enable sharing

To reuse findings across machines, point each machine’s `memory.yaml` at the same Git repository and branch. Set `library` to the local library name and `shared` to the URL of an existing repository. With `shared` set, `sharedBranch` defaults to `arsi-memory`. To choose another branch, enter its short name without `refs/heads/`. Setting `sharedBranch` requires `shared`.

**The first push uploads all existing topics, links and complete referenced evidence from the selected library.** Choose a fresh library name to keep earlier experience local.

```yaml
library: team
shared: git@github.com:my-team/my-project.git
sharedBranch: memory/team
```

```mermaid
flowchart LR
    G["Git · memory/team"] -->|"Pull at startup and before review"| M["Three-way merge"]
    M -->|"Clean"| K[("Local library")]
    M -->|"Conflict"| O["Organizer checks evidence"]
    O -->|"Resolved"| K
    K -->|"Push changes once conflicts are resolved"| G
```

- Use noninteractive Git credentials over SSH or HTTPS. HTTPS also accepts `ARSI_MEMORY_GIT_TOKEN` from the environment. The first push creates the selected branch if it is missing. Keep tokens out of URLs and YAML.
- Each branch holds its own graph. A local library binds to one repository and branch. To switch either one, choose a new `library`. To copy existing findings into that library, use [offline transfer](#transfer-offline).
- If ARSI cannot verify the local binding, startup stops. Once the binding is verified, consolidation can continue locally during a network outage.
- The last sync is the merge base. Edits to different findings merge independently. The Organizer reviews incompatible edits to the same finding. Unresolved conflicts pause pushes. Git failures preserve local work. Backfill can sync manual edits even with no pending calls.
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
- Compare measured models, versions, hardware and workloads. `updatedAt` records editing time.
- Libraries live under `.rsi/memory/<library>/`. Omitting `shared` and `sharedBranch` pauses sync for this run. A later sync includes intervening local edits. Removing the last reference drops the file from the next branch tip. Git history retains it.
- When migrating, remove `goal`, `directory` and `implementation.config.prompt` from `memory.yaml`. Memory uses the experiment description, Policy inputs and visible business records to identify the objective.
