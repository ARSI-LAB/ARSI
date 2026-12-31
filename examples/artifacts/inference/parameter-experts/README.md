# Parallel experts for vLLM Ascend tuning

Use this example to study how independent experts can tune one inference endpoint. The [TypeScript Policy](policy.ts) starts proposals concurrently, measures one candidate at a time and gives each expert its own results. The [Recipe](recipe.yaml) uses the same baseline, target and tuning skill as [Parameter Agent](../parameter-agent/README.md).

The single-agent example can already consult several specialists and submit a batch. Here each expert can request its own experiment. A fast expert may start the first measurement earlier, but the device still runs every benchmark serially. A new best can invalidate queued work. Compare time to the same number of completed evaluations and time to a useful improvement before choosing a workflow.

```mermaid
flowchart TD
  A["Evaluate baseline and save checkpoint"] --> T["Read team.roster"]
  T --> D["Policy fills available slots"]
  D --> E["Independent Proposers · one workspace per call"]
  E <-->|"plans and questions"| B["board.shared"]
  E -->|"one candidate"| Q["Queue · check prior decisions and parent"]
  Q -->|"current and unmeasured"| V["AISBench · exclusive endpoint"]
  V --> S["Selector · keep or replace incumbent"]
  E -->|"no change"| F["Record outcome and expert feedback"]
  Q -->|"duplicate or stale"| F
  S --> F
  F -->|"room in Session"| D
  F -->|"limit or stall · finish pending calls"| C["End Session · checkpoint and Memory"]
  C -->|"more work · same Strategy"| D
  C -->|"optional Reflection activates revision"| T
  C -->|"finished"| O["Return selected configuration and trials"]
```

## Expert configuration

The Recipe lists the two domain experts first. They can start together. When a slot opens, Global gets its first turn before an ordinary retry. It can use any measurements available at that point. If the first call failed or made no change, Global can start with an uncovered question. No expert approves another expert's work.

For example, Domain A could test a cache setting with the scheduling limits fixed. Domain B could vary the batch size with the execution mode fixed. Global could check whether a throughput gain from a rejected trial survives under a different batch size while meeting the latency targets.

Set each expert's `focus` under `bindings.team.config.members`. These instructions guide exploration. Every expert can change any supported setting. The keys are expert IDs and the model profile defaults to `standard`.

```yaml
members:
  domainA:
    focus: Investigate execution modes and cache pressure.
  domainB:
    focus: Test scheduling limits and token batching.
  global:
    focus: Combine measured gains and isolate the effects of coupled settings.
    model: reasoning
```

| Profile     | Proposer binding | Agent binding    |
| ----------- | ---------------- | ---------------- |
| `standard`  | `standard`       | `agent`          |
| `reasoning` | `reasoning`      | `reasoningAgent` |

Both profiles use the default Codex model until you specify models. Set `options: ['-c', 'model="your-model"']` in either Agent binding's `config`. The profile names refer to bindings, so an expert can change profiles without editing credentials.

## Search and review

| Recipe field under `policy.config` | Example | Meaning                                                                                                                                       |
| ---------------------------------- | ------: | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `maxConcurrentExperts`             |       2 | Limit outstanding assignments, including those waiting for the endpoint. Each expert has at most one. Omit for the size of the active roster. |
| `maxAttempts`                      |      20 | Limit all Proposer calls, including discarded work. A smaller budget than the roster can leave some experts uncalled.                         |
| `maxTrials`                        |      12 | Limit completed candidate comparisons after baseline. Defaults to the attempt limit.                                                          |
| `reviewInterval`                   |       8 | Maximum completed comparisons in one Session. A value of one leaves only one trial slot.                                                      |

Within a Session the Policy refills slots as experts finish. Each active call reserves one possible measurement. The queue looks up the exact `candidateRef` first. A duplicate links to the original accepted or rejected trial, even when its parent has since lost. Other proposals based on an old parent are marked `stale`. Different parents or different file bytes can produce different references for equivalent parameters.

