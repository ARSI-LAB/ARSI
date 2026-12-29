# CLI and recovery

Read [quickstart](quickstart.md) for setup and runnable resources. Use the installed `arsi` CLI. Run `--help` for version compatibility.

```sh
arsi --help
arsi doctor agents --json
arsi doctor agent codex --model --json
arsi list plugins
arsi list recipes
arsi recipe schema
mkdir -p .rsi
arsi recipe export recipe.skill-search --to .rsi/skill-demo
arsi catalog --plugin-dir .rsi/skill-demo/extension
arsi recipe inspect .rsi/skill-demo/recipe.yaml --plugin-dir .rsi/skill-demo/extension
arsi doctor .rsi/skill-demo/recipe.yaml --plugin-dir .rsi/skill-demo/extension
arsi run .rsi/skill-demo/recipe.yaml --id demo-01 --plugin-dir .rsi/skill-demo/extension
arsi show demo-01 --summary
arsi measurements demo-01 --offset 0 --limit 50
arsi show demo-01
arsi list
arsi cancel demo-01
arsi run .rsi/skill-demo/recipe.yaml --id demo-01 --resume --plugin-dir .rsi/skill-demo/extension
arsi dashboard --port 4317 --plugin-dir .rsi/skill-demo/extension
```

Use `doctor agents` for registered Agents and local executable discovery before creating a Recipe. Codex supports `doctor agent codex --model [id]` for visible catalog IDs or an exact ID check. Neither check proves login, quota or inference access.

Preview the authorized source records with `arsi memory backfill <experiment-id> --dry-run`. For Reflection, use a revision ID from the list to preview and apply changes.

```sh
arsi memory backfill <experiment-id> [--config <file>] [--call <id>] [--dry-run]
arsi memory export <file> [--library <name>]
arsi memory import <file> [--library <name>] [--replace]
arsi reflection list [experiment-id]
arsi reflection show <revisionID> [--to <directory>]
arsi reflection apply <revisionID> [--to <directory>]
```

`arsi list plugins` (alias `list plugin`) returns descriptions, contract IDs, input/output/config Schemas and Policy binding slots matching the contract. Use those contracts to write the local TypeScript Policy and verify its bindings with `arsi policy check policy.ts --recipe recipe.yaml`. See [plugin selection](plugin-selection.md) for examples. Bare `arsi list` lists experiments. `arsi catalog` retains compact ID lists.

