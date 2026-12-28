# Web observation and HTTP control

## Start and share the Dashboard

After each launch or resume, once the experiment ID is registered, start the Dashboard in a separate long-lived process from the same workspace as the run. Use the same trusted plugin directories, omitting `--plugin-dir` when none were used. For example, for the skill demo run:

```sh
arsi dashboard --port 4317 --plugin-dir .rsi/skill-demo/extension
```

1. Keep the default loopback binding. If a healthy Dashboard already serves this workspace and experiment, reuse it. If the port belongs to another service or workspace, leave it running and choose another free port.
2. Read the address printed by the CLI. Allow a short startup interval, then verify the UI loads and `GET /api/experiments/:id` returns the expected experiment. Compare with `arsi show <id> --summary`. Use a verified UI deep link when available, otherwise the verified Dashboard home page and the experiment ID.
3. Immediately send the clickable link and ID in the current conversation, even when the user chose final results only. Do not wait for the first round or send the JSON API URL as the Dashboard link. For a remote host, use an authorized reachable forwarded URL or explain how to access the host-local link. Never expose the service publicly by default.
4. If verification fails, check the workspace, process output and port, then retry within scope. Keep the experiment running independently. If still blocked, report the Dashboard error and provide `arsi show <id> --summary` for status. Send the link as soon as access is verified.

## Observation API

The Dashboard serves the built Web assets. For frontend development, `pnpm dev:web` also needs a backend on port 4317.

| Request                          | Meaning                                       |
| -------------------------------- | --------------------------------------------- |
| GET /api/catalog                 | Registered plugin and Policy IDs              |
| GET /api/experiments             | Experiments in this workspace                 |
| GET /api/experiments/:id         | Current record, including status and result   |
| POST /api/experiments/:id/cancel | Request cancellation of an active experiment |

With the dashboard running, start the copied example from another terminal in the same workspace and read its record:

```sh
arsi run .rsi/skill-demo/recipe.yaml --id web-demo-01 --plugin-dir .rsi/skill-demo/extension
curl -sS http://127.0.0.1:4317/api/experiments/web-demo-01
```

To resume an experiment, use the CLI with its existing ID and `--resume` as described in [CLI recovery](cli.md).

There is no `/api/v1` prefix, Recipe CRUD, launch-preview digest or pause/continue route. To cancel an active experiment, send the cancellation request, then check the experiment record for its terminal status. If the dashboard exits, restart it in the same workspace to inspect the experiment.

The observation interface reads facts and artifact previews; missing or truncated evidence remains missing/truncated. Do not infer model use, benchmark quality or cleanup from a chart alone.

## Check reported Agent usage

An experiment summary can show operations and evaluation runs without a token total. When usage is requested, inspect the authorized Dashboard traces under `/api/observation/experiments/:id`. Keep only the counters needed for the report. Do not copy prompts or tool payloads into monitoring logs.

1. Page through `GET /calls?limit=500` using `offset` and the returned `nextOffset`. Match Agent calls to their parent operations. For retries, inspect `GET /calls/:callId/attempts` and count each recorded attempt once.
2. Read `GET /calls/:callId/trace?limit=300` or the attempt-specific `GET /calls/:callId/attempts/:attemptId/trace?limit=300`. Follow `nextOffset` until null. Flag unavailable or incomplete traces and calls with no usage reports.
3. Inspect `usage.reported` events. For cumulative Codex session reports, count the latest total for each stable session usage ID once across resumed calls. Check for resets before using `values.total.totalTokens`. Never add the individual snapshots or the `last` field. For incremental Pi message reports, count `values.totalTokens` once per attempt, run, round and message usage ID. Report cache reads separately without adding them to inclusive totals.
4. Separate backends and distinguish Agent calls, sessions and messages. State which attempts are covered. Evaluator model usage, external billing and any unreported work require separate evidence.
