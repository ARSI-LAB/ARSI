# Use the stock Evaluator SDK adapters

The starter's `evaluator.skill-text` demonstrates a legal custom evaluator. For real benchmarks bind `evaluator.agentbench` (requires a `harness` instance) or `evaluator.inferencebench` (requires an `inference-endpoint` instance). Both run the installed Evaluator SDK in-process; a separate RSIRunner daemon is not required.

In a full experiment configuration ([Recipe](recipes.md)), put the settings for the evaluation plugin (Evaluator) under `bindings.evaluator.config`. The examples use the Evaluator 0.0.9 field names.

| Binding | `protocol` | Fields to configure |
| --- | --- | --- |
| AgentBench | `harness` | Select the benchmark in `benchmark`, the adapter that launches the program (Solver) in `evaluation.solver` and the model routes in `services`. Put program and resource settings under `evaluation.solver.config.runtime` and `evaluation.solver.config.resources`. |
| InferenceBench | `infer-engine` | Choose the workload, concurrency points and load settings described below. Keep dataset options in `benchmark.config`. The Application supplies the model, endpoint and credential reference in `evaluation.target.service` using `application.config.credentials.apiKeyEnv`. |
| OperatorBench | `operator` | Select `benchmark.name: kernel` and put execution settings in `benchmark.config`. ARSI reads `task.directory` and supplies the manifest, operation and seeds. |

For InferenceBench, use the workload definitions shipped with your benchmark.

- `evaluation.workload` is an object. Its `type` selects a preset, which determines the remaining fields and their units. For example, AgentX replay uses a trace count and a duration in seconds. If omitted for AgentX, the ARSI adapter selects `time-window`.
- `evaluation.concurrency` is a nonempty array of distinct positive integers, such as `[4]`. Each value selects a load point. A Policy can supply a single point for a call. Omit this field for data-only actions.
- `evaluation.target.load` is an object with driver-specific load settings, such as `tokenizer` and `agentx` options. Use the benchmark's installed configuration for supported fields and defaults.

Keep Policy task IDs in the Policy's own fields. AgentBench maps the selected tasks to `run.unitIds` for each SDK call. Use `run.maxUnits` for a fixed upper bound in a standalone evaluation.

## Start from the installed Evaluator configuration

Find the selected benchmark's playbook/example or profile in the installed Evaluator version, then read its public schemas and network/preparation guidance. Reuse its supported data source, revision/format, verifier, environment and runtime preparation. Adapt only the fields required by the user's experiment and the ARSI application/solver lifecycle; record those overrides. If no example exists, use the installed public schemas and documentation before concluding that an integration is missing.

Prefer native data downloading, integrity validation and caching. A local corpus override is appropriate when an accessible, verified source is deliberately selected; do not make it mandatory when the SDK supports downloading. Data access credentials and any required account approval still need to be supplied to the actual launching process. A readable dataset description or metadata response does not prove that restricted files can be downloaded. Diagnose the native authorization error rather than replacing the source or inventing a manual download requirement.

Treat historical machine names, operating-system versions, absolute paths and local runbooks as evidence about that run. Require them only when the installed SDK or current execution setup actually depends on them. Preserve scientific comparison conditions while checking the available host's supported environment.

Keep the requested model route, gateway/provider mapping and returned model ID distinct. An ID in a model response is not necessarily a valid request alias. Use an existing verified route where available; a model-list response alone does not establish successful inference or tool calling. Check those capabilities only within the authorized probe budget, and report untested paths explicitly. Keep credential values in host-local configuration and shared Recipes limited to environment references.

