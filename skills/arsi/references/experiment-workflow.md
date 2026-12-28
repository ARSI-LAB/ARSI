# From requirements to experiments

Use this workflow for new optimization campaigns and follow-up stages. Reviewing a skill does not authorize executing its example campaign.

Estimate the wall time of a complete decision from the pilot. Include evaluator work, proposals, verification, recommendation, consolidation, reflection and recovery. Count nested calls once and account for concurrency. Before each new batch reserve time for the final checkpoint, pending consolidation and frozen confirmation. If time runs short, reduce exploratory trials first and report missing pairs. See [evaluation stability](evaluation-stability.md).

## Translate the request

Extract the target, baseline, allowed edits, execution environment, correctness gate, final metrics, workload, resource limits and stopping conditions. Separate hard requirements from goals whose feasibility must be measured. Ask only for consequential missing information unavailable from authorized inspection.

For multi-stage campaigns track stage IDs, Recipe/resource locations, code/dependency revisions, baseline and parent candidate references, metric definitions, correctness criteria and budgets. Keep credentials out of shared files and logs.

## Discover before extending

Use the [plugin selection guide](plugin-selection.md) to match the workload to installed implementations. For a new experiment, [write a TypeScript Policy](typescript-policy.md) that orchestrates them and link it from the Recipe. Check any trusted project or host extensions too. For SDK-backed benchmarks, start with the [installed Evaluator configuration](sdk-evaluators.md#start-from-the-installed-evaluator-configuration). Record what can be reused and any missing capability. Keep framework accounting and lifecycle ownership when filling a gap.

## Validate the written configuration

Before sizing concurrency or launching preparation, check the written Recipe and its referenced resources:

- Compare effective Policy defaults and binding overrides with the requested objective, baseline, editable scope, metric direction, task IDs/splits, rounds and budgets. Name the field and consequence of any mismatch; maximizing raw latency, for example, rewards slower candidates.
- Use `arsi recipe inspect recipe.yaml` with trusted plugin directories to check either file or registered Policies and review actual bindings and limits. Inspect the referenced local inputs and algorithm separately. An embedded Node host can also use [`Recipe.load`](programmatic.md). Run component diagnostics during [execution-host preparation](#diagnose-and-prepare-on-the-execution-host).
- For SDK-backed evaluation, validate the equivalent native configuration with the installed SDK's public loader or documented validation command. Include the actual solver/application inputs, environment references and network settings. The RSI adapter's broad schema is not proof that nested SDK configuration is valid. Do not pass an RSI Recipe directly to the Evaluator CLI.

Fix configuration errors before proceeding. Record what was actually checked; static validation does not establish data authorization, usable model routes or Docker readiness.

## Analyze concurrency before selecting values

Read the chosen Policy's effective configuration and execution flow, and the installed SDK's scheduler/preparation limits. Determine execution and preparation concurrency separately:

| Limit                         | Evidence to inspect                                                                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tasks in one evaluation call  | Training minibatch, validation/test batch and per-call task selection. A scheduler limit above the batch size cannot add work.                                                                                                              |
| Simultaneous evaluation calls | Policy branches, exploration slots and nested calls. Account for their combined load rather than sizing each call against the entire host.                                                                                                  |
| Execution capacity            | SDK/solver caps, CPU, RAM, accelerator memory, container requirements, model-service rate limits and other active work on the execution host.                                                                                               |
| Preparation capacity          | Native preparation worker limit, image/build/download concurrency, cache sharing, disk capacity and temporary storage. Set this separately from solver concurrency, accounting for shared resources when preparation and execution overlap. |

For example, a four-task validation call with scheduler concurrency 16 still runs at most four tasks; two such calls can demand eight execution slots. Optimization rounds do not determine parallelism. Do not increase batches, rounds or budgets just to fill workers.

Report each applicable upper bound and its source, the proposed execution and preparation values, and aggregate peak demand. Distinguish a configured or theoretical maximum from a capacity demonstrated on the host. If a limiting resource is unknown, mark it unverified and propose a bounded capacity check instead of claiming a safe maximum. Honor the user's concurrency constraints within those limits. Revalidate any configuration changed after the initial checks.

## Diagnose and prepare on the execution host

Check the side effects of the selected bindings before running diagnostics. Native Agent checks can launch tools and contact a provider. For offline or preparation-only work with a native Agent, use `arsi recipe inspect recipe.yaml` with trusted plugins. Leave login, quota and network checks pending. A request to prepare a configuration does not authorize a connection.

Run `arsi doctor recipe.yaml` with the final settings on the intended host when the required effects are authorized. Use the same plugin directories, launching-process credentials, network settings, Docker context and cache as the planned run. SDK-backed evaluators delegate native diagnostics to the installed SDK. Avoid duplicating download or image preparation logic.

Report the command, host, configuration identity, exit code, passed/failed/unchecked counts and actionable findings. Exit code 0 can include unchecked results. If full doctor was not run, state why and which readiness questions remain unanswered. Configuration-only requests or unavailable execution hosts can still produce validated materials and a useful readiness report; do not invent a host prerequisite to replace a missing check.

When `sdk.network` is unchecked, inspect the individual probes in `sdk-doctor.details.network.probes`. Cached layers can leave `image-acquisition` and `docker-from` unverified even when `docker-run` passes. Report which task images remain untested. If several tasks fail at the same `FROM` step, group them by image digest and error, check the builder's registry and proxy access, and distinguish a host pull from a successful task build. Keep preparation failures out of quality comparisons. Recheck the original Recipe with `arsi doctor` and the same plugin directories. SDK commands referring to a temporary `evaluator.json` expire when doctor cleans up.

Address observed failures within scope, then rerun the affected checks. Full doctor may fetch probe assets and build temporary images; it does not establish a completed warmup or scored run. When native warmup is available and authorized, prepare the exact task selection through the SDK, preserve its ready/failed counts and exit status, and reuse matching valid caches. Run model-route inference probes within the authorized preparation scope and budget. Keep model requests, data access, image preparation and scored execution as separate evidence.

## Review the prepared experiment with the user

Complete authorized preparation before asking for a launch decision. Read back the saved files, effective defaults and validation results. Lead with a short editable summary in everyday language. Use actual numbers and units, and link detailed settings and diagnostics for inspection.

| Decision                       | What the user should be able to verify                                                                                                                                                                                                                                                                                |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What informed the Policy?      | Verify the [required research](policy-design.md#research-strategies) before launch. Show source links, mechanisms adopted or rejected, reasons and planned local tests. If nothing applicable was found, summarize the search. If skipped, state the [allowed exception](../SKILL.md#design-the-search-autonomously). |
| What will change?              | Current method, alternatives, permitted edits, isolated copies, what stays live and what they will receive.                                                                                                                                                                                                           |
| What guides the next proposal? | Identify the [target](../SKILL.md#choose-the-optimization-target), the [permitted feedback](policy-design.md#choose-proposal-evidence), the parent or control and how final acceptance data stays isolated. For fixed search, describe the selection rule.                                                            |
| What counts as better?         | Scope and counts, selection versus held-out data, metric direction, hard rejection rules and what happens if nothing wins.                                                                                                                                                                                            |
| Who does the work?             | Host, chosen Agent, role, model and destination or local calculation without extra model calls. State what is shared, quota and possible cost.                                                                                                                                                                        |
| How much work?                 | Variants or rounds, total evaluations including baseline and final comparison, parallelism, hard time and usage limits. Label estimates and uncapped costs.                                                                                                                                                           |
| What remains uncertain?        | Checks passed, failures, skipped checks, practical implications, execution lifetime and stop conditions.                                                                                                                                                                                                              |

Keep the following details available alongside that summary:

- The Policy file and digest, Recipe, resources and versions, reused Evaluator configuration and intentional overrides, baseline, task split, model request route, rounds and budgets.
- Execution and preparation concurrency, supported upper bounds, aggregate demand and any capacity not yet verified.
- Validation, doctor and warmup results or explicit reasons they were not run; unresolved failures, unchecked items and their impact on the next step.
- The proposed next command or action and its scope: additional preparation, a bounded diagnostic run, or baseline and optimization execution.

For a new or materially changed configuration, ask the user to confirm that configuration and next step before starting scored baseline/optimization work or dispatching it to an external executor. A request to prepare Recipes alone does not authorize launching them. If the user has already approved the same configuration and execution scope, cite that approval and continue without asking again; raise only consequential changes or missing decisions. Keep real blockers explicit rather than treating confirmation as evidence that a prerequisite passed.

If the user changes a setting, update the affected files, rerun relevant checks and show the revised terms. Do not treat a choice of method or an approval for the previous settings as consent to the revised run. When asking to start, also ask whether the user wants [optional scheduled checks](conversation.md#optional-progress-checks), unless already decided. A short run can default to a final report but the user still gets the choice.

The CLI `run` command remains independent of doctor. This review is the skill's preparation workflow, not a new Runtime gate.

## Run bounded stages

After the readiness review and execution authorization, establish a measured, correct baseline before search. Use small stages for feasibility, baseline/profile, a specific bottleneck, combination/regression checks and final end-to-end acceptance. Set explicit per-stage rounds, evaluation and model budgets, elapsed bounds and cleanup reserve; include baseline and failed evaluations in estimates.

When Memory is enabled, allow time for pending calls to be consolidated at Policy completion. Estimate this separately from resource cleanup using observed consolidation durations. A Policy can return its decision before the experiment finishes. If the deadline interrupts that last cycle, check the experiment status, Policy result, Memory receipt and individual write outcomes separately. An unfinished receipt does not establish that no writes occurred. Reconcile those effects before considering replay.

Before each attempt read historical evidence and write the bottleneck, hypothesis, proposed change and expected effect. Prefer one interpretable change or a justified coupled set. Record candidate lineage, change, profile, correctness, performance, environment, usage and conclusion. After failure, classify infrastructure, correctness, capacity, noise or hypothesis failure; refine within a bounded budget. Revisit a failed approach only with a stated changed condition or new evidence.

Across stages explicitly materialize the selected candidate as the next baseline with its provenance and Target scope. Do not assume unrelated experiments share incumbent state. Preserve the best correct implementation and its comparable measurement, even when the latest attempt fails. Keep final acceptance workloads separate from learning feedback when the chosen algorithm requires it.

For enabled Memory or Reflection, observe the effective triggers and evidence filters. Change them only on [explicit request](recipes.md#memory-and-reflection). Check that subsequent calls received the intended findings or plugin revision. Verify writing, loading, delivery and actual later use before claiming online evolution. An outer agent may read persisted experience between stages without claiming the inner Policy performs Memory or Reflection.

## Stop and deliver

Stop when required targets are verified, major evidenced bottlenecks are handled with small remaining end-to-end benefit, justified candidates repeatedly fail to improve within the declared budget, or execution conditions block progress. Define the practical benefit/noise threshold and retry budget from baseline measurements; do not silently substitute budget exhaustion for target attainment.

Deliver runnable Recipes/host/extensions, the best correct candidate, complete attempt records, reproduction and resume/rollback instructions, baseline/final measurements and unresolved blockers. Distinguish validated configuration, actual execution, cleanup, correctness and achieved improvement. Offline trace analysis during resource blockage may improve the optimizer, but does not establish a new hardware performance result.

If a completed run retains costly resources, offer to release them. Pulling or rebuilding images may slow the next experiment of the same type. Use the original workspace and `--plugin-dir` options for a requested preview (`arsi cleanup <experiment-id> --dry-run`) or an approved cleanup (`arsi cleanup <experiment-id>`).
