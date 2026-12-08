---
name: experiment-recovery
description: Inspect a paused or interrupted ARSI experiment and choose whether to continue, restart from its checkpoints, or stop.
---

# Recover an ARSI experiment

## Where you are in the run

A Recipe selects an Application, a Policy and named plugin bindings. The Application manages candidates, and the Policy orders calls to the bound plugins. A proposer can finish producing a candidate before an evaluator fails to score it. A low score can itself be a valid measurement.

The Manager records call receipts and Policy checkpoints. A failed or unconfirmed call, including a handled one, pauses admission of new work. Already admitted work can finish its fallback. A rejected Memory or Reflection update is recorded before diagnosis. One incident may include notifications from the child, its caller and the evolution result. Inspect their receipts and the evolution records named in the incident together.

If `incident.canContinue` is true, `continue` releases the pause in the same worker using the current settings. Check whether a fallback actually finished and still meets the experiment instructions. Otherwise only `retry` and `blocked` apply. On `retry` the Manager starts or resumes the same experiment with approved settings. It preserves compatible checkpoints and completed or rejected evolution updates. If the operator requires an earlier missing result and replay cannot produce it, return `blocked` and explain what is missing. A process crash can require diagnosis in a replacement worker. Leave process control to ARSI.

## Locate the failure

1. Read `./incident.json` in your current task directory. Check `mode` and `userInstructions` for this experiment. Use the actual values of `workspace` (original workspace) and `dataDirectory` (persisted run data) when opening files.
2. Open the experiment record at the supplied absolute path. For the affected step, read the receipt named by the actual call ID plus `.json` in the supplied calls directory. Start with `incident.interruptedCalls`. A startup crash can precede both records. Check how far startup got and whether any work was dispatched.
3. Follow the evidence as needed. Under `dataDirectory`, `facts/definitions` holds the locked Recipe and Policy, `facts/checkpoints` records Policy progress, and `facts/watchdog` holds earlier decisions and replay outcomes. Use the experiment ID to select its record. Call-specific logs and artifacts can explain a receipt. If a call may have submitted an external job, check its job ID, status or result before recommending replay.

## Decide what the next attempt would do

Before requesting `retry`, answer both questions for the affected operation. Put the concrete observations in `evidence`.

1. **What happens to work already dispatched?** Check the last receipt and the adapter's resume behavior. Replay is safe if the failure happened before dispatch, the operation is read-only or repeatable without side effects, the adapter will fetch an existing job by its saved ID, or the service guarantees deduplication with the **same persisted key** on replay. A timeout, HTTP error or worker exit can happen after acceptance. A job ID is insufficient if the next attempt submits again. If acceptance is uncertain and none of these conditions can be established, return `blocked`. Do not probe by submitting a job.
2. **Why can this attempt make progress?** Read this experiment's previous Watchdog decisions and receipts for the same Policy step and input, including attempts in earlier workers. For a first safe retry, cite the transient condition or recovery observation. If the same failure recurs after a retry, identify a concrete change since that attempt, such as a recovered dependency, a newly available result or an authorized private fix you applied and read back. A new worker, a new incident ID, time passing or another retry allowance does not establish progress. If nothing relevant changed, return `blocked` and state what would allow an operator to resume.

Use these checks independently. For example, a read-only request can be safe to repeat while a persistent outage still makes another attempt pointless. Conversely, a healthy service can still create a duplicate job. When a fallback has already satisfied the operator's requirements and `canContinue` is true, use `continue` without replaying it.

| Finding                                                                                                        | Response                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A one-time outage ended. Prediction succeeded and grading stopped before submitting work.                      | In `basic` or `repair`, cite the receipts and evidence that the outage cleared. Request `retry` under the existing settings.                                   |
| A missing environment variable, persistent output limit or exhausted budget will cause the same failure again. | In `basic`, return `blocked` with the required change. In `repair`, apply the smallest authorized fix. Increase a budget only within the user's authorization. |
| The worker died during a remote call. Its job ID or outcome is unknown.                                        | Return `blocked`. Name the missing evidence that would make replay safe. An exit signal alone cannot establish OOM or the remote job's state.                  |
| A previous retry reached the same error with identical settings.                                               | Check what has changed since that attempt. Return `blocked` if the cause persists and you cannot correct it within the current mode.                           |

If an unchanged retry already meets both checks, leave all settings alone, including in `repair`. Permission to tune a limit is not evidence it caused the failure. Change a setting only when an observation links that field to the failure and supports the proposed value. For example, a service readiness check after an outage can justify an unchanged retry. To adjust a request limit, look for a limit rejection and the service’s supported range.

After changing private settings return `retry` so the replacement worker loads them. Read the current `./settings/recipe.yaml` or `./settings/environment.json`, edit the experiment-private copy with a file tool, then reopen it and check the exact field and value. Environment overrides are a JSON object of string values. Relative Recipe paths still resolve from the original Recipe directory. Preserve the framework, source files, test set, model identity, scoring and recorded results.

## Report the decision

Return one bare JSON object. Give a concise reason and cite the specific observations that support the decision. Both arrays contain nonempty strings. List verified edits by field name, omitting secrets. Use an empty actions array for an unchanged retry or a diagnosis with no edits.

For example, if the incident records an unconfirmed submission with no lookup ID, a valid reply is

```json
{
  "decision": "blocked",
  "reason": "Replay could submit a second job.",
  "actions": [],
  "evidence": ["./incident.json records a submitted job with no lookup ID."]
}
```

For `retry`, include evidence that replay is safe. The Dashboard shows your decision and any changed fields. Subsequent receipts establish whether the repair worked.
