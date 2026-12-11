# Recover an experiment with Watchdog

English | [简体中文](watchdog_zh.md) · [Getting started](../getting-started.md)

Watchdog is on by default for CLI and SDK runs. If a step fails, its result is unknown, or the experiment exits unexpectedly, an Agent checks whether the run can continue. For example, if the grading service goes offline after predictions have been saved, ARSI can reuse those predictions and retry grading.

## May the Agent change settings?

Set `watchdog` at the top level of the Recipe.

| What you want | Recipe setting |
| --- | --- |
| Keep the current settings and continue or retry when possible | Omit `watchdog` to use the default `basic` mode |
| Let the Agent adjust this run’s configuration or environment variables before retrying | `watchdog: { mode: repair }` |
| Handle failures yourself | `watchdog: false` |

With `repair`, you can put a `watchdog.md` file beside the Recipe to say which changes you allow. For example, “If a grading request times out, you may raise its timeout to 120 seconds.” If you allow a budget increase, give an upper limit. The Agent applies repairs to this experiment’s copy of the settings.

```yaml
watchdog:
  mode: repair
  promptFile: ./watchdog.md
```

For custom SDK plugins, pass the plugin directories in `pluginDirectories`. If the experiment depends on plugins, policies, or services registered only in your startup script, set `watchdog: false`.

## What if the experiment stops?

Open the experiment’s **Watchdog** page to see what went wrong, which settings the Agent changed, and whether a retry succeeded. A `blocked` decision means you need to step in. For example, the Agent may be unable to tell whether the grading service accepted a request before it timed out. Check the job with the grading service before retrying to avoid submitting it twice.

Once you have resolved the problem, resume from the original workspace using the same experiment ID. For a run named `grading-01`, use the following command.

```sh
arsi run recipe.yaml --id grading-01 --resume
```

To stop the experiment and automatic recovery yourself, press Ctrl+C. If a call can hang without reporting an error, set a timeout on that call so Watchdog can respond when it expires.
