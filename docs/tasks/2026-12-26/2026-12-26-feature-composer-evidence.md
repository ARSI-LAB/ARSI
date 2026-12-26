# Harness² evidence and paired Composer runs

Type · Feature and validation

Status · Implemented and measured with the preview SDK. The release dependency remains unchanged.

## Goal

Follow up on the [original integration and experiments](2026-12-26-feature-harness-rsi-evidence.md). Keep each evaluated source attached to its own observations, avoid queries that cannot inform a merge, and measure the effect with the same three recorded inputs.

## Plan and acceptance

| Priority | Work | Acceptance |
| --- | --- | --- |
| P0.1 | Bind the parent and source files to their measurement references. | Evidence and editing use one mapping even when measurements arrive out of order. |
| P0.2 | Build a Composer summary that includes execution behavior and visible delivery counts. | Distinguish missing data from observed zero. Do not expose grades. |
| P0.3 | Share identical public instructions and keep key text at both ends of long prompts. | Different tasks with the same prefix stay distinct. Respect byte limits. |
| P0.4 | Report remaining reads, stop at exhaustion and preserve recovery. | No new evidence work after the limit. Restored and uninterrupted runs enforce the same limits. |
| P0.5 | Separate initial queries and continuations. | A malformed continuation is actionable without exposing protected identifiers. |
| P1.1 | Batch comparable reads across sources. | Scope checks and charging still apply per item. |
| P1.2 | Show execution differences relative to the correct parent. | Match the task before comparing. Exclude unknown differences. |
| P1.3 | Prioritize useful steps. | The optimizer can request focused windows without traversing setup messages. |
| P1.4 | Expose bounded execution facts from authorized data. | No command bodies, reasoning, grading information or private paths. |
| P1.5 | Bound query turns separately from reads. | Several reads in one model response count as one turn. |
| P1.6 | Update composition instructions. | Read for a specific decision, cite the correct source and stop on missing evidence. |
| Validation | Run fixed-input Composer trials and independently evaluate outputs. | Compare usage, ineffective queries, attribution, candidate quality and limitations. |

## Implementation

- P0.1–P0.3. The Manager checks the owner of each measurement and resolves the role from the recorded evaluation call. The file editor's source index determines the relative directory. The summary reserves space for role coverage, preserves prompt endings and shares complete matching public instructions. Truncated, redacted and multi-input samples stay separate. The execution view omits verification and grades.
- P0.4–P0.5 and P1.1, P1.5. The reader validates aliases before opening a batch, limits all members to one response budget, deduplicates individual pages and records admitted reads, turns and byte usage. Pagination accepts a standalone cursor. Restored readers keep previous charges. Closed readers disappear from subsequent Pi requests, fresh app-server threads and fresh MCP tool lists. The host still checks calls from cached clients. The turn count depends on observed main assistant completions or session usage events. The read and byte ceilings apply even without those events.
- P1.2–P1.4 and P1.6. Composer gets comparable complete deltas for the same task, observed behavior and counts of visible solve files. It can inspect tool steps, failures or the final window. A shell hint identifies only a step. The prompt asks for facts that could change the merge, leaves ambiguous roles unknown and distinguishes tool counts from proof of verification. See the [configuration guide](../../users/guides/configuration.md).

## Paired real-model experiment

