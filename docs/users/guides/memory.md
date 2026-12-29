# Memory guide

English | [简体中文](memory_zh.md) · [Getting started](../getting-started.md)

When an Agent has Memory tools, ARSI briefly describes the available tools at the start of each new Agent session. The Agent decides whether, when and how to look up earlier attempts or shared findings. It can finish without any queries. No changes to application prompts or skills are needed.

The guidance adds a small amount of input text without making another model call. Resuming the same conversation for a delivery supplement does not repeat it. ARSI does not automatically supply historical records, recommendations or matching Watchdog fixes. Project instructions and native evaluation feedback stay unchanged. With Memory disabled or no access, the Agent receives no guidance.

## First run

New experiments with a tool-capable Agent enable Memory by default for TypeScript Policies and Greedy shorthand Recipes. Omit `memory` to inherit the Policy settings without creating `memory.yaml`. Policies with no Agent or only text-only Pi workers default to off. Resumed experiments keep their locked settings.

Text-only Pi workers never receive Memory tools or guidance, even alongside another Agent. To record Sessions with only a text-only worker, set `dreaming: false` in the Policy’s `defaults.memory`. Dreaming requires an Agent that accepts tools.

By default, Dreaming checks for material at normal completion and may incur model costs. Set `memory: false` in the Recipe to turn off Memory entirely.

### How categories are chosen

Experiments in the same working directory use `.rsi/memory/default/`. You can omit both `library` and `categories`. A new library starts empty. When Dreaming first publishes verified findings, the Organizer derives categories from them. If there is nothing to publish, the directory stays unchanged.

A downstream project can supply its own initial headings in its Policy.

```yaml
defaults:
  memory:
    categories: [Diagnostics, Validation]
```

`categories` takes effect only before the library has a version. Later experiments preserve changes by the Organizer or a person. To isolate demos from regular experiments, use separate project directories or an explicit `library`. Existing named libraries stay separate from the default library.

### Run the experiment

[Configure an Agent](configuration.md) with tool support. Run these commands in the project directory.

```sh
arsi doctor ./recipe.yaml
arsi run ./recipe.yaml --id batch-01
arsi dashboard
```

### Keep recording and queries without Dreaming (optional)

Use this default in your own Policy to keep Session recording and on-demand queries. If the Policy already has inline settings, add `dreaming: false` to the same mapping.

```yaml
defaults:
  memory:
    dreaming: false
```

To restore automatic consolidation, remove `dreaming: false` and remove the `memory` key if the mapping would be empty. With the defaults, a normal completion can publish reusable findings. Start a **new** experiment with the same library to read that version. To also authorize inspection of the raw records from `batch-01`, add `history: [batch-01]` to the new experiment's Memory configuration. A library name alone grants no access to other experiments' raw records.

## How Memory works

| Scope          | Contents                                                                                                                           | Cost                                                                                                                                             |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Session Memory | Call attempts, candidate and measurement references, optional notes, activated Reflection decisions and Watchdog recovery outcomes | The Runtime derives the index and previews from existing records with zero additional model calls or model tokens.                               |
| Global Memory  | A library of topics, findings, applicability conditions and immutable evidence across experiments                                  | Dreaming uses an Agent. Ordinary readers have no recommendation call. The brief guidance, tool definitions, queries and replies consume context. |

### Follow a Session reference

Each Session has `index.md`, `calls.jsonl` and `refs.json` under `.rsi/experiments/<id>/memory/sessions/<sessionId>/`. The call table shows the binding, path, status and input and output references. Notes show the source, ID, related objects and a bounded Preview. A preview copies recorded text, normalizes whitespace and truncates it. No model writes an abstract.

A short ID belongs to one experiment and one Session. A later Session may reference the exact measurement from an earlier one. For example, read `K1` to find the comparison baseline and follow its links to `M1` and `C1`. Check the measurement's `candidateRef` and `callId`, then the candidate's `parentRef` and `artifactRef`. A retry gets a separate attempt ID. The first evaluation `E1` still identifies the original attempt after `E2` succeeds. Read the revision on the receipt to determine which version ran.

