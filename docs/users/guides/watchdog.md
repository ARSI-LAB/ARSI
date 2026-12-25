# Recover an experiment with Watchdog

English | [简体中文](watchdog_zh.md) · [Getting started](../getting-started.md)

Watchdog is on by default for CLI and SDK runs. If a step fails, the outcome of a request is unknown, or the experiment process exits unexpectedly, Watchdog asks an Agent to check the available results and decide whether the experiment can continue, should retry, or needs your help.

## Choose a recovery mode

Set `watchdog` at the top level of the Recipe.

| Recipe setting | What happens if the experiment fails |
| --- | --- |
| Omit it, or set `watchdog: { mode: basic }` | The Agent can investigate, then continue or retry with the current settings. Use this for temporary failures when you want to keep the experiment conditions fixed. |
| `watchdog: { mode: repair }` | The Agent can also adjust this run’s settings or environment variables before retrying. Edits go into this experiment’s own copy of the settings. |
| `watchdog: false` | Turn off automatic recovery and handle failures yourself. |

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

| Field | When to set it | If omitted |
| --- | --- | --- |
| `mode` | Required in a `watchdog` configuration block. Choose `basic` or `repair`. | Omitting the entire `watchdog` block selects `basic`. |
| `agentRef` | To choose who investigates, enter an Agent **binding name** from the Policy, such as `agent`. | Uses the Policy’s sole Agent if it declares exactly one. Otherwise, uses the built-in `agent.pi`. |
| `promptFile` | To give the Agent additional instructions, supply a file path. Relative paths start at the Recipe’s directory. | Uses the built-in recovery instructions alone. |
| `timeoutMs` | To change how long the Agent may spend **investigating one failure**, enter a positive integer in milliseconds. | 30 minutes, or the selected Agent’s task timeout if longer. |

For the example above, create `watchdog.md` beside the Recipe. You might write “If a grading request times out before submission, you may raise the grading service’s request timeout to 120 seconds.” The 120 seconds apply to grading. The 10 minutes in the YAML apply to the Agent’s investigation. If you allow a budget increase, say so explicitly and give an upper limit. Repairs should preserve the test data, model, and grading rules.

For custom SDK plugins, pass their directories in `pluginDirectories`. If the experiment depends on plugins, policies, or services available only in the startup script, set `watchdog: false`.

## Check the outcome and take over if needed

Open the experiment’s **Watchdog** page to see the failure and the **Agent decision**. **Changed settings** lists any edits, and **Replay progress** shows what happened after a retry. Suppose the grading service timed out.

| Decision | What happens next |
| --- | --- |
| **Continue** | A fallback already supplied the required grade, so the experiment moves on to the next step. |
| **Restart from checkpoint** | The request was never submitted and the service is available again. ARSI resumes under the same experiment ID, reuses saved predictions that are still valid, and retries grading. |
| **Stop** | The service may already have accepted the job. Automatic recovery stops so you can check the job status before submitting it a second time. |

Automatic recovery also stops if the Agent’s investigation fails or times out. Once you have resolved the problem and confirmed it is safe to retry, resume from the original workspace with the same experiment ID. For a run named `grading-01`, run this command.

```sh
arsi run recipe.yaml --id grading-01 --resume
```

To stop the experiment and automatic recovery yourself, press Ctrl+C in the running terminal or run `arsi cancel grading-01` from the same workspace.

### Repair a failed generated plugin

Set `watchdog.mode` to `repair` and set a positive `pluginRuntime.maxRepairAttempts`. Enable Reflection and grant the affected implementation editing rights. For a reproducible failure, Watchdog can return `request-repair` with the failed `callId` and supporting evidence. It must leave settings unchanged. The Runtime limits the repair to this binding, keeps the request and confirmed effects, and records a new attempt. Basic mode, unknown writes and partially completed parallel work block implementation changes. A compatible committed ancestor can be activated after the allowance is spent. An unresolved dispatch requires reconciliation.
