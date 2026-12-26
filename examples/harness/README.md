# Harness examples

English | [简体中文](README.zh-CN.md)

A Harness is the program that calls the model and uses tools to complete tasks. Choose a `<harness>-<policy>` directory for your program and optimization strategy. `runtime` keeps the program fixed and optimizes native resources. `source` edits only the supplied project. `joint` edits project files and separate resources in one candidate. Existing DSH policies keep their own recipe layouts.

| Harness   | Policy    | Scope     | Example                                                 | What changes and what you need                                                                                         |
| --------- | --------- | --------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Codex     | Greedy    | `runtime` | [runtime](codex-greedy/runtime/recipe.yaml)             | Create a reusable set of instructions (Skill) from an empty baseline. Sign in to Codex and set `CODEX_MODEL`.          |
| Codex     | Greedy    | `runtime` | [installed](codex-greedy/runtime/installed/recipe.yaml) | Use an isolated home with `skills/verify`, `arithmetic@local` and `agents.max_threads`. Check the IDs before applying. |
| Codex     | Greedy    | `runtime` | [plugin](codex-greedy/runtime/plugin/recipe.yaml)       | Edit one Skill in a plugin. Keep its manifest and references fixed.                                                    |
| Codex     | Greedy    | `runtime` | [SWE-bench Pro](#swe-bench-pro)                         | Optimize a Codex Skill on one Ansible task in Docker.                                                                  |
| Qwen Code | Greedy    | `runtime` | [runtime](qwencode-greedy/runtime/recipe.yaml)          | Edit the verify Skill in a copy. Pass `--home "$PWD/home"` to both Doctor and Run.                                     |
| Custom    | Greedy    | `source`  | [source](custom-greedy/source/recipe.yaml)              | Repair a Node.js arithmetic function. The worker uses your Codex CLI.                                                  |
| Custom    | Greedy    | `joint`   | [joint](custom-greedy/joint/recipe.yaml)                | Fix context selection and Skill routing together. Build the export with Node.js 24.                                    |
| DSH       | Greedy    | `joint`   | [joint](dsh-greedy/joint/recipe.yaml)                   | Improve the read tool and plugin instructions for a paged deployment log.                                              |
| DSH       | WikiSkill | `runtime` | [recipe](dsh-wikiskill/README.md)                       | Learn Skills from Terminal-Bench 4.0 tasks.                                                                            |
| DSH       | Harness²  | `runtime` | [recipe](dsh-harness2/README.md)                        | Compose and compare WorkBuddy improvements.                                                                            |
| DSH       | GEPA      | `runtime` | [recipe](dsh-gepa/README.md)                            | Evolve the Office plugin prompt.                                                                                       |
| DSH       | Gym RSI   | `runtime` | [recipe](dsh-gym-gaia/README.md)                        | Search GAIA tasks with a Gym-managed runtime.                                                                          |

## Run a Greedy example

Run the commands in the selected directory. `evaluator.yaml` defines the program, resources and tasks. `recipe.yaml` selects the policy, worker and allowed edits. Pi uses Chat Completions and reads `MODEL_NAME`, `MODEL_ENDPOINT` and `MODEL_API_KEY` from the environment by default. Codex API runs require Responses. For native login set `CODEX_MODEL`. Keep credentials outside the project.

```sh
# Check the configuration and runtime prerequisites.
arsi doctor recipe.yaml
# Start an experiment with the ID review.
arsi run recipe.yaml --id review
# Inspect the recorded result from the same workspace.
arsi show review
```

When overriding a home or executable, pass the same options to Doctor and Run. If a local runtime resolves to an unsupported wrapper, put the native binary first on `PATH` or set `runtime.path` in the evaluation file. The Greedy Policy replaces the current best candidate only when the new score is higher. Inspect the result in `.rsi/experiments/review/result/`. See [edit permissions](../../docs/users/guides/configuration.md#select-editable-resources), [replay](../../docs/users/guides/running-experiments.md#replay-a-harness-evaluation) and [standalone use](../../docs/users/guides/harness-delivery.md).

## DSH joint optimization

Point `runtime.path` in [evaluator.yaml](dsh-greedy/joint/evaluator.yaml) at a trusted DSH checkout and use the Node.js and pnpm versions it specifies. The example uses the built-in build. A custom `runtime.build` can override the steps while preserving the native CLI and SDK layout.

The task reads two pages of a deployment log to identify the failed and restored builds. The [recipe](dsh-greedy/joint/recipe.yaml) allows edits only to `read-render.ts` and `log-review/review.md`. Inspect the plugin instructions sent to the model, both `read` calls and the first response's `next_offset`. On a tie use `arsi export-harness review proposed --candidate <ref>` with `output.lastCandidateRef` to inspect the proposal. For standalone use rebuild `source/` and install the same candidate's `resources/plugins/log-review` in an isolated DSH profile.

## SWE-bench Pro

Prepare Docker and access to the SWE-bench Pro 2.0 dataset and task image. Set the three model variables above. The same endpoint must support Responses for Codex and Chat Completions for Pi. Runs incur model and container costs.

Run the commands above from [swebench-pro](codex-greedy/runtime/swebench-pro/). The [Evaluator configuration](codex-greedy/runtime/swebench-pro/evaluator.yaml) pins the Codex release and one Ansible task. The [recipe](codex-greedy/runtime/swebench-pro/recipe.yaml) disables local discovery and the watchdog, starts with no user resources and allows only Skill edits. Greedy compares the baseline and one candidate by task success rate. This single task checks the workflow. Use a separate validation set to measure gains.