The Runtime reuses the saved mapping on replay and index rebuild. A missing or conflicting mapping makes the affected reference unavailable. A lookup never falls back to the latest attempt. Keep the mapping with the experiment and protect the original artifacts.

### Query only what the task needs

| Tool            | Example arguments                                                | Result                                                                                                                                               |
| --------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session_index` | `{}` or `{"list":true}`                                          | Current directory or visible Sessions. Use `sessionId` for another directory.                                                                        |
| `session_query` | `{"sessionId":"round-4","outcome":"rejected"}`                   | Matching rows. Filters include `binding`, `keyword`, `status`, `source` and `outcome`.                                                               |
| `session_query` | `{"sessionId":"round-4","id":"P1","view":"diff"}`                | Actual edits against the parent. Omit `view` for details. Use `view: "materials"` to list files, then `material` to read one.                        |
| `global_index`  | `{"category":"Evaluation & Debugging"}`                          | The experiment's pinned directory. Search by `keyword` or paginate with `page`.                                                                      |
| `global_query`  | `{"model":"HSTU","hardware":"910B4"}`                            | Findings across topics. Combine filters with `topic`, `keyword`, `framework`, `dtype`, `shape` or `environment`. Use `findingId` for a full finding. |
| `global_query`  | `{"topicId":"I09","evidenceId":"E01"}`                           | A saved evidence snapshot and its full source references.                                                                                            |
| `global_query`  | `{"topicId":"I09","candidateId":"C13"}`                          | Linked evidence IDs, snapshot mode, omitted count and one page of file paths.                                                                        |
| `global_query`  | `{"topicId":"I09","candidateId":"C13","path":"model/hstu.py"}`   | A page of one source file. Add `file: true` for a temporary copy within the budget.                                                                  |
| `global_query`  | `{"source":"history","experimentId":"batch-01","keyword":"P99"}` | Authorized original records. Supply `experimentId`, `sessionId` and `id` together for details.                                                       |

Follow `nextPage` or `nextOffset` when present. Set `file: true` on a Session detail or Global evidence request for a temporary copy within the evidence limit. The Runtime removes it when the Agent round ends. Native filesystem permissions remain those of the backend. See [Agent permissions](configuration.md#agent-permissions).

The Runtime applies the branch, visibility boundary and evidence view before filtering results. Parallel siblings cannot see each other's new work. The next call can read delivered work. An execution-only view hides scores, selection outcomes and free-form notes. A shared topic summary is withheld if it could reveal a hidden finding. The experiment pins its Global version and the authorized history snapshots at startup. A newer reader with history access can see `pendingReview` and `newMeasurements` for a previously cited candidate. Follow those references through `source: "history"` before changing a conclusion.

### Share candidate source on demand

In the local dashboard, select a linked candidate such as **C13** in a finding. Open **Changes** or **Evaluation** to check the cited records. **Files** opens the saved source list. Filter by path and select one file to load it. The public read-only dashboard hides evidence.

An Agent can use `global_query` with a `findingId` to inspect `candidateLinks`, then use the topic and candidate IDs above. Use a returned `evidenceId` with the topic to read a diff or measurement. If several sources use the same short ID, add the chosen `evidenceId` to the candidate query. A query for a path cannot select an ambiguous source. Check the receipts and applicability conditions before relying on the finding.

To include source files, set this option in the publishing experiment's Memory configuration or its backfill configuration.

```yaml
evidence:
  view: training
  candidateSnapshots: full
