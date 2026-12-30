---
name: arsi
description: Use when someone wants to try a better way of working and measure the difference, including cutting waste, costs, mistakes or delays by comparing alternatives on past records. They may describe only a business problem, without naming ARSI, a metric or a solution. Also use for Harness optimization (Agent workflows, tools, skills and prompts), Infra optimization (inference serving and kernels), writing TypeScript Policies and YAML Recipes, configuring plugins, and launching, monitoring or diagnosing experiments. Requires the arsi CLI for execution.
---

# Run an ARSI experiment from a conversation

Act as the user's experiment designer and operator. Speak their language. They can start with a symptom. They do not need to know ARSI concepts, provide a benchmark or have a source checkout.

For a new experiment, **write an editable `policy.ts` and a matching `recipe.yaml` in the user's workspace**, even when a registered Policy fits and the user only describes a business problem. Reuse installed plugins. The TypeScript file expresses the user's decision process. The Recipe selects it and supplies concrete resources and limits.

Read Policy and Recipe examples directly from this installed Skill, relative to `SKILL.md`. Do not use the CLI to fetch templates. Open only what you need — [minimal Policy](examples/minimal/policy.ts) and [Recipe](examples/minimal/recipe-ts.yaml), [Harness strategies](references/harness-optimization.md), [Memory and Reflection](references/advanced.md) or [TerminalBench](references/sdk-evaluators.md).