Filter catalog JSON with local tools. For example, this prints the Agent plugins and their default commands, if declared. Check the execution host yourself using the [conversation guide](conversation.md#choose-how-to-run).

```sh
arsi list plugins | node -e 'const p=JSON.parse(require("node:fs").readFileSync(0,"utf8")); for(const a of p) if(a.contract==="contract.agent") console.log(a.id,a.config_schema?.properties?.executable?.default??"no default command")'
```

`arsi list recipes` lists bundled starters with Policy input/output schemas, budgets and plugin directories. Export uses the exact ID and requires a fresh directory under an existing parent. Use the returned Recipe path and each returned plugin directory. `arsi recipe schema` describes the standard declaration. Inspect referenced plugins separately.

Use `arsi recipe inspect recipe.yaml` to load a Recipe with the installed registry. It reports resolved plugin IDs, Policy ID and digest, budgets, watchdog mode and enabled evolution modules. It omits private inputs and plugin settings. Compare local configuration files and defaults for model, route, data, parallelism and scoring. It skips diagnostic handlers and scored work. Loading extensions and packages can itself execute code. Trust them before loading.

Use `arsi policy check policy.ts` for a static check. Add `--recipe recipe.yaml` to verify selection, bindings, configuration and trust before running the experiment. Add `--cases policy-cases.yaml` with `--recipe` to [exercise trusted TS branches](typescript-policy.md#check-decision-branches) on synthetic scalar measurements.

Choose commands for the current experiment state. All commands accept repeatable `--plugin-dir`. `run` takes a Recipe **path**, not catalog ID. `--resume` requires `--id`. Data is `.rsi/` under the current working directory; inspect and retry from that same directory. `arsi run` accepts the Recipe as a positional argument. It has no `--data-dir`, `--recipe`, `--request-id`, pause, continue or detach options.

New runs and resumes use Watchdog in `basic` mode by default. Set `watchdog: false` in the Recipe to disable it. The [SDK entrypoint](programmatic.md) also supports supervised runs.

After every launch or resume, [start the Dashboard and share its verified link](web.md#start-and-share-the-dashboard). The command requires a `.rsi` directory in the current working directory, prints its address, and keeps running.

Output is JSON for ordinary commands, not a versioned CLI envelope. Exit 0 means the command returned normally; inspect the experiment's status separately. Errors return 1 and interruption returns 130. For clean machine stdout invoke the supplied binary or `node dist/src/entries/cli/main.js` in a checkout, avoiding package-manager banners.

`doctor` validates the Recipe and dispatches `rsi/doctor` to effective binding instances, including enabled Memory and Reflection modules. It prints a readable summary with failures, unchecked checks and available fixes. Use `--json` for the full report with `recipeId` and `checks`. Count emitted checks by `status` and read `reason` for failures, unchecked scope and fixes. Each binding stops execution at its first failed prerequisite or plugin check; remaining declared checks appear as `unchecked`, and other bindings continue. Exit 1 means at least one failed check. Exit 0 can include unchecked checks, including custom implementations without a handler. Registration or loading failures set `recipeId: null` in JSON. RSI uses isolated temporary storage. Evaluators can delegate to SDK download/build probes. Native Agent diagnostics can launch commands such as `codex doctor` and check network reachability. For offline preparation with native tools use static Policy and Recipe checks and defer those probes until authorized. A passing report does not establish benchmark success. `run` never requires or consumes this report.

For [scheduled checks](conversation.md#optional-progress-checks) use `arsi show <id> --summary` for observed status, usage, limits and measurement counts. Check for failed or incomplete measurements even when the run succeeded. A recorded running experiment with no fresh lock is unconfirmed. Use `arsi measurements <id>` for coverage, comparison keys and metric values. Follow nextOffset until null when reading the whole set.

The process running the experiment owns execution. Request cancellation for an active experiment, then check its terminal status and instance cleanup.

## Report from public results

If the summary omits tokens, check [reported Agent usage](web.md#check-reported-agent-usage) through the Dashboard. Report unknown usage separately.

- Read `arsi show <id> --summary` first. Use `arsi show <id>` for the full Policy output, especially if a preview is truncated. Filter out private configuration locally. Use the returned candidate and measurement references, never the last evaluation by position.
- Use `arsi measurements <id>` for comparable totals and `arsi measurements <id> --items <measurement-ref>` for item rows. Each item has an `item.id` and metrics. Follow `nextOffset` with `--offset` until null for both commands. Report missing coverage. Keep separate comparisons for development and held-out data.
- For `policy.gepa`, compare `output.baselineCandidateRef` and `output.bestCandidateRef` in the search run. If they differ, look up both in `output.candidates` by `ref` and compare their `artifactRef` values. Separate test runs can assign new candidate IDs to identical files. Trace each test back to its source artifact. For the same candidate or artifact, report test scores as repeats and describe their variation without attributing it to GEPA. If references are missing, report the uncertainty. Keep `bestAggregateScore` separate from test scores.
- For `application.harness`, export the selected copy to a fresh directory with `arsi export-harness <id> <directory>`. Confirm its candidate reference against the selection. For deterministic work, an independent recomputation on approved data can verify the report. Distinguish it from recorded measurements. If evidence is missing, say so. Never read internal files under `.rsi/experiments` to fill gaps.

## Inspect a checkpoint result

After a failed or cancelled run, inspect `arsi show <experiment-id>` in the run directory. A Policy may return `partialOutput` with the original failure status. For operator search, use its `bestCandidateRef` and `bestMeasurementRef` together. A null final measurement or decision means that step has no committed result. Pass the candidate through the caller's acceptance checks before reporting deployment or speedup. If the process stopped before publishing its terminal record, `arsi show <experiment-id> --checkpoint` projects the committed journal read-only for Policies that declared a checkpoint output.

## Resume an existing experiment

Use `--resume --id <experiment-id>` with the current Recipe from the original working directory. TS resumes the locked source and replays recorded deliveries. Preserve the original bindings and execution trust. For YAML, Runtime compares the ordered Policy step IDs, types, nesting, and required contract IDs. A compatible Recipe can replace plugin implementations, model endpoints, configuration, and code. Runtime reuses completed-step outputs and committed calls, then executes unfinished steps with the supplied configuration.

Failed, cancelled, and interrupted experiments use the same resume entrypoint. A succeeded experiment returns its existing record without executing again, as verified by `run.mjs`. Keep the persisted store and required resources. TS Policy replay stops if the outcome of a recorded operation is unknown. Investigate the operation before retrying. Other resume paths can retry calls with unknown outcomes and archive unresolved cleanup from the previous attempt.

After abrupt process death, the experiment lock may remain temporarily. The Runtime refreshes it every 10 seconds and considers it stale after 60 seconds. Confirm the previous owner has exited, allow the stale interval to pass with a small margin, then retry. A lock error before execution may leave the persisted experiment status as `running`. Inspect the error and new execution evidence.

Retry retains usage and the original start time, including downtime. Increase an exhausted budget in the Recipe when further execution is intended. Forced process termination can prevent `finally` and `dispose` from running.