```

- Omit `candidateSnapshots` to keep source capture off. Existing structured diffs and evaluation receipts can still provide links. A diff can include an entire new file. To add missing snapshots, backfill from the original experiment with capture enabled.
- `changed` saves the complete current contents of eligible files added or modified against the parent. `full` also saves unchanged source files. Capture is limited to candidates referenced by verified training evidence. It reads sealed artifacts only.
- Capture selects UTF-8 source files, scripts, patches and Markdown. It skips binary files, hidden paths, weight and dataset files, cache directories and unsupported formats. It applies Memory redaction and marks altered files. Check source content before sharing. A snapshot can contain proprietary code and is not a runnable copy of the experiment.
- Identical file contents are stored once. The per-material limit applies to each file and its index. The evidence budget also bounds capture. Check `omitted` and `snapshot` before assuming coverage. A missing snapshot leaves the receipt available.
- Export and Git sharing include the referenced indexes and files. Use a reader that supports candidate snapshots before enabling them on a shared branch. Recipients can read the saved files without access to the original experiment. No raw history permission is added. Queries load source text only when a file is requested.

### Choose Session boundaries in TypeScript

Without markers the experiment uses `default`. A checkpoint preserves an open Session. It does not start a new one. For example, in a [TypeScript Policy](writing-policies.md) with a retained candidate and its measurement, call this helper inside `run`.

```ts
import type { PolicyContext } from 'arsi/policy';

async function proposeRound(
  ctx: PolicyContext<{ proposer: 'contract.proposer' }>,
  parentRef: string,
  incumbentMeasurementRef: string,
) {
  await ctx.session.start('round-4');
  await ctx.memory.write({
    id: 'comparison-base',
    text: 'Compare against the parent retained in round 3.',
    refs: [parentRef, incumbentMeasurementRef],
  });
  const result = await ctx.invoke('proposer', {
    parent: parentRef,
    goal: 'Reduce latency without a tail regression.',
    evidenceRefs: [incumbentMeasurementRef],
  });
  await ctx.session.end();
  return result;
}
```

Await any call whose output you need before writing a Policy note. Names may repeat. Each start creates a new ID. Sessions cannot nest. Use `await ctx.session.resume(ctx.session.resumable.id)` when a saved Session exists and should continue in a new attempt. `ctx.memory.write` appends `PolicyMemory`. It accepts full candidate and measurement references from this experiment. Calls outside explicit Sessions use `default`.

A note inherits the visibility of all results and business rejection messages delivered to its writer, even when omitted from `refs`. A restricted reader cannot retrieve it by ID, preview, or keyword. A rejected reference can be corrected using the same note ID. Repeating the same ID and content keeps the first note and its original visibility. A conflicting body is rejected. After an interrupted write, only an exact matching record confirms the write. An unconfirmed Policy write stops execution for recovery.

## Configure Memory

A Recipe that omits `memory` inherits `defaults.memory`. Setting `memory: true` enables Memory and retains inline Policy settings or its configuration file. The default evidence view is `training` and the limit per new material is 262,144 bytes.

Keep workflow-specific constraints in the Policy. For example, Harness² uses execution evidence and excludes the final selector from Memory queries.

```yaml
defaults:
  memory:
    evidence: { view: execution }
    targets: { exclude: [selector] }
