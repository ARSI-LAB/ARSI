# Run and inspect experiments

English | [简体中文](running-experiments_zh.md) · [Getting started](../getting-started.md)

This guide explains how to validate, run, inspect, cancel, and retry experiments through the CLI and dashboard.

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
| `arsi list`                            | List saved experiments.                                                                                                                   |
| `arsi show <experiment-id>`            | Print saved experiment status, output, and error information.                                                                             |
| `arsi cancel <experiment-id>`          | Send a cancellation request to the specified experiment.                                                                                  |
| `arsi cleanup [experiment-id]`         | [Preview or release experiment resources](#clean-up-experiment-resources).                                                                |
| `arsi dashboard`                       | Serve a local web dashboard for inspecting experiments.                                                                                   |
| `arsi memory list [experiment-id]` | List the experiment’s Memory snapshots. |
| `arsi memory show <versionID> [--to <directory>]` | Preview the snapshot and destination changes. |
| `arsi memory apply <versionID> [--to <directory>]` | Write a snapshot to its configured source directory or the export destination. |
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

Interactive commands show one live line for the current call, such as evaluator counts, an Agent's turn and tool, inference readiness, or a queued Gym evaluation. Evaluator task results appear as `Progress` lines. Live updates stay on the spinner. The dashboard and the `debug` and `trace` levels use detailed logs with error stacks. Repeat `--log-level` with a dotted category such as `cli.runtime=trace` to override a module's level. Set `ARSI_LOG_LEVEL` for the global level or `ARSI_LOG_LEVELS` for comma-separated category overrides. CLI options take precedence for the corresponding settings.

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

Read the top-level `status` in the JSON from `arsi run` or `arsi show` before consuming `output`. Both `succeeded` and `degraded` can exit with code 0. The terminal's `Finished` line shows the experiment status on both run and resume when cleanup succeeds. A degraded run completed its independent work but could not produce the required final output. Check `outputUnavailableReason` for the cause and `partialOutput` for any saved partial result.

Facts and execution records live in `.rsi/facts/`, immutable artifacts in `.rsi/artifacts/`, and experiment-specific working resources in `.rsi/experiments/<experiment-id>/`.

- Preserve the store and supply a valid Recipe and its referenced resources when retrying.

## Cancellation and resume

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

Runtime restores budget usage, the active Memory snapshot, compatible Reflection revisions, call receipts, and checkpoints. It checks the supplied Policy shape before executing unfinished steps.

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

## Optional Watchdog recovery

A standard `arsi run` uses `basic` supervision when the Recipe omits `watchdog`. Set `watchdog: false` at the top level to disable it for this experiment. Choose `repair` explicitly to authorize changes.

```yaml
watchdog:
  mode: repair
  # Optional instructions, relative to the Recipe:
  promptFile: ./watchdog.md
```

Watchdog listens for failed calls, unconfirmed calls and rejected Memory or Reflection updates. The Manager pauses new Policy work while admitted calls finish their fallback and publish receipts. Related notifications are presented together. The Agent can return `continue` to release a running worker, `retry` to restart from the same experiment’s checkpoints, or `blocked` to stop. A restart preserves completed steps and earlier rejected updates. If a required past result cannot be recovered from those checkpoints, the Agent should stop and explain what is missing. A lightweight supervisor replaces the worker on restart and launches diagnosis after a crash or an unhandled experiment failure. External job outcomes must be reconciled before replay.

`basic` uses the existing settings for continuation or restart. In `repair`, the Agent may update the experiment-private Recipe and environment overrides, including an overall budget increase within the user's authorization. Spell out that ceiling in the optional instructions. The Skill instructs the Agent to preserve framework code, test sets, scoring and evaluation conditions. The Runtime validates the delivered configuration and resume compatibility. The Skill also requires evidence that replay is safe and can make progress, and directs the Agent to stop on a repeated failure with no relevant change. There is no fixed retry count. Relative paths in the private Recipe use the original Recipe directory. Completed work uses the normal Runtime replay semantics.

The supervisor snapshots the Recipe and reads the experiment instructions at startup. An explicit manual resume starts the operator’s requested attempt immediately. If the Recipe is unchanged it reuses the last validated private settings. If the Recipe changed it uses the operator’s version. New failures during that attempt still trigger Watchdog. Set `watchdog.agentRef` to a Policy binding declared with `contract.agent` to select the diagnostic Agent. Like Memory and Reflection, Watchdog reuses the sole declared Agent when the reference is omitted. For zero or multiple declared Agents it uses built-in `agent.pi` with `MODEL_NAME`, `MODEL_ENDPOINT` and `MODEL_API_KEY`. Diagnosis uses the selected backend’s credentials. Process supervision requires the local file-backed Runtime and extensions loadable in a new process. Embedded hosts with injected services or in-memory registrations run in process when `watchdog` is omitted. Explicitly enabling supervision on such a host reports a configuration error.

Open **Watchdog** in the experiment sidebar to see its configured recovery mode and incident history. Each incident shows the trigger, decision, changed fields and replay outcome. Expand the investigation details for the Agent’s reported actions and supporting evidence. Successful receipts show when previously interrupted calls have passed. A live call that stalls needs its own timeout to produce a failure event.

## Dashboard

```sh
arsi dashboard --port <port>
```

Run `arsi dashboard --public-read-only --port 4317` to share a workspace. Anyone who can reach the port can read experiment records, artifacts, prompts, and Agent traces without signing in. Use a workspace whose contents are suitable for publication. The server accepts only GET and HEAD requests and disables the local file change preview.

Run from an experiment workspace that already contains `.rsi/`. The web dashboard displays experiments, summaries, candidates, diffs, measurements, calls, Agent traces, results, and charts, as shown below. Open an Agent trace’s **Inputs** to see its task, delegation and workspace instructions.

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
| Budget exceeded or request timed out                              | Distinguish operation and evaluation counts, wall time, individual request time, full Agent time, and benchmark time. See [limits](configuration.md#limits-and-budgets). |
| Dashboard reports a missing `.rsi` or shows different experiments | Start it from the original experiment workspace and use the same data store.                                                                                                |
| Memory or Reflection rejected an update                          | Inspect saved reasons and subsequent flow. The experiment can continue with the previous Memory snapshot or plugin revision after an update fails. Cancellation and experiment-wide budget exhaustion still stop the experiment.                                   |
