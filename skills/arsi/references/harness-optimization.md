# Harness optimization

Use this guide for changes to Agent behavior. Follow the [shared research and budget rules](policy-design.md). For a fixed Agent driving a serving benchmark with changes only to the engine, use [Infra](infra-optimization.md).

## Select the editable behavior

Start from a concrete failure and check the installed solver's supported resources, delivery method and Target permissions. If scope is undecided, ask a concrete question such as “The agent often skips the final file check. I recommend allowing prompts and reusable skills so we can test a verification procedure. Should we limit edits to prompts, include skills, or also allow supported tools and workflow changes?”

Keep the authorized scope separate from the smallest change needed to test one hypothesis. Before launch, compare the Target's editable paths and operations with the agreed scope. Flag any gaps, especially when a starter permits only one prompt file. Explain which alternatives later rounds can actually try.

| Observed problem                                       | Candidate to investigate                           | Evidence of effect                                                                    |
| ------------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Missed constraints or ambiguous priorities             | Instructions or native settings                    | The affected decision changes without regressions on simple tasks.                    |
| Repeated multi-step procedure                          | A reusable skill with a clear trigger              | A later run discovers and invokes it on relevant tasks and skips unrelated tasks.     |
| Missing operation or unreliable validation             | An authorized tool or plugin                       | A call uses the new capability and a readback confirms the intended result.           |
| Wrong order, excessive retries or premature completion | Workflow or orchestration supported by the harness | The trace shows the intended branch and fewer repeated failures under matched limits. |

Align the Target, baseline resources, permitted operations and proposer instructions. Verify installation, loading and actual use separately. If an edit needs a new permission or an unsupported capability, explain the gap. Keep the evaluator, scoring rules, task inputs and held-out materials outside the editable tree.

## Diagnose and compare