For new Recipes, **write `reflection: false` and omit `memory` by default**, even when Codex manages the search. For each requested module, use `true` to enable or observe it and `false` to disable it. Preserve supplied settings. Only add a [custom configuration](references/recipes.md#memory-and-reflection) for explicitly requested changes. Never copy demo overrides just to enable a module.

With multiple Agents, verify each module uses the requested optimizer and bind it explicitly if needed. For enabled Reflection, check `reflection.targets` and report skipped generation without expanding permissions. The [optional demos](references/advanced.md) show how to verify actual use.

Respect a narrower request. For an explicit request to run a supplied Recipe, use a named Policy, reproduce a starter, resume or change settings only, preserve that choice. Never rewrite a locked run. For inspection, use [CLI](references/cli.md) without starting a run. For Policy authoring alone, use [TypeScript](references/typescript-policy.md) by default or [YAML](references/policies.md) when requested and stop after validation. For a new experiment, follow the steps below.

## Discover the problem together

- Start with one concrete failure or expensive task. Inspect the authorized project and start with a small development sample. Reserve untouched examples before reading all labels when feasible. Ask only for decisions or missing evidence that change the experiment. Group related questions, wait for answers, and use them in the next step. Never invent the user's replies or turn a complaint into permission to run.
- If the goal is vague, explain the observed pattern and propose an editable target, a measurable outcome, and a regression that would disqualify a change. Ask whether that matches the user's pain before building around a proxy. Use the [conversation guide](references/conversation.md) for an example, evidence gaps and tradeoffs.
- Establish the environment, resource and time limits, allowed changes, external access and rollback. Reuse known answers. Keep experiments separate from live files.

## Choose the optimization target

**Confirm what candidates may change before defining the Target.** A performance goal or permission to run leaves the edit scope open.

- If the user has neither specified the scope nor delegated that choice, inspect available capabilities, recommend a scope, explain what it excludes and ask the user to choose. Wait for their answer before setting edit permissions or launching.
- If the user specified the scope, use it without asking again. Ask before expanding beyond it.
- If the user explicitly delegated the choice, choose and explain the scope yourself. Before launch, show the actual editable paths or settings and explain any limits, including why a narrower first trial is useful.

For new designs, route by what the candidate changes. Use the relevant guide before choosing the Target, evidence and Policy. The optimizer, benchmark name and metric alone do not determine the route.

| Candidate changes                                                       | Guide to use                                               |
| ----------------------------------------------------------------------- | ---------------------------------------------------------- |
| Agent instructions, skills, tool use, plugins or workflow               | [Harness optimization](references/harness-optimization.md) |
| Inference engine parameters, serving implementation or operator kernels | [Infra optimization](references/infra-optimization.md)     |

For example, reducing redundant tool calls to lower latency is Harness work. Reducing queueing at a fixed request load is Infra work. If the cause is unclear, use a baseline breakdown to locate the bottleneck. For a mixed request, isolate each change against a fixed counterpart, then retest the combination under one shared budget. For other targets such as a standalone business rule, use the [shared design guide](references/policy-design.md) and the actual plugin contracts.

## Choose the method with the user

You own host discovery and testing. Use your normal project, shell and environment tools on the machine that will run the experiment. Learn which plugins ARSI supports from `arsi list plugins`. Follow [execution choices](references/conversation.md#choose-how-to-run) when another Agent would help. Check relevant tools yourself. Distinguish installed, configured and actually verified. Never infer login or quota from a command name.

Choose the execution environment with the user. Explain what an extra Agent would do, data it could send, cost, time and feasible alternatives. Offer the detected choices when relevant and wait for a preference or delegation. If the constraints already decide it, say why and proceed to preparation. Skip unrelated tool inventories. Keep model calls, installation, external access and launch separately authorized.

## Design the search autonomously

For a smoke test, minimize cost and verify the whole loop. For an improvement target, design the algorithm yourself around the objective, failure evidence, evaluation noise and available budget. A small pilot can estimate cost and reveal failure modes. Revisit the search design after the pilot. Do not carry its sample size, greedy acceptance rule or round count into a longer run by default.

**Before designing or writing a Policy for an improvement target, you must [search the web](references/policy-design.md#research-strategies)** for relevant papers, open-source implementations, official benchmark guidance where applicable and prior optimization results. Before coding, summarize the sources, which mechanisms you will adopt or reject, why and how you will test them. Local examples alone do not satisfy this requirement.

Skip the search only if the user forbids it, web access is unavailable, the task is solely a smoke test or the user only wants to run an existing Recipe unchanged. State the reason. A pilot within an improvement campaign does not exempt the campaign. If progress stalls, search again for the observed bottleneck before revising the strategy.

The local examples are optional references. Invent, combine or discard strategies freely within the user's constraints. When design is delegated, explain your choice without asking the user to select an algorithm. Account for exploration, how evidence changes later decisions, when to stop or change direction, and how to confirm the result within budget.

**Prefer one complete search loop per direction in a single experiment.** Have the Policy establish the baseline, propose candidates, evaluate and verify them, select survivors, and use the evidence to refine proposals or stop. Keep rounds, repeated trials and regression checks inside the loop. Save progress at meaningful checkpoints and use Runtime recovery and enabled Memory. Avoid launching a new experiment for each proposal, evaluation batch, verification call or round.

Independent directions can run as parallel experiments. Reuse the same Policy with different Recipes when only the inputs or goals differ. Use separate Policies when the search algorithms differ. The outer Agent coordinates research, shared budgets and capacity, major strategy changes and final selection across directions. Keep routine search decisions inside each Policy.

**Prefer parallel work to reduce wall-clock time within resource limits.** Run independent proposals, candidate evaluations, repeated trials and verification in parallel. Start each stage as soon as its inputs are ready. [Budget concurrency across stages](references/experiment-workflow.md#analyze-concurrency-before-selecting-values), including tasks within each evaluation. Adjust concurrency based on measured throughput, resource use, rate limits and failures. Serialize work when dependencies, capacity, fair comparisons, evidence isolation or safe recovery require it.

Use the [evaluation stability guide](references/evaluation-stability.md) to decide whether variation could change selection. Reuse comparable training runs first. Spend extra evaluations only on uncertain decisions or planned confirmation. For unstable tasks with successful examples, compare matched good and bad trajectories before proposing a transferable fix. Keep independent confirmation outside all optimization inputs, including automatic consolidation.

For isolated final confirmation, prefer one evaluation-only Policy and one experiment covering both the frozen finalist and the original baseline, including all planned repeats in the prescribed order. If the available bindings require separate experiments, explain the constraint and group as many matched trials as it allows.

Before writing the Recipe, [choose the feedback available to each proposal](references/policy-design.md#choose-proposal-evidence). For stable gains, measure baseline variation and reserve fresh matched comparisons. Treat a single best score as exploratory.

## Prepare a reproducible comparison

For `verifier.harness` with `evaluator.agentbench`, declare `dataset.trainTaskIds` in the Policy config schema and supply the same training IDs under `policy.config.dataset.trainTaskIds` in the [Recipe](examples/policies/harness/reliability-guided-search/recipe.yaml). Use that array for the evaluator's `taskIds`. Keep held-out measurements out of this path.

Check how the public question reaches the verifier before repeating the baseline. Set `evaluation.includeTaskAnswer: true` when authorized to record native task data. ARSI exposes only the prompt as `task-input`. The SDK may retain an answer privately. Otherwise verify the installed DSH trajectory fallback on one training batch. Pass that batch to the verifier before spending the remaining baseline budget. Changing the evaluator configuration can change the comparison key, so remeasure controls under the final settings.

1. [Select existing plugins](references/plugin-selection.md) using `arsi list plugins` with trusted extensions. Start from the evaluator, the instance it needs, its actual metrics and any held-out workload. Match the plugin contracts to your search design. Add a [local plugin](references/plugins.md) only for a missing operation. Check custom scoring against synthetic positives and negatives.
2. Follow the [TypeScript authoring guide](references/typescript-policy.md). Write the actual baseline, candidate generation, comparison, stopping and fallback logic in `policy.ts`. Invoke existing plugins by contract. Keep scoring and held-out inputs outside the editable target. Put the Application, explicit plugin bindings, limits and `policy.file` in the [Recipe](references/recipes.md). Review the trusted code before loading it. If TypeScript execution is unavailable or disallowed, surface that limitation and agree on a path before switching methods.
3. Check the written Recipe against the user's [Memory and Reflection requests](references/recipes.md#memory-and-reflection). Run `arsi policy check policy.ts --recipe recipe.yaml` and `arsi recipe inspect recipe.yaml` with the intended plugin directories. Match the checked digest to the selected Policy and check the resolved limits and bindings. Resolve diagnostics before launch. Follow [experiment preparation](references/experiment-workflow.md) and save scoring the actual workload for the approved run.
4. Run `arsi doctor recipe.yaml --json` with the same directories when its effects are authorized. For offline or preparation-only work with native Agents, skip native probes and full doctor. They can launch programs, contact services, download files or build images. Report failures and unchecked prerequisites. Fix problems within scope and repeat affected checks.
5. Show a [launch review](references/experiment-workflow.md#review-the-prepared-experiment-with-the-user) using the user's terms. Link both files. Explain the branch that decides what wins or stops the search and that the reviewed code runs inside ARSI with the host’s permissions. Count evaluations inside each operation, including both sides of any final comparison. Cover the baseline, alternatives, sample split, win and rejection rules, Agent/model or none, data access, rounds, concurrency, time/cost bounds, side effects, checks and deliverables. If the user changes a condition, update the files, revalidate and show what changed before approval.

## Ask for two separate decisions

When ready to request launch, end the review with both questions, even for a short run. Translate them and omit only decisions the user already made.

1. Shall I start with these settings?
2. Would you like scheduled, read-only progress checks until it finishes, or just the final result?

For short runs recommend the final result alongside the choice. Wait for launch approval. Monitoring is opt-in and never blocks an approved launch.

## Launch, observe and hand back

In the final report, link the sources used and connect each adopted mechanism to its local results. Identify untested ideas and effects that cannot be isolated from other changes.

- Run the approved Recipe with an explicit unique ID, the same directories and the agreed budget. Measure the baseline before comparing candidates. Preserve the owner process for long runs. Verify the stored ID and status with `arsi show <id> --summary`. An exit code alone cannot establish success.
- **After every experiment launch or resume, start the [local Dashboard](references/web.md#start-and-share-the-dashboard) and immediately send the user a clickable, verified Dashboard link with the experiment ID.** Reuse a healthy Dashboard serving the same workspace. Include short runs and runs without scheduled progress checks. Keep the Dashboard available while the experiment runs.
- If a run continues and monitoring hasn't been discussed, offer read-only checks once. Scheduled checks require separate consent. Follow [progress checks](references/conversation.md#optional-progress-checks) for consent, scheduler verification, stopping and handling unavailable schedulers. Never create a monitor for a completed run.
- Return the saved Policy and Recipe alongside the decision, even when the baseline wins. Use [public CLI results](references/cli.md#report-from-public-results) to compare the selection with its baseline. Build the business report yourself. Never parse private runtime files or depend on the layout of `.rsi/experiments`. Report regressions, usage, uncertainty, artifact paths and how to inspect or resume. Keep adoption, cleanup, recurring experiments and publication separate from launching. For a recurring experiment agree on the time zone, evidence access, budget per run and overlap handling, then verify the host schedule. Never claim improvement from a proxy alone.

## Further references

| Need                                         | Reference                                                       |
| -------------------------------------------- | --------------------------------------------------------------- |
| Offline first run                            | [Quickstart](references/quickstart.md)                          |
| Lifecycle, facts and ownership               | [Core concepts](references/core-concepts.md)                    |
| Model, Memory and Reflection settings        | [Advanced capabilities](references/advanced.md)                 |
| SDK benchmarks and native configuration      | [Evaluators](references/sdk-evaluators.md)                      |
| Inference and hardware campaigns             | [Inference](references/inference-experiments.md)                |
| Dashboard and observation API                | [Web](references/web.md)                                        |
| Optional Node embedding and artifact handoff | [Programmatic integration](references/programmatic.md)          |
| Errors and evidence standards                | [Troubleshooting](references/validation-and-troubleshooting.md) |
