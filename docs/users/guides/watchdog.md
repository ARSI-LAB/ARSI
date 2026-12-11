# Watchdog guide

English | [简体中文](watchdog_zh.md) · [Getting started](../getting-started.md)

`arsi run` and SDK experiments started with `createRuntime({ pluginDirectories })` and `manager.run()` enable Watchdog by default when using the standard runtime services. When a problem interrupts an experiment, Watchdog asks an Agent to inspect the call receipts and checkpoints. The Agent decides whether the experiment can continue, needs a retry, or needs your help.

## Choose a recovery mode

Set `watchdog` at the top level of the Recipe for either entrypoint. A worker reloads built-ins and plugins from disk. For custom SDK plugins, pass their directories in `pluginDirectories`. If the experiment uses a plugin or Policy registered only in the host process, set `watchdog: false` to run it there.

If the SDK host supplies its own registry, context, or storage services, omitting `watchdog` runs the experiment in the host process. Explicit `basic` or `repair` reports a configuration error in that case.

| Recipe setting | What Watchdog can do |
| --- | --- |
| Omitted or `watchdog: { mode: basic }` | Inspect the failure and continue, retry with the current settings, or stop. |
| `watchdog: { mode: repair }` | Also let the Agent edit this experiment’s private Recipe copy and environment overrides before a retry. |
| `watchdog: false` | Run without automatic diagnosis or recovery. |

## When Watchdog steps in

- A plugin call fails (`rsi/call-failed`) or its outcome is unknown (`rsi/call-unknown`), even if its caller handles the error.
- The experiment fails, for example when it exhausts a budget.
- The experiment worker exits unexpectedly. The supervising process records the exit code or signal and can start a replacement worker to diagnose the interruption.

When Memory or Reflection rejects an update, ARSI records the reason and continues the experiment. If a plugin call fails during the update or its outcome is unknown, Watchdog still receives the corresponding call event.

During a live run, Watchdog lets work already in progress finish its fallback and pauses new independent work for diagnosis. Related failures can appear in one incident. For a call that might hang silently, set a timeout on the call itself.

## Understand a recovery decision

Suppose a prediction has been saved and a call to the grading service fails. What happens next depends on what the receipts show.

| Decision | When it fits |
| --- | --- |
| `continue` | The Policy’s fallback already produced the required grade. A paused worker can proceed with its current settings. |
| `retry` | The request failed before submission and the grading service is healthy again. A new worker resumes under the same experiment ID. If the prediction step was checkpointed, grading can reuse its result. |
| `blocked` | The service may have accepted the job, and the Agent cannot verify its outcome or rule out a duplicate. Recovery stops so you can check the external job. A repeated failure with no evidence that another attempt can succeed also calls for stopping. |

In the dashboard, open the experiment’s **Watchdog** page. Check **Agent decision** for the reason and **Changed settings** for any edits. After a retry, **Replay progress** shows whether the interrupted calls succeeded, the experiment completed, or progress is still unconfirmed.

## Stop or resume an experiment

Press Ctrl+C in the running CLI or run `arsi cancel <experiment-id>` from the same workspace to stop the experiment and its recovery. Supervision ends when the experiment completes. Automatic recovery also stops if the Agent returns `blocked` or diagnosis fails or times out.

After you resolve the cause and verify that replay is safe, run `arsi run recipe.yaml --id <experiment-id> --resume` in the original workspace. See [cancellation and resume](running-experiments.md#cancellation-and-resume) for checkpoint compatibility.

## Optional settings and repair permissions

To give the Agent repair instructions, add this to the Recipe and create `watchdog.md` beside it. An instruction might read “If grading times out before submission, you may raise its request timeout to 120 seconds. Keep the experiment budget fixed.”

```yaml
watchdog:
  mode: repair
  promptFile: ./watchdog.md
```

| Field | How to use it |
| --- | --- |
| `mode` | Required when supplying a `watchdog` object. Choose `basic` or `repair`. |
| `agentRef` | Name a `contract.agent` binding declared by the Policy. If omitted, Watchdog uses the sole Agent binding when there is one, and built-in `agent.pi` otherwise. |
| `promptFile` | Path to additional instructions, relative to the Recipe. Omit it to use the built-in recovery instructions alone. |
| `timeoutMs` | Positive integer in milliseconds for one diagnosis. Defaults to 10 minutes or the selected Agent’s task timeout, whichever is longer. Set this field to give diagnosis a shorter or longer deadline. See [limits and budgets](configuration.md#limits-and-budgets) for request and experiment timeouts. |

In `repair` mode, authorized edits go in the private `settings/recipe.yaml` and `settings/environment.json`. A retry loads them after validation. Codex defaults to `workspace-write` in the diagnosis directory. An explicit sandbox setting on its Agent binding takes precedence.

Use the instructions to name the fields the Agent may change and any budget increase you authorize. The Agent interprets those limits. ARSI validates the settings and checkpoint compatibility. The recovery instructions keep framework code, original project files, datasets, models, scoring rules and saved results outside the scope of repair.
