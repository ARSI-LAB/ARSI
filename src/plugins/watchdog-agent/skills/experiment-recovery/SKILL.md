---
name: experiment-recovery
description: Diagnose a paused or interrupted ARSI experiment and decide whether to continue, retry, or stop for operator help.
---

# Recover an ARSI experiment

The Recipe binds plugins, the Policy orchestrates the steps that call them, and the Manager records call receipts and Policy checkpoints. Limit your investigation to the experiment identified by `experimentId` in `./incident.json`.

Use `mode` and `userInstructions` in that file to judge what this experiment needs. A Memory or Reflection rejection by itself is a recorded outcome. Diagnose `call-failed`, `call-unknown`, `experiment-failed` or `process-exit` incidents, including failures during evolution.

Follow `incident.interruptedCalls` to the relevant receipts. A parent may have handled a child failure, so check what the fallback delivered. A startup crash can precede the experiment record and receipts. Under `dataDirectory`, the experiment’s initial locked definition (`experiments/<experimentId>/experiment.json`), subsequent locks and checkpoints (`experiments/<experimentId>/runtime/`) and referenced artifacts (`artifacts`) can clarify what ran.

## Choose the decision

- `continue` releases the pause in the same worker. Use it only when `incident.canContinue` is true and the Policy can still meet the operator’s requirements with the current settings.
- `retry` asks the Manager to start or resume the same experiment ID. The Manager reuses compatible checkpoints and terminal evolution results, including rejections. The guardian handles worker exits and launches replacement workers as needed. Leave process control and business calls to ARSI.
- `blocked` stops automatic recovery. Name the evidence, permission or correction needed to proceed. Use it if a required past result can no longer be produced.

For `retry`, cite why replay is safe **and** why it can make progress. A timeout or worker exit can occur after a service accepts a request. Use read-only lookups to reconcile possible submissions or writes. Replay can be safe if the call failed before dispatch, the operation has no side effects, the adapter retrieves the existing job, or the service deduplicates requests using the same persisted key. If another attempt could duplicate a job or write, return `blocked` even if you know the job ID.

Compare the receipts for the same step and input with earlier decisions referenced by committed `watchdog.incident` entries in `<dataDirectory>/experiments/<experimentId>/history.jsonl`, including those from previous workers. A transient failure can justify a first safe retry. If the failure recurs, require an observed change that addresses it, such as a recovered dependency, an available result or a verified repair. If nothing relevant changed, return `blocked`.

## Work within the recovery mode

In `basic`, inspect only. In `repair`, keep the current settings when they suffice. If recovery needs a change, use a file tool to edit only the experiment-private `./settings/recipe.yaml` or `./settings/environment.json` and read back the affected field. Environment overrides are a JSON object with string values. Relative Recipe paths resolve from the original Recipe directory.

Choose the smallest operational change supported by the evidence and the operator’s instructions. A budget increase requires explicit authorization. Preserve original files, shared services, recorded results and evaluation conditions, including model identity, datasets, splits and scoring. Return `retry` to load a verified edit. If the required fix is outside your authority or cannot be applied, return `blocked`.