After writing the Recipe, follow the [validation, concurrency analysis, diagnostics and user review](experiment-workflow.md#validate-the-written-configuration) before launch. Reuse native SDK diagnostics and warmup instead of creating a separate preparation runner.

## Complete TerminalBench campaign

Copy the base [starter](quickstart.md), then copy the contents of `assets/terminalbench/` into the same destination, including [terminalbench-recipe.yaml](../assets/terminalbench/terminalbench-recipe.yaml) and [terminalbench-policy.yaml](../assets/terminalbench/terminalbench-policy.yaml). This variant uses the real SDK evaluator, the bundled DSH plugin, a real model proposer and metric selection. It measures the baseline, proposes at most one changed candidate, evaluates it on the same task and retains the selected candidate/measurement pair. A no-change proposal retains the baseline. It does not use the synthetic text evaluator.

The template uses `terminal-bench/html-js-filter` on TerminalBench 4.0 with one concurrent task and at most two evaluator calls. The candidate editor may change only `plugins/instructions/prompt.md`. `successRate` is the intended metric for the supported adapter; verify its actual definition, availability, coverage and comparisonKey in results. Do not rename an unrelated metric to satisfy selection.

Follow [TerminalBench runtime preparation](terminalbench-runtime.md) and the bundled `terminalbench-preflight.mjs` for task assets, image identities, Docker context and solver gateway connectivity. These provide the public preparation path without repository source. Before launch, confirm:

- The supplied ARSI and Evaluator packages and DSH plugin runtime dependencies are ready.
- The selected task and its benchmark assets are available; changing task IDs requires supported installed tasks, not invented IDs.
- Docker and the required images work in the actual executor environment. On ARM, `linux/amd64` requires working emulation; a successful schema check does not establish this.
- `MODEL_NAME`, `MODEL_ENDPOINT` and `MODEL_API_KEY` are securely provided. The solver must reach the endpoint from its execution environment; host localhost does not imply container reachability.
- The user authorizes the benchmark cost. The Recipe limits each Evaluator run to 300 seconds and the ARSI stage to 900000 ms with cleanup reserve. Establish a separate solver/gateway spending limit before real execution; if unavailable, stop at prepared configuration.

```sh
# Analyze execution/preparation concurrency, then diagnose on the execution host.
arsi doctor .rsi/skill-demo/terminalbench-recipe.yaml --plugin-dir .rsi/skill-demo/terminalbench-extension
# Present readiness findings and obtain configuration/execution confirmation before run.
# Reuse existing approval for the same configuration, prerequisites and spending limit.
arsi run .rsi/skill-demo/terminalbench-recipe.yaml --plugin-dir .rsi/skill-demo/terminalbench-extension --id terminalbench-01
# Inspect the selected candidate and measurement after the run.
arsi show terminalbench-01
```

Record the baseline and proposed candidate refs, both comparable measurements if a proposal was created, selected pair, task/environment versions, native scores, coverage, actual usage and released resources. Confirm the native verifier actually produced a verdict: a timeout may have a valid accounting score of zero without running verification. Do not force improvement: retain the incumbent on a tie or regression according to selector behavior. This one-task adaptation experiment is not a held-out generalization estimate; use a disjoint final test set for that claim and keep its evidence out of proposals.

ARSI adapts normal evaluation configuration and delegates all three Evaluators to `Evaluator.doctor()` in the installed SDK. The SDK owns prerequisite, download, image-acquisition and Docker build probes, their time limits and cleanup. It does not request model inference or run tasks. Preserve its diagnostic statuses and network evidence; the current SDK does not establish model-list availability or disk capacity, so those conclusions remain `unchecked` rather than receiving ARSI-specific probes.

This skill supplies the complete orchestration and baseline; it does not distribute benchmark images, task downloads, credentials or a spending-control service. The credential-free starter does not establish successful real TerminalBench execution. Report configuration validation, environment readiness and actual benchmark completion separately. See [bounded recovery](validation-and-troubleshooting.md#bounded-recovery) for failures.

## Existing algorithms

- `policy.harness2` performs base, invariant/domain proposals, composition and artifact selection; its dataset/k/concurrency and editor bindings differ from the starter. It uses execution-only evidence for Memory and Reflection and requires actual delivery evidence for artifact selection.
- `policy.wikiskill` uses disjoint `dataset.trainTaskIds`, `validationTaskIds`, and `testTaskIds`. Its `maxRounds` limit defaults to 3. Held-out test runs after the last round. A baseline must contain the editable skills declared in its Target.
- `policy.parameter-grid` uses grid proposals with an inference instance. Read [inference experiments](inference-experiments.md) for lifecycle and metric constraints.

`arsi catalog` lists IDs only. Use [public schema lookup](plugins.md#discover-schemas-through-public-apis) to obtain a registered Policy's input/config/default schemas and implementation schemas. Prefer the complete starter when writing a new algorithm; do not infer a built-in Policy's binding keys from another Policy's examples. If a domain workflow needs machine-specific scripts, benchmark assets or a particular bundle, those are user/environment inputs; the skill cannot replace them.

## Result checks

The adapter records measurement items, execution/training/delivery evidence, metrics and provenance. Inspect measurement status, coverage, comparisonKey and definitions before selecting. A completed run with a score of zero is different from setup failure, partial coverage or unavailable metrics. Preserve candidate/measurement lineage and benchmark versions. No real SDK benchmark execution is established by the skill's deterministic text test.