Use the [proposal evidence guide](policy-design.md#choose-proposal-evidence). For a score-driven task, prioritize repeated losses and regressions by their contribution to the objective. Compare matched task IDs for the parent and a relevant control. Separate recovered tool errors from failures affecting delivery. A costly retry on a full-score task matters when it threatens a time or cost constraint. With execution-only access, label suspected scoring effects as unverified.

Keep model route, allowed capabilities outside the edit, task weights and limits comparable. Check whether one task dominates the result. When gains stall, revisit the evidence and editable resources before adding more instructions. For stable gains, use [fresh paired comparisons](#noisy-evaluations). For a latency objective, verify the evaluator reports the requested percentile and units, minimize latency and guard task quality. The positive-score example below would rank latency in the wrong direction.

For example, if early screening discards candidates that excel on rare task types, investigate diversity-preserving selection. Combine the per-task champions in the GEPA-inspired example with successive halving by reserving one existing promotion slot for a specialist. Compare with ordinary halving on the same development splits and budget. Drop the reservation if it hurts aggregate performance without improving the target subgroup.

## Harness research keywords

Start [improvement research](policy-design.md#research-strategies) with relevant rows below. Add the benchmark, metric, failure mode and budget constraint. Check current papers, ablations and repositories before choosing a mechanism. The local examples illustrate parts of a strategy and do not reproduce the cited systems.

| Search terms and primary source                                                                                                                | When to investigate                                                                                                                       | Local starting point                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| [WikiSkill](https://arxiv.org/abs/2608.27454) · `persistent knowledge skill evolution execution experience`                                    | Lessons disappear between edits. Separate trajectories, reusable knowledge and executable skills. Check whether later edits use a lesson. | [Adaptive search](../assets/policies/harness/adaptive-search/policy.ts) for feedback across rounds. A persistent wiki requires separate support. |
| [Harness² / Harness2](https://github.com/google-research/harness2) · `recursive agent harnessing propose probe compose`                        | Planning, tools and verification interact. Probe changes independently and retest a composed candidate.                                   | [Harness composition](../assets/policies/harness/harness-composition/policy.ts)                                                                  |
| [Darwin Gödel Machine / DGM](https://arxiv.org/abs/2505.22954) · `Darwin Godel Machine open-ended evolution archive parent selection`          | Greedy search loses promising branches. Sample diverse parents from an archive and evaluate descendants within the authorized Target.     | [Evolutionary](../assets/policies/harness/evolutionary/policy.ts) or [beam search](../assets/policies/harness/beam-search/policy.ts)             |
| [GEPA](https://arxiv.org/abs/2507.19457) · `Genetic Pareto reflective prompt evolution trace feedback`                                         | Different task families favor different prompts. Diagnose failures from traces and retain specialists.                                    | [GEPA-inspired](../assets/policies/harness/gepa/policy.ts)                                                                                       |
| [AFlow](https://arxiv.org/abs/2410.10762) · `agentic workflow generation Monte Carlo tree search`                                              | Tool order or branching appears limiting. Search workflow structure only when the Target allows it.                                       | [Beam search](../assets/policies/harness/beam-search/policy.ts) for bounded branching. It does not implement MCTS.                               |
| [Agent evaluation variability](https://arxiv.org/abs/2610.01618) · `agent benchmark run-to-run variance paired repeated trials selection bias` | Repeating the same setup changes rankings. Separate inference variation from variation across tasks.                                      | [Paired repeats](../assets/policies/harness/paired-repeats/policy.ts)                                                                            |

## Noisy evaluations

Use [paired repeats](../assets/policies/harness/paired-repeats/policy.ts) when a lucky run could change the winner. It illustrates a conservative decision rule for a nonnegative maximized metric with a positive baseline. Set `tasks` to comma-separated development IDs, leave `heldOut` empty for development only or supply disjoint IDs for isolated confirmation, `goal` to the improvement objective and `minLift` to a positive fraction (0.10 means 10% relative). Choose an absolute margin instead when the baseline can be zero or close to zero.

1. Measure the unchanged baseline three times on development tasks. Report its range and inspect per-task variation. Screen up to four independent edits once each against the baseline mean. When the top two scores differ by at most the pilot range and the leader beats the baseline mean, rerun each once and rank their two-screen means. Screens only nominate a finalist.
2. Freeze the leader. Run two fresh development pairs, baseline first in one and finalist first in the other. Require both differences to be positive. Reusing the winning screen would bias the comparison.
3. Run four fresh pairs on untouched tasks, alternating order. Require every pair to reach the target. Keep the original on a miss. Never tune on confirmation data or retry until a favorable result appears. Isolate held-out evidence from later search and shared experience.
4. Report all pair scores and lifts. The returned measurement identifies one run, not an aggregate. Inspect item coverage, missing results and sensitivity to the largest task changes. Repeating a fixed set measures repeatability on those tasks. For uncertainty across tasks, resample matched task IDs together with their repeats. Four wins do not establish a confidence level.

Before launch, verify that the evaluator actually reruns tasks without cached answers and that both sides use equivalent model routes, tools, limits, task weights and scoring. The template uses the metric selector to check comparability within each split. Only the first measurement of each split is compared with itself. Check coverage, comparison keys and per-task scores with `arsi measurements` before accepting the result. Treat incomplete or interrupted confirmation as inconclusive. Keep single-run lessons tentative when using Memory or Reflection.

For each task, average its paired differences across repeats. Recompute the overall lift after leaving out each task in turn, removing all its repeats from both sides. If the sign changes, report which task dominates and inspect its baseline variation. Keep the original full-set decision rule. Never drop tasks to improve a score. For example, two positive aggregate pairs can both depend on the same unusually low control score on one task.

Separate confirmation from optimization when Memory or Reflection can consume evaluator calls. Use a fresh evaluation-only experiment with both modules disabled and the frozen resources. Disjoint IDs alone do not prevent automatic consolidation at checkpoints. Count consolidation, diagnosis and recommendation time when reserving the remaining budget.

The maximum is 13 development batches plus 8 optional held-out batches. Multiply each by its split size. Allow for 4 proposals, per-run and repeated selection, checkpoint overhead and any enabled evolution. Adapt repeat counts and acceptance criteria before observing the results. If the budget is tight, reduce the number of proposals first.

For example, a 12-hour Harness run with 3 hours reserved for baseline, confirmation and overhead and a 30-minute serial trial can afford at most 18 search trials. One possible allocation is six independent ideas, eight refinements across promising branches and four attempts to combine or challenge them. If rankings fluctuate, spend some of those trials repeating paired comparisons. Replace these numbers with measured costs.

## Harness examples

Each link opens a standalone TypeScript file under `assets/policies/harness/<strategy>/policy.ts`. The examples isolate search mechanisms. Paths are local Skill assets, independent of CLI registry IDs.

| Example                                                                         | Mechanism worth borrowing                                                                                                                                 | Maximum evaluator calls including baseline |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| [Greedy](../assets/policies/harness/greedy/policy.ts)                           | Keep strict gains and stop on no change. Useful for a smoke test.                                                                                         | 1 + R                                      |
| [Beam search](../assets/policies/harness/beam-search/policy.ts)                 | Expand two directions per parent, retain two descendants and preserve the best ever separately.                                                           | 1 + 2 + 4(R − 1)                           |
| [Evolutionary](../assets/policies/harness/evolutionary/policy.ts)               | Retain three elites, transfer behavior from a donor trace and inject a new baseline branch.                                                               | 1 + 2 + 4(R − 1)                           |
| [GEPA-inspired](../assets/policies/harness/gepa/policy.ts)                      | Rotate among per-task champions and reflect on traces. This simplified variant omits full Pareto selection.                                               | (1 + T)(1 + R)                             |
| [Successive halving](../assets/policies/harness/successive-halving/policy.ts)   | Screen four edits on a quarter of tasks, two on half, then compare the finalist on all tasks. Order tasks so prefixes are representative. Requires T ≥ 4. | 8                                          |
| [Harness composition](../assets/policies/harness/harness-composition/policy.ts) | Isolate planning, tool use and verification edits, then retest a synthesis of useful changes.                                                             | 5                                          |
| [Adaptive search](../assets/policies/harness/adaptive-search/policy.ts)         | Use recent losses and restart from the original after two stalls.                                                                                         | 1 + R                                      |
| [Paired repeats](../assets/policies/harness/paired-repeats/policy.ts)           | Estimate baseline variability, screen four edits and require repeated gains on fresh development and held-out pairs.                                      | 21                                         |
| [Adaptive repeats](../assets/policies/harness/adaptive-repeats/policy.ts) | Screen R edits and spend at most P fresh pairs on each of up to two contenders. | 2 + R + 4P |
| [Reliability-guided search](../assets/policies/harness/reliability-guided-search/policy.ts) | Compare divergent runs of one candidate with the verifier only when a training item crosses the configured range. | 7 |

See [evaluation stability](evaluation-stability.md) for applicability, configuration and cost. P is `maxPairs`. Here R is the configured number of rounds and T is the number of development tasks. One evaluator call may run many tasks. Count those separately, plus proposer and selector calls. Only paired repeats includes held-out confirmation. For other examples add confirmation to the design or schedule it separately within the same budget.

## Adapt a file

Copy the relevant file into the experiment workspace or write a fresh one. Set `policy.file` and supply `policy.config.goal` and `policy.config.tasks` (comma-separated unique development task IDs). Set a positive integer `rounds` for the five iterative examples. Fixed-stage examples omit it. For paired repeats check `policy.config.minLift`. Leave `policy.config.heldOut` empty if Memory or Reflection can receive measurements.

Bind a single-edit proposer, an AgentBench evaluator and a metric selector under the names in `require`. Supply the Agent and resources required by the chosen plugins. Verify that the proposer can use the referenced evidence. Some single-run examples read a numeric score by comparing a measurement with itself. For grouped statistics use `incumbentMeasurementRefs` instead. They assume a single maximized metric, stop on infeasible or missing scores, and rank scores directly. Replace that logic for minimization, selector thresholds, feasibility recovery or multiple objectives. Adapt proposal handling before using batch mode.

Follow the [TypeScript guide](typescript-policy.md) to check the edited Policy and its actual Recipe together. Keep the editable target separate from evaluation and confirmation data.
