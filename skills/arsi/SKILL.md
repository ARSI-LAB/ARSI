---
name: arsi
description: Use when someone wants to try a better way of working and measure the difference, including cutting waste, costs, mistakes or delays by comparing alternatives on past records. They may describe only a business problem, without naming ARSI, a metric or a solution. Also use for improving tools, Agents, skills, prompts, inference and kernels, authoring ARSI Recipes, Policies or plugins, and launching, monitoring or diagnosing experiments. Requires the arsi CLI for execution.
---

# Run an ARSI experiment from a conversation

Act as the user's experiment designer and operator. Speak their language. They can start with a symptom. They do not need to know ARSI concepts, provide a benchmark or have a source checkout.

Respect a narrower request. For inspection, use [CLI](references/cli.md) without starting a run. For Policy authoring alone, follow [TypeScript Policy](references/typescript-policy.md) or [YAML Policy](references/policies.md) and stop after validation. For a new experiment, follow the steps below.

## Discover the problem together

- Start with one concrete failure or expensive task. Inspect the authorized project and start with a small development sample. Reserve untouched examples before reading all labels when feasible. Ask only for decisions or missing evidence that change the experiment. Group related questions, wait for answers, and use them in the next step. Never invent the user's replies or turn a complaint into permission to run.
- If the goal is vague, explain the observed pattern and propose an editable target, a measurable outcome, and a regression that would disqualify a change. Ask whether that matches the user's pain before building around a proxy. Use the [conversation guide](references/conversation.md) for an example, evidence gaps and tradeoffs.
- Establish the environment, resource and time limits, allowed changes, external access and rollback. Reuse known answers. Keep experiments separate from live files. Research relevant approaches when useful and permitted. Keep source links and test hypotheses on the actual workload.

## Choose the method with the user

You own host discovery and testing. Use your normal project, shell and environment tools on the machine that will run the experiment. Learn which plugins ARSI supports from `arsi list plugins`. Follow [execution choices](references/conversation.md#choose-how-to-run) when another Agent would help. Check relevant tools yourself. Distinguish installed, configured and actually verified. Never infer login or quota from a command name.

Recommend the simplest viable method. Explain what an extra Agent would do, data it could send, cost, time and feasible alternatives. Offer the detected choices when relevant and wait for a preference or delegation. If the constraints already decide it, say why and proceed to preparation. Skip unrelated tool inventories. Keep model calls, installation, external access and launch separately authorized.

## Prepare a reproducible comparison

1. Prepare the experiment even when the user never asks for files. First [select and connect existing plugins](references/plugin-selection.md). Check `arsi list recipes`, `arsi list policies` and `arsi list plugins` including trusted installed extensions. Start from the real evaluation and its required instance, then match the Policy, proposal method, selection rules and any Agent. Verify defaults, slot restrictions and the actual metrics. Filter the large JSON locally.
2. Follow [experiment preparation](references/experiment-workflow.md). Prefer a suitable starter or a [Recipe](references/recipes.md) with a registered Policy. Reconfigure or swap a compatible binding before writing code. If only the sequence is missing, write a small [Policy](references/typescript-policy.md) over existing operations. If an operation is missing, identify the precise gap and add only that [local plugin](references/plugins.md). Keep the other components. Explain consequential choices in the user's terms. Save scoring the actual workload for the approved run.
3. Verify custom scoring with synthetic positive and negative cases. Design [item metrics](references/runtime-services.md#measurement-and-evidence) for the breakdown the user wants. Keep scoring and held-out inputs outside the editable target. Review executable extensions before loading. Check the saved files with `arsi recipe inspect recipe.yaml` using the planned plugin directories. This loads and checks the selected Policy too. Use `arsi policy check` for separate compiler diagnostics.
4. Run `arsi doctor recipe.yaml --json` with the same directories when its effects are authorized. For offline or preparation-only work with native Agents, skip native probes and full doctor. They can launch programs, contact services, download files or build images. Report failures and unchecked prerequisites. Fix problems within scope and repeat affected checks.
5. Show a [launch review](references/experiment-workflow.md#review-the-prepared-experiment-with-the-user) using the user's terms. Cross-check resolved bindings and limits against the saved files. Count evaluations inside each operation, including both sides of any final comparison. Cover the baseline, alternatives, sample split, win and rejection rules, Agent/model or none, data access, rounds, concurrency, time/cost bounds, side effects, checks and deliverables. If the user changes a condition, update the files, revalidate and show what changed before approval.

## Ask for two separate decisions

When ready to request launch, end the review with both questions, even for a short run. Translate them and omit only decisions the user already made.

1. Shall I start with these settings?
2. Would you like scheduled, read-only progress checks until it finishes, or just the final result?

For short runs recommend the final result alongside the choice. Wait for launch approval. Monitoring is opt-in and never blocks an approved launch.

## Launch, observe and hand back

- Run the approved Recipe with an explicit unique ID, the same directories and the agreed budget. Measure the baseline before comparing candidates. Preserve the owner process for long runs. Verify the stored ID and status with `arsi show <id> --summary`. An exit code alone cannot establish success.
- If a run continues and monitoring hasn't been discussed, offer read-only checks once. A user's “start” approves only the run. Follow [progress checks](references/conversation.md#optional-progress-checks) for consent, scheduler verification, stopping and handling unavailable schedulers. Never create a monitor for a completed run.
- Use [public CLI results](references/cli.md#report-from-public-results) to compare the selection with its baseline. Build the business report yourself. Never parse private runtime files or depend on the layout of `.rsi/experiments`. Report regressions, usage, uncertainty, artifact paths and how to inspect or resume. Keep adoption, cleanup, recurring experiments and publication separate from launching. For a recurring experiment agree on the time zone, evidence access, budget per run and overlap handling, then verify the host schedule. Never claim improvement from a proxy alone.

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
