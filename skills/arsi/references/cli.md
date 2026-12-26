# CLI and recovery

Read [quickstart](quickstart.md) for setup and runnable resources. Use the installed `arsi` CLI. Run `--help` for version compatibility.

```sh
arsi --help
arsi list plugins
arsi list policies
arsi catalog --plugin-dir .rsi/skill-demo/extension
arsi doctor .rsi/skill-demo/recipe.yaml --plugin-dir .rsi/skill-demo/extension
arsi run .rsi/skill-demo/recipe.yaml --id demo-01 --plugin-dir .rsi/skill-demo/extension
arsi show demo-01
arsi list
arsi cancel demo-01
arsi run .rsi/skill-demo/recipe.yaml --id demo-01 --resume --plugin-dir .rsi/skill-demo/extension
arsi dashboard --port 4317 --plugin-dir .rsi/skill-demo/extension
```

Preview pending calls with `arsi memory backfill <experiment-id> --dry-run`. To inspect changes proposed by [Reflection](advanced.md), select a revision ID from the list and preview it before applying it.

```sh
arsi memory backfill <experiment-id> [--config <file>] [--call <id>] [--dry-run]
arsi memory export <file> [--library <name>]
arsi memory import <file> [--library <name>] [--replace]
arsi reflection list [experiment-id]
arsi reflection show <revisionID> [--to <directory>]
arsi reflection apply <revisionID> [--to <directory>]
```

`arsi list plugins` (alias `list plugin`) returns descriptions, contract IDs, input/output/config Schemas and compatible binding slots in the [Policy](policies.md) that orchestrates the run. `arsi list policies` (alias `list policy`) returns descriptions, Schemas, required contracts, compatible plugins and defaults. Compatibility is structural, not proof of suitability. Bare `arsi list` lists experiments; `arsi catalog` retains compact ID lists.

Use `arsi policy check policy.ts` for a static check. Add `--recipe recipe.yaml` to verify selection, bindings, configuration and trust before running the experiment. See [TypeScript Policy authoring](typescript-policy.md).

Choose commands for the current experiment state. All commands accept repeatable `--plugin-dir`. Pass the **path** of the experiment configuration ([Recipe](recipes.md)) to `run`. A catalog ID cannot replace the path. `--resume` requires `--id`. Data is `.rsi/` under the current working directory; inspect and retry from that same directory. `arsi run` accepts the Recipe as a positional argument. It has no `--data-dir`, `--recipe`, `--request-id`, pause, continue or detach options.

New runs and resumes use Watchdog in `basic` mode by default. Set `watchdog: false` in the Recipe to disable it. The [SDK entrypoint](programmatic.md) also supports supervised runs.

Output is JSON for ordinary commands, not a versioned CLI envelope. Exit 0 means the command returned normally; inspect the experiment's status separately. Errors return 1 and interruption returns 130. `dashboard` requires a `.rsi` directory in the current working directory, prints its address, and keeps running. For clean machine stdout invoke the supplied binary or `node dist/src/entries/cli/main.js` in a checkout, avoiding package-manager banners.

`doctor` validates the Recipe and dispatches `rsi/doctor` to effective binding instances, including enabled Memory and Reflection modules. It prints a readable summary with failures, unchecked checks and available fixes. Use `--json` for the full report with `recipeId` and `checks`. Count emitted checks by `status` and read `reason` for failures, unchecked scope and fixes. Each binding stops execution at its first failed prerequisite or plugin check; remaining declared checks appear as `unchecked`, and other bindings continue. Exit 1 means at least one failed check. Exit 0 can include unchecked checks, including custom implementations without a handler. Registration or loading failures set `recipeId: null` in JSON. RSI uses isolated temporary storage, and Evaluators delegate to the full SDK doctor and its native download/build probes and time limits. Doctor does not execute Agents, request model inference or record optimization experiments. A passing report does not establish benchmark success. `run` never requires or consumes this report.

The process running the experiment owns execution. Request cancellation for an active experiment, then check its terminal status and instance cleanup.

## Inspect a checkpoint result

After a failed or cancelled run, inspect `arsi show <experiment-id>` in the run directory. A Policy may return `partialOutput` with the original failure status. For operator search, use its `bestCandidateRef` and `bestMeasurementRef` together. A null final measurement or decision means that step has no committed result. Pass the candidate through the caller's acceptance checks before reporting deployment or speedup. If the process stopped before publishing its terminal record, `arsi show <experiment-id> --checkpoint` projects the committed journal read-only for Policies that declared a checkpoint output.

## Resume an existing experiment

Use `--resume --id <experiment-id>` with the current Recipe from the original working directory. TS resumes the locked source and replays recorded deliveries. Preserve the original bindings and execution trust. For YAML, Runtime compares the ordered Policy step IDs, types, nesting, and required contract IDs. A compatible Recipe can replace plugin implementations, model endpoints, configuration, and code. Runtime reuses completed-step outputs and committed calls, then executes unfinished steps with the supplied configuration.

Failed, cancelled, and interrupted experiments use the same resume entrypoint. A succeeded experiment returns its existing record without executing again, as verified by `run.mjs`. Keep the persisted store and required resources. TS Policy replay stops if the outcome of a recorded operation is unknown. Investigate the operation before retrying. Other resume paths can retry calls with unknown outcomes and archive unresolved cleanup from the previous attempt.

After abrupt process death, the experiment lock may remain temporarily. The Runtime refreshes it every 10 seconds and considers it stale after 60 seconds. Confirm the previous owner has exited, allow the stale interval to pass with a small margin, then retry. A lock error before execution may leave the persisted experiment status as `running`. Inspect the error and new execution evidence.

Retry retains usage and the original start time, including downtime. Increase an exhausted budget in the Recipe when further execution is intended. Forced process termination can prevent `finally` and `dispose` from running.