The control was the query-enabled C implementation at `2554216b`. The treatment used the changes above with the same mode. Both used the [Evaluator preview](https://github.com/qjys/ember-evaluator/commit/4b5feb02da9bb087feb30092d3bce6ae7768ea46). The pinned release `0.0.9` lacks the optional evidence API. A frozen release install uses the existing fallback. No dependency or lockfile changed.

Each arm started six independent Composer sessions in alternating order within pairs (old first on odd pairs). Each session used a fresh copy of the archived C project, a replay of its authorized call history and the original measurements and SDK data. Only Composer ran. No new Base, INV, DOM, selector or evolving parent entered this comparison. All twelve runs had the same hashes for the three files, measurements, snapshots and SDK trees (combined SHA-256 prefix `e53236bf76b5c637`). The control summary matched the archived summary byte for byte.

Both arms used the same audit instruction asking for sample ID, role, folder and observed solver Tokens in the reply only. This makes the attribution metric observable and differs from the earlier unprompted online experiment. A fresh managed Pi worker used `deepseek-v4.1-flash`, thinking off, a 4,096 output limit, 150-second request timeout and 300-second execution timeout. All 89 optimizer responses had matching input, output and total usage in the Agent events and separate provider response observations. Cache reads are already included in input.

| Trial pair | Composer Tokens old → new | Evidence calls old → new | Refused old → new | Repeats old → new | Correct sources old → new | Solver Tokens old → new |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 71,987 → 50,749 | 17 → 2 | 5 → 0 | 0 → 0 | 0 → 3 | 21,009 → 24,870 |
| 2 | 62,864 → 51,006 | 18 → 5 | 6 → 0 | 0 → 3 | 3 → 3 | 32,307 → 24,049 |
| 3 | 69,838 → 34,140 | 25 → 1 | 13 → 0 | 0 → 0 | 0 → 3 | 25,544 → 21,483 |
| 4 | 65,903 → 30,670 | 20 → 0 | 8 → 0 | 0 → 0 | 3 → 3 | 23,223 → 24,474 |
| 5 | 57,603 → 28,793 | 16 → 0 | 4 → 0 | 0 → 0 | 0 → 3 | 22,557 → 19,680 |
| 6 | 58,107 → 45,090 | 11 → 2 | 0 → 0 | 0 → 0 | 3 → 3 | 22,894 → 34,691 |
| **Total** | **386,302 → 240,448** | **107 → 10** | **36 → 0** | **0 → 3** | **9 → 18** | **147,534 → 149,247** |

### What changed

- Total Composer usage fell 37.76% across these pairs. Input fell from 361,983 to 227,315 including cached reads of 314,240 and 188,288 respectively. Uncached input fell from 47,743 to 39,027. Output fell from 24,319 to 13,133. The median per trial fell from 64,383.5 to 39,615. Monetary cost depends on cache pricing and output rates.
- The richer summary grew from 1,660 to 2,022 bytes and the declaration from 859 to 1,131 bytes. First-request input grew from 3,037 to 3,160 Tokens. Model responses fell from 51 to 38 and turns issuing evidence calls from 23 to 7. The model requests immediately following those turns used 185,076 and 54,062 total Tokens. Some turns mixed evidence with other tools, so this grouping is descriptive. The trial changes the prompt, summary and reader together.
- The control issued 107 single calls, of which 71 were admitted. All 36 rejections were over budget. Thirteen valid empty file lists are counted separately. Treatment issued seven three-member batches and three single requests, with 24 member reads charged. The three single requests repeated behavior already read in pair 2. Counting rejected and repeated calls as ineffective gives 36 versus 3. Two new sessions needed no query. No treatment session reached the three-turn limit.
- The expected tuples were `c1, Base, candidate/, 4324`, `c2, INV, sources/0/, 4547` and `c3, DOM, sources/1/, 6973`. A positional source label counts when its mapping is unambiguous. One old reply called the parent folder “parent snapshot”. Counting this as the parent gives 9/18 versus 18/18 correct, or 3/6 versus 6/6 fully correct sessions. Requiring the literal folder gives 8/18 versus 18/18. In old pairs 1, 3 and 5 the model mapped the parent to the first source, the first source to the second and the second to the parent. Pair 5 also mistook the reader's budget status for a solver outcome. This metric evaluates only the cited source. New pair 3 still inferred independent checking from two successful tool calls.

### Independent candidate evaluation

Each run produced a changed, nonempty `AGENTS.md` within 2,048 bytes. The exact outputs went into separate SimpleAgent 1.1.0 runs using the same model, local execution, concurrency two and the same four custom GSM8K-format tasks. The Evaluator checked the final numerical answer. Per-run solver totals agreed with all 122 provider observations. All 48 attempts had complete usage and valid scores.

| Task set | Old correct | New correct | Old solver Tokens | New solver Tokens |
| --- | ---: | ---: | ---: | ---: |
| Original blocked lattice | 6/6 | 6/6 | 32,465 | 32,081 |
| Unseen lattice variant | 6/6 | 6/6 | 41,939 | 37,369 |
| Unseen savings problem | 6/6 | 6/6 | 38,204 | 41,506 |
| Unseen combinations problem | 6/6 | 6/6 | 34,926 | 38,291 |
| **All** | **24/24** | **24/24** | **147,534** | **149,247** |

The three additional tasks were hidden from Composer. Repeated evaluations of four questions cannot establish a general quality improvement. Solver usage rose 1.16%. On the combinations task new pair 6 made five shell calls including a failed calculation, then recovered and passed (16,936 Tokens). Old pair 2 also recovered from a shell error (12,624 Tokens). All twelve original-task trajectories contained distinct calculations with matching numerical tool results. Eleven performed them within a single tool call. Inferring independent checks from call count alone would misclassify these cases.

## Validation

- The real-model trials used the preview SDK. While runs were underway, the reader's minimum page allowance and recovery checks were tightened. Follow-up checks closed an oversized request permanently, filtered a new Codex thread after session loss and moved long-prompt matching ahead of clipping. Replaying all six treatment sessions offline against the final build reproduced the summary, Composer prompt, tool schema, all ten response bodies and the receipts apart from elapsed times. The replay did not generate new model answers.
- With the pinned dependency, the final eight focused test files passed on Windows (103/103) and in WSL (101 passed, two Windows-only cases skipped). Windows initially selected the WSL Bash launcher, which did not receive the sibling file variable for the direct Bash fixture. Placing Git Bash first on the test process's PATH resolved this. The Codex lost-session test uses a simulated app-server. The real-model runs exercised Pi only.
- The final pinned checkout passed documentation, architecture, TypeScript, affected formatting and lint checks, targeted tests and a full build. The preview and pinned source directories matched. The real panel did not exhaust the new reader. Exhaustion, filtering, pagination, cancellation and recovery are covered by controlled tests.
- The WSL `pnpm check` run passed (1,929 passed, 10 Windows or macOS tests skipped, no failures). This run began before the oversized-input, new-thread and long-prompt refinements. The focused checks above cover those final changes. The first disposable test directory lacked a Git HEAD for the documentation checker. Restoring the actual baseline revision fixed that setup issue.
- Final `pnpm check:package` passed the isolated consumer install, CLI, adapter, evidence, cleanup, resume and operator checks. pnpm warned that the nested YAML executable could not be linked. The checked consumer flows completed despite this warning. No macOS or real Codex execution was performed.