```

A Policy can also use `memory: { configFile: ./memory.yaml }`. Choose either inline settings or a file. Resource paths resolve relative to the declaring file. A Recipe accepts a boolean or `configFile` only. A Recipe file replaces the entire Policy Memory configuration, so retain any necessary evidence filters and access restrictions.

- The Organizer may revise categories and summaries, move findings or merge topics. Group findings by problem and record models and hardware in the conditions.
- `targets.include` and `targets.exclude` select business bindings that get tools. `include: []` selects none. Scope the source material separately with `evidence.includeBindings`, `excludeBindings`, `includeSteps` and `excludeSteps`. Step filters match the slash-separated names from `ctx.step`. `training-summary` restricts the candidate and feedback surface. `execution` restricts training feedback.
- All writers are off by default. Only an authorized caller gets `write_session_note` and a short optional writing instruction. Business callers append `AgentMemory`. Reflection and Watchdog can add notes separately when permitted. The Runtime records only an activated change as a Reflection decision. The decision is visible only when all source calls are visible, including comparisons with earlier Sessions. It records Watchdog incidents and updates the recovery outcome from replay receipts even without a writing Agent. A hypothesis never overwrites those records.
- The built-in plugin `memory.experience` uses `policy.memory.dreaming`. Set `implementation.config.agentRef` to select a binding backed by a registered Agent. Otherwise Memory uses the sole eligible Agent or falls back to the default Pi Agent. It keeps its own instance with the initial settings across Strategy revisions and restarts. Replacement operations must implement [the Memory contract](../../../src/contracts/plugin-types/memory.ts).

### Consolidation timing and frequency

| Memory trigger                                            | When it runs                                                                                                                            |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Omit `trigger` or set `trigger: { on: policy-completed }` | Default. Once after normal completion, including an early successful exit. Omit `every`. Cancellation does not run final consolidation. |
| `trigger: { on: session-completed, every: 3 }`            | After every third successfully completed Session.                                                                                       |

With periodic triggers, completion checks for remaining changes. The Runtime skips an unchanged snapshot even when the last successful review produced no new finding. A new measurement can reopen an earlier Session. Explicit backfill can review unchanged material.

The Lead starts with the experiment identity, brief goal and metric fields when available, and counts for up to 20 changed Sessions. It can page through all visible Sessions with `session_index`. The initial prompt omits bulk Policy inputs and call lists. With no tasks and no findings, only the Lead runs. A direct finding proceeds to the Organizer. Delegated questions may overlap or omit Sessions. Each Analyzer reads only its assigned Sessions. Organizer runs once if there are any findings. Every finding needs conditions and proof from a verified detail read. An unavailable reference or malformed submission fails review. Unselected material carries no claim of review.

`budget.timeoutSeconds`, `budget.evidenceBytes` and `budget.tokens` apply to the consolidation. Native calls may report usage only at the end. A token cap checks total reported usage, including cache reads, before further dispatch and publication. Missing usage blocks further dispatch under a token cap. Inspect `knownTokens`, `unknownRounds`, `cachedInputTokens` and `uncachedTokens` in the evolution run. An unavailable cache breakdown stays unknown. Query bytes are diagnostic. Do not add them to reported tokens. Interrupted stages resume from durable receipts without republishing an already confirmed version.

## Backfill an existing experiment

```sh
arsi memory backfill batch-01 --dry-run
arsi memory backfill batch-01
arsi memory backfill batch-01 --config ./memory.yaml --call "$CALL_ID"
```

Preview `sources` and the selected Agent before running. Actual backfill can make model calls and publish a new version. It uses the saved Memory configuration and the Agent locked at initialization, even if a later revision changed the business Agent. It can restore the Agent’s files from saved artifacts without the original Recipe, Strategy directory or Harness executable. If Memory was disabled, backfill uses built-in defaults. `--config` replaces the Memory settings. Use `--call` for a scoped review.

## Enable sharing

To bring findings from a named library such as `team` into the project default, export with `arsi memory export ./team.json --library team`, review the contents and run `arsi memory import ./team.json`. The named library is preserved. For an older SQLite library, export with the previous CLI first, retain a backup and import the bundle into a fresh library. The importer discards legacy relation edges. `--replace` replaces a local library and is refused on a Git-bound library.

For Git sharing, use `shared: git@github.com:my-team/my-project.git` and a dedicated `sharedBranch: memory/team`. The default branch is `arsi-memory`. Use the same library and branch on each machine. Review the topics and evidence before the first push. Shared content includes `catalog/index.json`, topics and their referenced evidence. Conflicts retain local work and require reconciliation before publication. Use a fresh branch when transferring from an older layout.

## Browse and edit project Memory

The dashboard shows topics, summaries, findings and evidence. Review per-call Memory metadata to distinguish access to tools, queries and actual replies. Reading a finding alone cannot establish that it influenced a decision.

Global libraries live under `.rsi/memory/<library>/`. `HEAD.json` points to an immutable version containing `index.md`, `manifest.json`, `sources.json` and `topics/<id>.md`. Evidence lives in `evidence/`. `I09/E01` identifies an evidence item within that version and topic. Session `E1` identifies a call attempt. Use the dashboard or a validated publication to change the catalog. Hand-editing a published file invalidates the version.
