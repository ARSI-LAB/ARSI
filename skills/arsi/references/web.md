# Web observation and HTTP control

Use the Dashboard to inspect experiment records and the HTTP API to control active runs. Start the Dashboard in the workspace that holds your CLI records.

```sh
arsi dashboard --port 4317 --plugin-dir .rsi/skill-demo/extension
```

Run the dashboard from the experiment workspace containing `.rsi/`. By default it listens on loopback and serves the built Web assets. For frontend development, `pnpm dev:web` also needs a backend on port 4317.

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

The API has no `/api/v1` prefix, launch-preview digest or pause/continue route. It does not expose operations to create, read, update or delete saved Recipes. To cancel an active experiment, send the cancellation request, then check the experiment record for its terminal status. If the dashboard exits, restart it in the same workspace to inspect the experiment.

The observation interface reads facts and artifact previews; missing or truncated evidence remains missing/truncated. Do not infer model use, benchmark quality or cleanup from a chart alone.