A prerequisite rejection counts as a completed comparison even if the selector returns a null objective. Failed measurements can retry. A skipped or failed call releases its trial reservation but uses an attempt. Confirmed business rejections can become feedback. Runtime cancellation, exhausted budgets and unknown outcomes stop the run.

### Shared notes

Set `boardRef: board` on a default file-editing `proposer.agent` to grant two tools during exploration. Omit it to disable them for that binding. The backend must support dynamic tools.

- `post_board({ content: "@domainB try 8192 while I check cache pressure?" })` publishes up to 1,000 characters immediately. The host supplies the expert ID, attempt and team revision. The successful operation receipt is the stored message, even if its author later returns `no-change`.
- `read_board({ limit: 5 })` returns recent entries in chronological order, scoped to this experiment, Board binding and evidence view. The default is 10 and the maximum is 20. The same expert can read again during its call.

The [expert prompt](prompts/expert.md) asks experts to check peers' plans, post their own hypothesis early and share useful results on the next turn. `observations.inFlight` lists peers already dispatched when this call started. It cannot predict later calls. Compare a trial's `score` against `parentScore` and check the constraints before attributing gains. Experts decide when to post, read and respond. Mentions are plain text. They never pause or wake an expert. Keep secrets, raw logs and private samples off the board. Notes are unverified leads. The evaluator and selector establish outcomes. The example excludes Board receipts and backend calls from the configured review evidence. Keep Team reads visible because later calls depend on them.

### Session boundaries

A Session ends after its pending calls settle. A slow expert can delay this point. Runtime saves the selected candidate, measurements, counters and trial history. [Memory](memory.yaml) consolidates evidence after each Session and checks for remaining work at completion. Promise objects and running evaluations stay local to the Session. Recovery starts from a saved checkpoint. Work in an unfinished Session may repeat. Confirm that the old endpoint is free before restarting.

Reflection is off by default. To enable [roster review](prompts/reflection.md), replace `reflection: false` in the Recipe with `reflection: { configFile: ./reflection.yaml }`. The [preset](reflection.yaml) reviews cumulative evidence at each completed Session. It asks the Agent to edit `bindings.team.config.members` in the Strategy's `config.json`. **This is prompt guidance. Reflection can edit the whole Strategy and generated code runs with the worker's permissions.** Use an isolated host for untrusted code.

On activation, Runtime re-enters the Policy with saved state. The Policy reads the new roster, gives new and reassigned experts priority, and retains the incumbent and counts. A revision at the end of the search has no remaining trials. With no revision, the same roster continues.

### Results

Check `status` before deploying the selected candidate. The output includes `measured`, `sessions`, `trials`, `members`, `teamRevision` and `stopReason`. Each trial records its dispatched role and roster revision.

- `max-trials` or `max-attempts` indicates which limit ended the search.
- If everyone pauses, the Session ends early. A second stall on the same roster without a completed comparison ends the run with `consecutive-no-change` or `no-progress`. Inspect individual trial outcomes for failed or repeated proposals.

## Configure and run

From the repository root, check the trusted Strategy without starting a model or inference endpoint.

```sh
dir=examples/artifacts/inference/parameter-experts
pnpm arsi policy check "$dir" --recipe "$dir/recipe.yaml"
```

Follow the [deployment instructions](../parameter-agent/README.md#usage). Keep the sibling directories when copying the example or update the relative paths. Configure the baseline, lifecycle script, credentials, SSH, tokenizer and AISBench paths. The selector maximizes request throughput subject to P90 TTFT of 1,000 ms and P90 TPOT of 100 ms. Keep the Policy goal aligned with those constraints.

The Recipe reserves 21 evaluations for the baseline and up to 20 attempts. Board calls consume the operations budget. Adjust both budgets when increasing the search limits.

```sh
arsi doctor /path/to/parameter-experts/recipe.yaml
arsi run /path/to/parameter-experts/recipe.yaml --id parameter-experts-01
```
