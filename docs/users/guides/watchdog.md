# Recover an experiment with Watchdog

English | [简体中文](watchdog_zh.md) · [Getting started](../getting-started.md)

Watchdog is on by default for CLI and SDK runs. If a step fails, the outcome of a request is unknown, or the experiment process exits unexpectedly, Watchdog asks an Agent to check the available results and decide whether the experiment can continue, should retry, or needs your help. Even when the Evaluator call succeeds, invalid or unsupported tasks and infrastructure timeouts trigger diagnosis after active calls finish. A valid zero score or an Agent timeout alone does not.

Two consecutive Reflection errors or two rejected Memory runs in one worker trigger a check for that module. Skipped runs and checkpoint replays do not count. The local parser accepts trailing commas without another Agent call. Duplicate fields or other malformed JSON block recovery.

When [Memory](memory.md) is enabled, the Runtime records the incident, decision and replay status in `WatchDogMemory`. An exact historical match adds no advice to the incident prompt. The diagnostic Agent can query authorized records. Only `session.writers.watchdog: true` enables optional notes. A retry decision alone cannot prove recovery.

## Choose a recovery mode

Set `watchdog` at the top level of the Recipe.

| Recipe setting                              | What happens if the experiment fails                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Omit it, or set `watchdog: { mode: basic }` | The Agent can investigate, then continue or retry with the current settings. Use this for temporary failures when you want to keep the experiment conditions fixed. |
| `watchdog: { mode: repair }`                | The Agent can also adjust this run’s settings or environment variables before retrying. Edits go into this experiment’s own copy of the settings.                   |
| `watchdog: false`                           | Turn off automatic recovery and handle failures yourself.                                                                                                           |

With Watchdog enabled, a revision switch has its own deadline. After the new revision is ready, the supervisor allows the old Policy and plugins `budget.cleanupReserveMs` milliseconds to exit and release resources (10 seconds if omitted). If the handoff stalls, even in synchronous code, the supervisor terminates the worker and waits for its exit before starting recovery. This deadline applies only during the handoff.

If a call can hang indefinitely, set a timeout on **that call**. Watchdog can act on a stalled call once it reports a failure or times out.

## Configuration reference

Set `watchdog: { mode: repair }` to enable repairs. First check that the selected Agent’s native sandbox and approval policy allow it to edit the experiment’s staged settings copy without interactive approval. ARSI cannot grant write access or approve a prompt. See [Agent permissions](configuration.md#agent-permissions).

The example below uses all four fields. It assumes your Policy declares an Agent binding named `agent` and gives that Agent up to 10 minutes to investigate each failure.

```yaml
watchdog:
  mode: repair
  agentRef: agent
  promptFile: ./watchdog.md
  timeoutMs: 600000
```

| Field        | When to set it                                                                                                  | If omitted                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `mode`       | Required in a `watchdog` configuration block. Choose `basic` or `repair`.                                       | Omitting the entire `watchdog` block selects `basic`.                                             |
| `agentRef`   | To choose who investigates, enter an Agent **binding name** from the Policy, such as `agent`.                   | Uses the Policy’s sole Agent if it declares exactly one. Otherwise, uses the built-in `agent.pi`. |
| `promptFile` | To give the Agent additional instructions, supply a file path. Relative paths start at the Recipe’s directory.  | Uses the built-in recovery instructions alone.                                                    |
| `timeoutMs`  | To change how long the Agent may spend **investigating one failure**, enter a positive integer in milliseconds. | 30 minutes, or the selected Agent’s task timeout if longer.                                       |

For the example above, create `watchdog.md` beside the Recipe. You might write “If a grading request times out before submission, you may raise the grading service’s request timeout to 120 seconds.” The 120 seconds apply to grading. The 10 minutes in the YAML apply to the Agent’s investigation. If you allow a budget increase, say so explicitly and give an upper limit. Repairs should preserve the test data, model, and grading rules.

Watchdog cannot edit Strategy or plugin code. After the former worker exits, it can retry the current revision or restore the previous revision with its matching checkpoint. Usage and workspace writes are retained. `pause` waits for intervention and `stop` ends execution. See [Reflection](reflection.md) for manual replacement.

For custom SDK plugins, pass their directories in `pluginDirectories`. If the experiment depends on plugins, policies, or services available only in the startup script, set `watchdog: false`.

## Check the outcome and take over if needed

Open the experiment’s **Watchdog** page to see the failure and the **Agent decision**. **Changed settings** lists any edits, and **Replay progress** shows what happened after a retry. Suppose the grading service timed out.

| Decision                    | What happens next                                                                                                                                                                  |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Continue**                | A fallback already supplied the required grade, so the experiment moves on to the next step.                                                                                       |
| **Restart from checkpoint** | The request was never submitted and the service is available again. ARSI resumes under the same experiment ID, reuses saved predictions that are still valid, and retries grading. |
| **Stop**                    | The service may already have accepted the job. Automatic recovery stops so you can check the job status before submitting it a second time.                                        |

If only a task failed and the evaluation result is already committed, Watchdog can continue with that result or stop for your review. Resuming with the same ID keeps the result. To rerun the evaluation, start a new experiment.

Automatic recovery also stops if the Agent’s investigation fails or times out. For an interrupted call, resolve the problem and confirm that retrying is safe. Then resume with the same experiment ID from the original workspace, as in this example for `grading-01`.

```sh
arsi run recipe.yaml --id grading-01 --resume
```

To stop the experiment and automatic recovery yourself, press Ctrl+C in the running terminal or run `arsi cancel grading-01` from the same workspace.
