# Run and inspect experiments

English | [简体中文](running-experiments_zh.md) · [Getting started](../getting-started.md)

Use the CLI to validate, run, cancel, and resume experiments. Use the CLI or dashboard to inspect results.

Run commands from the workspace that should own the experiment's `.rsi/` directory. Recipe resource paths resolve against their declaring files; the default data store follows the process's working directory. Separate CLI and dashboard processes observe the same store when launched from the same workspace.

## CLI commands

Use `arsi --help` to list commands and `arsi <command> --help` for a command's syntax. From a source checkout without a global install, use `pnpm arsi`.

| Command                                | Purpose                                                                                                                                   |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `arsi catalog`                         | List registered plugin and Policy IDs.                                                                                                    |
| `arsi list plugins`                    | Inspect plugin descriptions, contracts, Schemas, and compatible Policy bindings.                                                          |
| `arsi list policies`                   | Inspect Policy descriptions, Schemas, requirements, and compatible plugins.                                                               |
| `arsi doctor <recipe.yaml>`            | Check effective configuration, local resources and runtime prerequisites without running the experiment.                                  |
| `arsi run <recipe.yaml>`               | Start or resume an experiment and persist its records.                                                                                    |
| `arsi export-harness <id> <directory>` | Export a selected Harness candidate. |
| `arsi apply-harness <id>` | Preview changes to an installation. |
| `arsi rollback-harness <receipt>` | Preview restoration from a receipt. |
| `arsi list`                            | List saved experiments.                                                                                                                   |
| `arsi show <experiment-id>`            | Print saved experiment status, output, and error information.                                                                             |
| `arsi cancel <experiment-id>`          | Send a cancellation request to the specified experiment.                                                                                  |
| `arsi cleanup [experiment-id]`         | [Preview or release experiment resources](#clean-up-experiment-resources).                                                                |
| `arsi dashboard`                       | Serve a local web dashboard for inspecting experiments.                                                                                   |
| `arsi memory backfill <experiment-id> [--dry-run] [--config <file>] [--call <id>]` | Preview or consolidate pending business calls. Repeat `--call` to select several. See [Memory](memory.md). |
| `arsi memory export <file> [--library <name>]` | Export one library and its referenced evidence as JSON. |
| `arsi memory import <file> [--library <name>] [--replace]` | Import a bundle. Replacement requires a library that has never been bound to a Git repository. |
| `arsi reflection list [experiment-id]` | List persisted revisions, optionally for one experiment.                                                                                  |
| `arsi reflection show <revisionID> [--to <directory>]` | Preview the revision and changes at the selected destination. |
| `arsi reflection apply <revisionID> [--to <directory>]` | Apply the revision at its recorded paths or export it to a dedicated directory. See the [Reflection guide](reflection.md#apply-a-revision-to-future-experiments). |
| `arsi help [command]`                  | Show the command list or help for a specific command.                                                                                     |

Before writing back a Reflection revision, run `arsi reflection show <revisionID>` to inspect its destinations. An Agent Policy using `proposer: '*'` can revise your configured `prompt`, `skills` and `subagents` resources. Apply a revision in place when its changed resources are user-owned. To export changes to built-in prompts, use `arsi reflection apply <revisionID> --to ./exported-resources`.

### Interactive CLI

In an interactive terminal, run `arsi` or `arsi shell` to open the command menu. Select a command and enter its arguments, or select **Run custom CLI command** to type a full command. Use single or double quotes around arguments containing spaces. The custom prompt also accepts `help`, `log-level`, `clear`, and `exit`.

Commands in CI or with redirected streams use the standard CLI output. JSON results go to stdout and logs go to stderr.

## CLI parameters

The basic syntax is shown below. Required positional arguments appear in the command table above.

```text
arsi [global options] <command> [arguments] [command options]
```

### Global options

These options apply across commands:

| Option                     | Description                                                                                                                                                                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `-h, --help`               | Display help and exit. `arsi --help` lists commands; `arsi <command> --help` shows that command's parameters.                                                                                                                                                      |
| `--plugin-dir <directory>` | Load custom plugins and Policies from a directory. Repeat the option for multiple directories; see [plugin registration](writing-plugins.md#step-2-register-the-plugin) and [Policy registration and Recipe configuration](writing-policies.md#register-a-policy). |

The interactive terminal refreshes one progress line every second. Concurrent training runs have numbered progress indicators. Each task result gets its own line. Completed evaluations show `meanReward` when available. The debug log retains Agent turn and tool details.

The dashboard and the `debug` and `trace` levels use detailed logs with error stacks. Repeat `--log-level` with a dotted category such as `cli.runtime=trace` to override a module's level. Set `ARSI_LOG_LEVEL` for the global level or `ARSI_LOG_LEVELS` for comma-separated category overrides. CLI options take precedence for the corresponding settings.

Experiments write to `.rsi/logs/<experiment-id>.log` by default. Other invocations append to `.rsi/logs/cli.log` in an existing `.rsi/` workspace. The files include phase changes and other debug context by default and redact credentials from error stacks. Use `--log-file <path>` to choose a log file or `--no-log-file` to disable file logging. Use `-q` or `--quiet` to show errors and the saved log path on failure.

### Command-specific options

| Command     | Option                 | Description                                                                           |
| ----------- | ---------------------- | ------------------------------------------------------------------------------------- |
| `run`       | `--id <experiment-id>` | Set the experiment ID. New experiments generate one if omitted; resuming requires it. |
| `run`       | `--resume`             | Continue an existing experiment with the supplied Recipe. Requires `--id`.            |
| `dashboard` | `--port <port>`        | Set the listening port. Defaults to `4317`; accepts values from `1` to `65535`.       |
| `dashboard` | `--public-read-only` | Listen on all IPv4 interfaces in public read-only mode. |

## Validate and start

For example, validate and start an experiment with:

```sh
arsi doctor my-experiment/recipe.yaml
arsi run my-experiment/recipe.yaml --id terminal-skills-01
```

- `doctor` checks the Recipe, plugin configuration, contract compatibility, Policy compilation and enabled Memory and Reflection resources, then dispatches `rsi/doctor` to bindings with valid local paths, valid binding references and a handler. It prints a readable summary by default. Add `--json` to get the report with `recipeId` and `checks`.
  - Statuses are `passed`, `failed` and `unchecked`.
  - For the diagnostic flow, report interpretation, built-in checks and custom-component integration, see the [doctor guide](doctor.md).

Inspect progress from another terminal in the same workspace:

```sh
arsi list
arsi show terminal-skills-01
```

## Read results and evidence

Interactive `arsi run` ends with a summary by default. To get the full JSON, use `arsi show <experiment-id>` or redirect stdout from `arsi run`. Read the top-level `status` before consuming `output`. Both `succeeded` and `degraded` can exit with code 0. The terminal's `Finished` line shows the experiment status on both run and resume when cleanup succeeds. A degraded run completed its independent work but could not produce the required final output. Check `outputUnavailableReason` for the cause and `partialOutput` for any saved partial result.

Experiment records and artifacts live in `.rsi/experiments/<experiment-id>/`. Back up the whole directory. For older formats, resume with the original version or start a new run with a different ID.

- `arsi history <experiment-id>` lists committed events. Pass the returned `through` value to `--after` to continue.
- `arsi attempts <experiment-id> <call-id>` lists attempts. Add `--attempt <attempt-id>` to preview inputs and outputs.
- Preserve the store and supply a valid Recipe and its referenced resources when retrying.

## Replay a Harness evaluation

1. For an ordinary run, omit `evaluation.solver.config.resources`. Run `arsi-evaluator run evaluator.yaml`. The [standalone program](../../../examples/harness/custom-greedy/source/evaluator.yaml) needs no skills or model.
2. To load selected resources, supply lists under `resources` or a complete `resources.path`. The [calculator](../../../examples/harness/custom-greedy/joint/evaluator.yaml) uses a local project and one named skill. Run the same command. Each Solver validates the selected capabilities and loads its own resource formats.
3. To optimize, point [recipe.yaml](../../../examples/harness/custom-greedy/joint/recipe.yaml) at the evaluation file. Set environment variables for the optimization worker as described in the [example](../../../examples/harness/README.md). Run the following commands from the example directory.

```sh
arsi run recipe.yaml --id review
arsi show review
arsi history review
arsi export-harness review selected
arsi-evaluator run selected/evaluator.yaml
```

Read the selected files in `.rsi/experiments/review/result/`. Harness² lists per-candidate outputs in `deliveries.json`. `show` reports changes and paths. `history` tracks candidate lineage. An export makes another independent copy. Add `--candidate <ref>` to select a different registered proposal, such as `output.lastCandidateRef` when available. Gym exports native files and a receipt only.

### Replay an individual call

For an experiment called `review`, open `.rsi/experiments/review/traces/<call-id>/`. Match `candidate.json` to the call and candidate in the measurement. This receipt identifies the candidate tree, the resource digest when present and the SHA-256 of the call's YAML. A YAML digest alone cannot distinguish two candidates with identical relative paths.

Copy `evaluator.yaml` and only the inputs referenced by it into a new directory. In the calculator example, copy `source/`, `resources/` and `dataset.csv`. Run `arsi-evaluator run evaluator.yaml` from the copy with the appropriate runtime and build tools. A copied receipt is optional. Each replay writes its results under `runs/`. ARSI keeps `evaluator.json` for the original SDK execution and cleanup, so leave it in the trace directory. The call YAML reproduces that call’s exact task slice. For a selected measurement, check the exported task IDs. GEPA uses the selection split and WikiSkill uses validation tasks. Without a selected slice the template determines the tasks.

Compare task IDs, program and resource digests, tool calls and scores. Supply credentials through the environment and prepare any external services, datasets and build tools. Inspect private inputs before sharing. To check behavior in a new native session, follow [Harness delivery](harness-delivery.md).

## Cancellation and resume

Watchdog tries to recover failed runs by default. To allow repairs or turn off automatic recovery, see the [Watchdog guide](watchdog.md).

```sh
arsi cancel terminal-skills-01
arsi show terminal-skills-01
```

A cancellation request does not stop all work immediately. Runtime propagates the cancellation signal and cleans up its own resources. Check the final status and cleanup records.

- Press Ctrl+C once to request cancellation and let the CLI clean up. Press it again while the CLI is still running to force it to exit.

To continue a failed, cancelled, or interrupted experiment, use the same workspace, experiment ID, and required extensions. Supply the current Recipe.

```sh
arsi run my-experiment/recipe.yaml --id terminal-skills-01 --resume
```

The Runtime restores budget usage, compatible Reflection revisions, call receipts and checkpoints. It checks the supplied Policy shape before executing unfinished steps. Retrying an interrupted Agent call preserves the original Memory delivery if the admitted request, Agent bindings and recommendation settings match. New lookups read the current library.

Resume requires an experiment saved with `rsi.definition-lock/v3`. For an experiment with a v1 or v2 definition lock, start a run with a new experiment ID.

If `--resume` reports a changed locked runtime evolution implementation, use the RSI and plugin versions that started the experiment with the same workspace and experiment ID.

- Once cleanup is complete, resuming a `succeeded` or `degraded` experiment returns the saved record with its original usage. A degraded run keeps its reason and any partial output. To try the missing work again, start a new experiment with a new ID.
- Keep the ordered Policy step IDs, types, nesting, and required plugin contract IDs. New calls use the currently registered input and output schemas.
- The Runtime reuses completed Policy steps and committed results. It retries unfinished steps using the supplied bindings, configuration, and code. For an in-progress branch, loop iteration, or foreach, it preserves the previously selected branch, iteration, or items. A retried plugin call uses a fresh attempt directory and acquires fresh instances.
- If a direct Agent step saved a call receipt before saving its step checkpoint, resume runs admission again. A matching admitted request and Agent binding reuse the receipt and its original charge. A changed request or binding runs a fresh attempt.
- Retry keeps recorded usage and the original start time. Update the Recipe budget if the experiment exhausted it.
- Once the experiment lock is released or expires, the Runtime archives the previous receipt and unresolved cleanup record before retrying an incomplete call. Resume reuses a matching sealed Agent delivery and its original charge. An Agent run with an unknown outcome blocks another model call from the same business step. Other external operations may repeat on retry.

## Clean up experiment resources

RSI retains reusable resources after every run. When you request cleanup, RSI collects bindings from the current and archived Recipes and creates a temporary instance for each distinct `(bindingId, pluginId)` using its most recently saved configuration. Bindings skipped during execution are included. AgentBench and OperatorBench can release eligible SDK resources.

- `arsi cleanup` or `arsi cleanup --dry-run` previews eligible resources in the current `.rsi` workspace.
- `arsi cleanup terminal-skills-01 --dry-run` previews one experiment. Run `arsi cleanup terminal-skills-01` to release its eligible resources.
- `arsi cleanup --all` releases eligible resources across the workspace and skips experiments in use.

For custom plugins, pass the same `--plugin-dir` used to run the experiment. A missing plugin or a failed instance initialization is reported as `pending` and other bindings are still checked. Evaluator cleanup uses `EVALUATOR_NETWORK_CONFIG` or `~/.arsi-evaluator/network.yaml`. If the file is missing, the receipt stays `pending`. Restore the configuration and retry.

Cleanup preserves checkpoints, results, logs, and resources still in use by other experiments. A later `--resume` or another experiment of the same type may take longer to start if it needs to pull or rebuild images.

## Operator delivery

Both `ascendc` and `triton-ascend` tasks need `"replay": "replay.py"` in the evaluator’s `task.directory/task.json`. Place the adapter beside `problem.py`. It prepares the recorded calls in order, restores caller buffers and verifies every write. See the [bias-GELU replay adapter](../../../examples/artifacts/kernel/bias-gelu-ascendc/replay.py) and the [Triton-Ascend replay adapter](../../../examples/artifacts/kernel/transpose-copy-triton/task/replay.py).

The validated Application format selects the generation path even when an evaluator omits `format`. Set `application.config.format` explicitly for `application.kernel`. A custom Application that supplies no format needs the evaluator to report one on the baseline. An unknown format or a conflicting evaluation stops the search. To switch kernel formats after a checkpoint, start a new experiment ID.

Allow two evaluation runs for full-call replay. Immediately after the ordinary baseline assessment, `policy.operator-search` replays the frozen baseline. If it fails precision checks, the experiment stops before search and keeps the failed measurement without reporting a partial best candidate. Resume reuses that verdict, so start a new experiment ID after correcting the baseline or replay adapter. During search, partial results point to the baseline and its verified replay measurement.

After ranking candidates by device kernel time, the Policy replays the winner and compares it with the saved baseline replay. The delivery selector accepts the winner if precision passes and its mean full-call time (`fullCallMeanMs`) is at most the baseline’s. Set `bindings.deliverySelector.config.minRelativeImprovement` to require a larger reduction. This is the only adjustable delivery setting. The Recipe cannot change the selector, objective, direction, precision check or tie rule. A slower or incorrect winner falls back to the baseline. An infrastructure error fails the experiment.

The output’s `delivery` object records the ranked candidate, both replay measurements and the decision. `bestCandidateRef` and `bestMeasurementRef` identify the delivered pair. `finalMeasurementRef` and `finalValidity` describe the ranked candidate’s replay. When the baseline wins, the Dashboard shows only the baseline as delivered and links the ranked candidate’s replay separately.

OperatorBench charges each assessment, profile and full-call replay to the configured evaluation budget. Operation calls accumulate in `usage.operations`. The Dashboard shows the configured limit when the Recipe specifies `budget.operations`.

## Inspect operator search usage

Run the [analysis script](../../../src/entries/operator-search-usage.ts) from the experiment workspace. Set `ARSI_CHECKOUT` to the absolute path of a checkout built with `pnpm build`. Replace `operator-01` with your experiment ID. The first command shows the experiment result. The second reads the local `.rsi/` records and prints a separate JSON report with `id` and `operatorSearchUsage`. It needs no plugin directories.

```sh
arsi show operator-01 --checkpoint
node "$ARSI_CHECKOUT/dist/src/entries/operator-search-usage.js" operator-01
```

- `proposals` and `repairs` count logical actions and how many created candidates.
- `agentCalls` groups calls by generation, repair, diagnosis, summarization, Memory and Reflection. Each stage reports calls, distinct backend session IDs, calls without a session ID and the sum of known durations.
- `profiles` reports device profiling calls and their recorded durations.
- `metricsRounds` counts top-level Policy calls per round, including how many have timing, and sums their recorded durations. The script checks the saved output or checkpoint to determine whether each round was committed. A null duration or commitment value indicates missing evidence.

Durations exclude idle gaps between runs. Stages can overlap, and evolution calls are counted separately. The script uses the current receipt for each logical call, excluding superseded attempts and internal model requests that the Agent did not record.

## Dashboard

```sh
arsi dashboard --port <port>
```

Run `arsi dashboard --public-read-only --port 4317` to share a workspace. Anyone who can reach the port can read experiment records, artifacts, prompts, Agent traces and the contents of [project Memory](memory.md#browse-and-edit-project-memory) without signing in. Use a workspace whose contents are suitable for publication. The server accepts only GET and HEAD requests, omits local evidence references from project Memory and disables the local file change preview.

Run from an experiment workspace that already contains `.rsi/`. The web dashboard displays experiments, summaries, candidates, diffs, measurements, calls, Agent traces, results, and charts, as shown below. Open an Agent trace’s **Inputs** to see its task, delegation and workspace instructions. Select **Attempt** in **Call history** to inspect retries.

Run `arsi dashboard --tracer` to start or reuse the local Evaluator Tracer on port `8787`. Select **Open Tracer** in the dashboard sidebar, then use **Open Directory** in Tracer to import an Evaluator run directory containing saved trajectories. The Collector runs in the background and stores imports under `.rsi/tracer/`.

Measurement details show each recorded item's full identifier, subject kind, status, coverage, and metrics. Failed, cancelled, and unknown items show no valid score rather than a numeric result. Missing item evidence is reported explicitly; a successful zero score remains zero.
Metrics that share a display label include their recorded metric names so distinct values remain identifiable.

- Start, resume, and cancel experiments through the CLI.
- Harness results include a Delivered column linked to the measurement returned by the saved selection, with its stage, status, and coverage. Its average uses only available scores from recorded deliveries; unselected higher scores are not substituted, and missing selections show “Not recorded”.
- The development frontend proxies `/api` to port 4317 by default.
- Results for Policies without a specialized report include recorded evaluations before a final output is available, and retain the evaluation history after completion. Final candidates still come only from saved output references. Evaluation lists show status and coverage; failed or interrupted measurements do not supply a final score.
- Results also display the experiment's recorded error when execution fails. An experiment that has ended without a final output is shown as having no recorded final result, while its evaluations remain available.

![rsi-studio-wikiskill-compact](../assets/rsi-studio-wikiskill-compact.gif)

## Troubleshooting

| Symptom                                                           | Check                                                                                                                                                                       |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unknown plugin, Policy, or undeclared binding                     | Inspect the current catalog, load the extension in this process, and match the Policy's `require`. File presence alone does not register it.                                |
| Budget exceeded or request timed out                              | Check the operation and evaluation counts, wall time, individual request time, full Agent time and benchmark time. See [limits](configuration.md#limits-and-budgets). |
| Dashboard reports a missing `.rsi` or shows different experiments | Start it from the original experiment workspace and use the same data store.                                                                                                |
| Memory or Reflection rejected an update | Check the saved reason. Committed Memory edits survive and unresolved calls remain pending. Reflection keeps the previous revision. Cancellation and experiment-wide budget exhaustion still stop execution. |

### Official evaluation

Declare `evaluationProtocol` to have the Manager assign every submitted candidate to the complete validation split. The evaluator receives `candidateRef` and `taskIds` and returns a recorded Measurement. Give it its own registered identity. Each required repeat is a separate call. The host checks item identities, scores, coverage, call identity and content, recomputes the mean, retains ties, then freezes the incumbent for the test split. An empty feedback list defers ranking until search ends. Budget exhaustion leaves unfinished assignments pending.

### G3 Office acceptance

Use the explicit integration test only after the owner confirms the model and DSH versions, task IDs, concurrency, charges, time limits, edit scope and trust level. A cooperative Node subprocess cannot contain malicious code. Keep the manifest, Recipes, goals, training adapter and raw evidence under `.rsi/`. Keep credentials in the environment. Set `MODEL_ENDPOINT`, `MODEL_API_KEY`, `GEPA_WORKBUDDY_SOURCE` and `GEPA_WORKBUDDY_CACHE` for the approved deployment.

The local `arsi.g3/v1` manifest fixes `model`, `dshVersion`, `concurrency`, `protocol`, `pluginRuntime`, `evolutionScope` and `extension`. Pin the original Office Bundle, target, Memory, Reflection and training adapter using their respective `bundleDigest`, `targetDigest`, `memoryDigest`, `reflectionDigest` and `extensionDigest`. Each of `directed` and `autonomous` specifies a fresh `id`, a relative `recipe`, `recipeDigest`, `goalDigest`, `rounds`, `hours` and `tasks`. Use canonical JSON digests of parsed YAML, captured Bundle files and literal UTF-8 text for each goal and adapter. See [the manifest checks](../../../tests/helpers/adaptive-office-report.ts).

Build once with `pnpm build`. Set `G3_MANIFEST` to the approved manifest path. Run `G3_PHASE=directed node --import tsx --test tests/integration/adaptive-office.test.ts`. The test runs the built CLI's `doctor` and `run` in sequence. Launch it once per stage. Inspect private logs and `report.json` under `.rsi/reports/g3/<id>/`. Resolve failures and verify the last committed checkpoint before setting `G3_RESUME=1`. Existing usage and elapsed time carry over.

The directed run requires a new plugin, a confirmed downstream proposal and independent validation. Repeat with `G3_PHASE=autonomous` only after that run passes. Start with the original Bundle and fresh history. Choosing no edits is allowed. Read engineering success, confirmed use and scores separately. Missing scores are unverified and a single G3 run cannot establish causal improvement.

On recovery the host reconciles the submitted candidate set with the published candidates and replays the ordered decisions from verified receipts without dispatching evaluations. A missing submission, a different prior incumbent, an invalid tie decision or a premature test result blocks recovery. Preserve the experiment directory for diagnosis.

Include `datasetDigest` for the captured local WorkBuddy source tree. Retain `manifest.digest` with each run. Recovery and the second stage require the approved manifest to match. Recovery preserves the original budget ceilings. Delivery follows the official selection even for nested output pointers. Directed acceptance checks a training read, same-round consumption in an Agent message, a submitted proposal, official receipts and task charges.
