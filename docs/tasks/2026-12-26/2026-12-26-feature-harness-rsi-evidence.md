# Harness RSI evidence integration and paired experiments

Feature and experiment · Implementation complete, release integration pending.

This work implements the 2026-12-26 design “Harness RSI 如何按需读取 Evaluator 评测证据” for the ARSI optimizer on [qjys/ARSI master at ac2c9efe](https://github.com/qjys/ARSI/commit/ac2c9efeae2822d9fa9def7b72a2a640a867da00). Evaluator [#97](https://github.com/ARSI-LAB/ARSI-Evaluator/pull/97) supplies the read-only evidence API at `4b5feb02`.

## Tasks and acceptance criteria

| Work | Implementation | Acceptance |
| --- | --- | --- |
| T1. Bind results | Record an optional, content-checked Harness index on a successful AgentBench measurement. Use official selected attempts and existing accounting. | No new mandatory artifact, no copied trajectories and no changes to grade, selection or non-Harness measurements. |
| T2. Enforce visibility | Resolve input references, ownership, allowed task set, selection and the requested projection in the host. | Reject protected splits, mismatched and stale sources. Changing only a grade cannot change execution-only evidence. |
| T3. Build compact input | Reuse the agent editing and text-only paths, prioritize goal-specific evidence and keep trace reading lazy. | Keep aggregate denominators, missing observations and incomplete usage explicit. Do not add an extra model call to summarize. |
| T4. Add optional reads | Connect a single read-only query tool to the scoped Agent round. Bound aliases, fields, pages, responses and cumulative reads. | Exercise the SDK, cancellation, replay, Memory coexistence and unsupported workers without publishing a candidate through a read. |
| T5. Check compatibility | Add targeted tests, update both user guides and run the repository checks. | Legacy measurements remain usable. Verify a compatible SDK installation outside the source tree. |
| T6. Compare real runs | Use identical frozen evidence for paired A (original), B (compact), C (compact and query) proposals, then measure multi-round optimization and score held-out tasks. | Separate optimizer and solver usage. Record tool reads, actual outcomes, missing data and experimental limits. |

## Implementation and availability

The goal was to lower optimizer input while preserving useful diagnostic evidence, eligibility for selection and the distinction between a missing observation and a negative outcome. Use B for regular training proposals once the SDK is available. C is useful for investigating one specific gap. In these runs B used the fewest optimizer Tokens and all three modes reached the same final scores.

- T1. [The adapter](../../../src/plugins/shared/evaluator-adapter/evidence-index.ts) adds a typed `measurement.harness-evidence/v1` extension when the SDK supports it. The reference resolves relative to the evaluator call or retry directory. It binds the candidate, selected attempts, solve-stage durations, outcomes, accounting completeness and SDK view stamp. The original archived results and traces stay in place.
- T2. [The Manager](../../../src/runtime/manager/harness-evidence.ts) resolves the running built-in proposer's actual input, measurement owners, successful evaluator calls, split and task selection. The host checks the allowed view, model worker and mode. Harness² uses execution only. Neither a validation task nor an anonymous delivery grants query access. The new service is unavailable to restricted plugin workers.
- T3. [The summary](../../../src/runtime/services/facts/harness-summary.ts) counts the complete authorized selection, identifies unjudged and score-only cases separately and preserves partial usage. It samples at most two training cases or four execution sources. Quality, resources, tools, usage and latency have different projections. Tool-focused examples can open representative trajectories. Ordinary quality summaries do not parse ATIF. Text-only proposals receive inline JSON. File editing uses one `context/measurements.json` with no redundant metrics file in compact mode.
- T4. [The query tool](../../../src/runtime/services/agent-execution/evidence-tool.ts) attaches after admission, alongside Memory. Short aliases and current-view cursors resolve inside the host. The tool returns filtered structure and bounded public task excerpts. It omits raw agent text, tool payloads, solution keys and private verification logs. There are at most 12 admitted reads, with a 4,096-byte cap per summary or response and a shared 60,000-byte ceiling subject to lower host limits. Recovery restores the charged budget and can reissue a page position. A read never publishes a candidate.
- T5. The [English](../../users/guides/configuration.md) and [Chinese](../../users/guides/configuration_zh.md) configuration guides cover the three modes and the worker boundary. Training proposals default to `compact` with compatible evidence. Execution proposals retain `legacy` unless explicitly configured. An explicitly requested new mode reports a fallback when the SDK or index is unavailable.
- T6. The experiments below use the real optimizer and real evaluated Agent, with Tracer disabled throughout. The A/B/C choice changes the evidence consumed by the proposer. It does not change the formal evaluator or selector.

### SDK release gate

The latest official tag checked was `0.0.9` at `394d33d4`. It lacks both read-only exports. This branch keeps the release pin and lockfile required by the repository. **An ordinary frozen install currently uses original feedback.** To enable the new paths in a release, update the dependency and lockfile when an official tag provides both APIs, then rerun the checks. Historical results without an index retain the original path.

For the preview, use Node 24.22.1 and pnpm 11.22.0 in two disposable checkouts. The Evaluator source used for the experiment was [4b5feb02](https://github.com/qjys/ember-evaluator/commit/4b5feb02da9bb087feb30092d3bce6ae7768ea46). Its package version reads `0.1.0`. We built the package locally from the PR revision. The following commands keep the temporary dependency change out of the delivery checkout. The archive name alone does not identify the revision. Start in a fresh parent directory with this ARSI branch checked out at `ARSI/` and the exact Evaluator revision at `Evaluator/`.

```bash
(cd Evaluator && pnpm install --frozen-lockfile && pnpm build && pnpm pack --pack-destination ..)
cd ARSI
pnpm install --frozen-lockfile
pnpm add file:../arsi-evaluator-0.1.0.tgz
node scripts/build.mjs
node --input-type=module -e "import * as s from 'arsi-evaluator'; if ([s.openHarnessEvidence,s.compareHarnessRuns].some(f => typeof f !== 'function')) process.exit(1)"
```

Keep the run directory available for queries. A missing or changed SDK tree can leave counts from the archived index available while making further details unavailable. Do not grant a native shell access to secrets or protected splits on the assumption that this tool isolates the filesystem.

## Real-model experiment

### Protocol

We ran three arms in WSL on Linux. A used `legacy`, B used `compact` and C used `query`. All used the same compatible SDK including the optional index, so A measures the original evidence path on the integration branch. The Harness² prompts describe both input formats in all arms. There was no separate baseline checkout for timing the SDK upgrade.

- Both roles used `deepseek-v4.1-flash`. The optimizer used `agent.pi` with thinking off, a 262,144-token context window, 4,096 maximum output tokens, zero automatic retries, a 150-second request timeout and a 300-second execution timeout. The evaluated Agent used SimpleAgent runtime `1.1.0` with local execution, concurrency 2 and a 150-second unit timeout. Memory, Reflection and Watchdog were off. No summarization model was used.
- Greedy edited only `AGENTS.md` and proposed one candidate per iteration. The shared goal required a concise general improvement backed by an observation, with no individual answers or task-specific code. The audit goal additionally emphasized tool procedure. The selection metric was `successRate` with strict improvement. A tie retained the incumbent. All experiment questions were custom arithmetic or counting problems in GSM8K format with programmatically calculated answers. These are not official GSM8K or Terminal-Bench results.
- A separate test launcher captured one real initial Evaluator run per scenario. For the other two arms, it verified the candidate, task file, model and effective settings, copied the sealed baseline and checked the entire file tree by SHA-256. Each experiment then archived its own Measurement referencing the same initial run ID and snapshot digest. On later live evaluations the launcher checked the local dataset hash and retained the original registered dataset location for consistent source identity. No optimizer response, proposal, candidate evaluation or selection was replayed.
- Short tasks ran B/A/C, tool arithmetic A/C/B, monthly audit A/C/B and format migration C/B/A. No provider seed was fixed. All eight rounds of the first three scenarios used identical incumbent evidence across arms. Format migration round 1 was also paired. Round 2 used the different selected edits. Summaries for the same selection reproduced byte for byte in B and C. We report both the nine paired rounds and the full online result.
- Count optimizer `usage.reported` once per call, round, run and usage ID. All reports here were incremental. Input includes cache reads and writes. Output is counted once. An independent loopback monitor on each model route recorded numerical provider usage and matched the optimizer's input/output pairs and totals. Solver totals came from official selected attempts. Removing copied baselines exactly reconciled those totals with the live Solver route. The monitor kept real model credentials outside both Agent environments.
- Times are descriptive. Agent seconds sum recorded Agent call spans, including overlaps in Harness². Wall seconds include initialization, evaluation, proposal and selection. Only one arm per scenario paid the live baseline time. Concurrent checks, provider caching and runtime variance make wall times unsuitable for estimating the causal overhead of this feature. No price or billing claim follows from a Token reduction.

### Greedy results

Each cell lists actual optimizer Tokens by iteration and the scenario total. Initial evidence is identified by the first 12 characters of the sealed snapshot digest. Scores show initial and selected training results for each arm.

| Scenario and digest | A original | B summary | C summary and query | A, B and C |
| --- | ---: | ---: | ---: | --- |
| Short · `d98aab238f9e` | 77,739 + 58,990 + 85,406 = **222,135** | 11,474 + 16,484 + 15,583 = **43,541** | 28,333 + 25,275 + 32,136 = **85,744** | 4/4 → 4/4 |
| Tool arithmetic · `80f9328cc986` | 193,701 + 198,625 + 108,660 = **500,986** | 17,713 + 18,219 + 15,667 = **51,599** | 30,008 + 31,564 + 39,511 = **101,083** | 4/4 → 4/4 |
| Monthly audit · `770fbcfcfe28` | 47,189 + 57,663 = **104,852** | 20,374 + 19,064 = **39,438** | 25,389 + 28,660 = **54,049** | 1/1 → 1/1 |
| Format migration · `cb3220f51e87` | 104,216 + 61,173 = **165,389** | 17,228 + 16,227 = **33,455** | 25,939 + 39,237 = **65,176** | 0/4 → 4/4 |
| Same incumbent and evidence · 9 rounds | **932,189** | **151,806** (−83.7%) | **266,815** (−71.4%) | Excludes only migration round 2 |
| Full runs · 10 rounds | **993,362** | **168,033** (−83.1%) | **306,052** (−69.2%) | 1 accepted proposal in each arm |

| Greedy accounting, 10 rounds per arm | A | B | C |
| --- | ---: | ---: | ---: |
| Optimizer input, including cache | 975,959 | 155,276 | 289,915 |
| Of which cache read | 771,328 | 120,192 | 246,400 |
| Remaining input | 204,631 | 35,084 | 43,515 |
| Optimizer output | 17,403 | 12,757 | 16,137 |
| Median per proposal | 81,572.5 | 16,856 | 29,334 |
| Model responses with usage / responses | 63/63 | 49/49 | 74/74 |
| Evidence calls / model turns issuing them | 0/0 | 0/0 | 63/30 |
| Agent seconds / full wall seconds | 126.41 / 481.99 | 94.40 / 518.34 | 120.25 / 544.26 |
| Selected Solver Tokens including shared initial runs | 265,208 | 292,661 | 274,087 |
| Live Solver Tokens excluding copies | 239,654 | 224,588 | 214,418 |
| Attempts with complete accounting | 47/47 | 47/47 | 47/47 |

Cache writes reported by the optimizer were zero. C consumed 82.1% more optimizer Tokens than B in the full runs. B also had the highest recorded Solver usage including the common baselines. The optimizer savings did not guarantee a lower Solver bill or shorter evaluation.

### What the optimizer changed

- **Short.** Four tasks covered digit counts, arithmetic, blocked steps and repeated rounding. Each baseline used one request and zero tool calls. All proposals tied. The four held-out tasks scored 4/4 for the retained instructions.
- **Tool arithmetic.** Four tasks covered a filtered sum, a time-dependent balance, coin combinations and a blocked lattice. Their baseline had 11 requests and seven tool calls in total. All proposals tied. A separate four-task holdout scored 4/4.
- **Monthly audit.** One task requested a separate sequential computation for each of 12 account closings. The baseline and six live candidate evaluations each recorded 13 requests, 12 tool calls and 17 steps. All earned 1/1 on the final numeric answer. The grader evaluated the numeric answer only. The recorded tool sequence was checked separately. There was no additional audit holdout.
- **Format migration.** The initial instructions required a boxed LaTeX number and prohibited hash marks, conflicting with the required `####` final-answer marker. Round 1 in each arm learned to prioritize the task's format. Round 2 tied. No selected file contained a task-specific answer. The migration used the short training and holdout sets with a different initial instruction file. It tests a repairable format mismatch, so the result cannot establish improved general reasoning.

For short and tool arithmetic, the selected instructions in every arm had the same digest as the initial file. We evaluated each distinct file once on its corresponding holdout, and did not count identical files as independent repeats. Migration had four distinct files. Holdout labels were kept out of the proposal and selection paths.

| Migration holdout · same four unseen questions | Valid scores | Passed | Solver Tokens |
| --- | ---: | ---: | ---: |
| Initial worksheet | 4 | 0 | 14,254 |
| A selected | 4 | 4 | 14,608 |
| B selected | 4 | 4 | 13,807 |
| C selected | 4 | 4 | 12,346 |

On an additional offline comparison of each migration baseline against its first accepted edit, the SDK returned `unverified` on all 12 pairs because its archived model condition was unknown. The official scores above are observed scores. We preserved the SDK's qualification and did not treat this as an independently certified causal effect.

### Data volume and query cost

| Evidence in bytes per proposal | A measurements | A metrics | B and C measurements | B and C metrics |
| --- | ---: | ---: | ---: | ---: |
| Short | 55,351 | 2,083 | 531 | 0 |
| Tool arithmetic | 59,346 | 2,083 | 605 | 0 |
| Monthly audit | 31,059 | 2,083 | 607 | 0 |
| Format migration, both rounds | 57,325–57,991 | 2,083 | 532 | 0 |

The table measures context files. The separate input file was 910 bytes in A and 612 bytes in B/C. Bytes do not map to a constant number of Tokens. Over ten C proposals the receipts charged 5,686 bytes for summaries, 8,740 for declarations, 1,786 for arguments and 20,877 for results. The 62 admitted calls took 1,746 ms summed on the host. One additional request hit the read ceiling. Three of the 63 calls contained continuation cursors. The optimizer accounting includes all of them and subsequent history reads.

A second diagnostic used the same monthly audit baseline and the same C tool, with a different explicit read instruction for each one-round proposal. These runs are excluded from the ten-round comparison. Each candidate scored 1/1.

| Requested and observed reads | Tool result bytes | Model responses | Optimizer Tokens | Agent seconds |
| --- | ---: | ---: | ---: | ---: |
| Tool present, unused | 0 | 5 | 19,204 | 8.78 |
| One behavior read | 380 | 5 | 19,426 | 9.07 |
| Steps and two continuations | 1,063 | 8 | 32,566 | 12.55 |

The three-page case had 69.6% more optimizer Tokens than the unused-tool case. These are separate stochastic proposals with different instructions. They illustrate the cost of repeated turns and cannot estimate a fixed per-read surcharge.

The new index occupied 414 bytes for one task and 898–902 bytes for four. Each extension reference was 218 bytes in compact JSON. The 42 Greedy measurements across all arms stored 33,381 index bytes and 9,156 reference bytes before filesystem overhead or deduplication. This excludes pre-existing archives, proposal workspaces, receipts and conversation traces. It measures the index contribution only.

### Harness² with multiple sources

An additional one-task experiment used the blocked lattice case, `k=1`, the shared Base snapshot `8ea2a3c26494` and the order B/A/C. INV and DOM looked at Base. Composer received Base plus the two evaluated probe candidates. The anonymous selector saw only deliveries. All four evaluations per arm scored 1/1. The INV/DOM results differ by arm, so a Composer total is an online cost comparison. Only the initial Base inputs are paired.

| Optimizer Tokens by role | A | B | C |
| --- | ---: | ---: | ---: |
| INV | 32,644 | 30,924 | 36,004 |
| DOM | 37,388 | 28,785 | 33,986 |
| Composer | 67,546 | 41,935 | 90,904 |
| Anonymous selector | 8,864 | 6,925 | 8,938 |
| **All optimizer roles** | **146,442** | **108,569** (−25.9%) | **169,832** (+16.0%) |
| Input / cache read within input / output | 139,021 / 103,168 / 7,421 | 99,532 / 81,280 / 9,037 | 159,419 / 138,240 / 10,413 |
| Responses with usage / responses | 19/19 | 21/21 | 27/27 |
| Agent seconds / wall seconds | 42.99 / 109.26 | 53.08 / 93.87 | 65.37 / 114.74 |
| Selected Solver Tokens | 26,046 | 19,650 | 23,322 |

B and C received 274 bytes of INV evidence with tool facts, 524 bytes for DOM and 1,660 bytes for the three-source Composer. The original Composer workspace had 5,662 bytes of measurements and 32,777 additional context bytes. Compact workspaces retained 235 additional context bytes. These counts exclude `input.json`.

In C the query tool was offered to all three proposers. INV needed zero reads. DOM made two. Composer issued 17, of which ten succeeded, two were denied and five hit the ceiling. The total of 19 attempts included six continuation requests and spanned seven model turns. Host receipts charged 2,458 summary bytes, 2,577 declaration bytes, 428 argument bytes and 3,135 response bytes, with 182 ms for admitted reads. The anonymous selector received only `select`. No graded fields were present in the compact execution projections. Composer alone used 48,969 more Tokens in C than in B despite equal summary sizes.

### Checks, pilot runs and limitations

- The [focused tests](../../../tests/unit/harness-evidence.test.ts) cover split protection, view independence under altered grades, source ownership, score zero, missing coverage, timeout, cancellation, pagination, memory coexistence, budget recovery, missing data, unsafe paths and comparison gates. A clean install following the preview procedure exposed both SDK functions and passed 31 targeted tests across portable plugin sources, Harness evidence, general projections, proposer evidence, Manager limits and Greedy recipes.
- Offline validation on the final build re-opened the 12 Greedy runs, three final Harness² runs and three read probes. After collapsing identical baseline runs, 128 distinct selected task attempts matched SDK selection, grades, official usage and completion. We read 158 request pages and 286 step pages, covering 374 SDK requests, 886 steps and 257 tool calls. For every task the per-layer nearest-rank P50/P95 for TTFT, first text, first reasoning, first tool, duration and longest gap matched recomputation from request pages. TTFT was present for 374/374 requests and first text for 128/374. This checks the projection against saved requests. Absolute provider timing remains unverified. No real HTTP-layer claim follows from this SDK-layer sample.
- The 27 offline summary builds took 27–98 ms individually in one local pass. They included fixed input selections, three-source summaries and optional tool-focused reads. These timings depend on filesystem state and concurrent work. B and C projections of each identical selection matched. Replaying the finalized projection against archived live runs also checked that the late compatibility and receipt fixes did not change the Greedy summary bytes. Usage was available on all 271 optimizer responses across these 18 runs.
- Initial setup failed before inference when the default SimpleAgent runtime version was unavailable. All measured runs used `1.1.0`. An early replay retained a different registered dataset location, which correctly failed the comparison check. The launcher then retained the recorded location after verifying the content hash. The first completed short C pilot used 80,365 Tokens with seven denied requests out of ten. After adding explicit alias examples and missing-ID feedback the reported run used 85,744 Tokens with 12/12 successful calls. The higher result is the one included above.
- An earlier Harness² pass, before adding representative behavior to explicit `tools` focus, used 143,206 / 81,265 / 169,434 optimizer Tokens in A/B/C. We reran all three arms with the same frozen Base after that change. Reported totals use the second pass only. Both passes showed C above A. There is no evidence here that default querying improved scores.
- An early test mirror copied executable bits from a Windows checkout, invalidating protected prompt edits. A clean Git checkout fixed the permissions. A subsequent test exposed a real undeclared logging import in the portable proposer. Moving the warning to the Manager restored its dependency boundary. The portable-plugin and Harness suites passed together (14 tests).
- Real-model scope was Pi file editing with SimpleAgent on these custom tasks. Other agents, Codex tool execution, GEPA, WikiSkill, production-scale datasets and resource attribution were not evaluated with paid models. The deterministic checks do not establish real-world gains on those workloads. Sensitive body queries and comparisons that require a mutable runtime are outside this implementation.
- A separate offline check used a read-only copy of the historical Terminal-Bench `html-js-filter` run referenced in the design. No new Solver or optimizer call was made. The training and execution views each returned 34 SDK requests across nine pages, all TTFT observations (P50 768.14 ms, P95 1,506.374 ms), 34 tool calls and a missing tool result at step 11. Request 8 failed without usage. The other 33 input/output pairs summed to the official 2,639,456 known Tokens and the summary said `partial`. The training projection retained the failure while the execution projection omitted it. The 13th read returned `budget_exhausted`. This sample is excluded from A/B/C totals.
- `pnpm check:package` passed in a separate checkout using the release pin. The isolated installation, CLI diagnostics, adapter measurement, evidence, cleanup, resume and operator consumer checks completed. pnpm warned that it could not link a nested YAML executable. The ARSI consumer checks did not require that executable.
- The final release-pinned `pnpm check` passed in WSL, including formatting, lint, architecture, documentation, both TypeScript checks, the test suite and build. Of 1,929 tests, 1,919 passed, none failed and 10 Windows or macOS cases were skipped on Linux. The installed `0.0.9` adapter correctly reported the optional SDK as unavailable. Documentation links, CSV aggregates and the staged diff were checked separately.
