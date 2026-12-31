# Rerun the batch-128 MMOE Ascend C experiment

English | [简体中文](README.zh-CN.md)

Prepare separate Embedding-Concat and ReLU Recipes from a standalone Ascend C experiment. The kit keeps the recorded inputs, model, retrieval configuration, precision checks, evaluation timeouts and both full-call measurements. Each generated Recipe omits the top-level `budget` and the OpenCode Agent's `timeoutMs`. The Runtime still counts operations and evaluations.

The kit uses the built-in TypeScript `policy.operator-search` with `fixedMetricsRounds: true`. Each kernel gets three static attempts and ten metrics rounds in the reference export. The experiment Policy continues after no change, no new hypothesis or a plateau. A failed required profile can still end metrics search. The policy can profile one correct but rejected static candidate that is more than 5% slower than the incumbent. It also profiles each distinct, correct candidate rejected in the first nine metrics rounds so the next proposal can use the results.

## Build the kit

Use a checkout of this RSI revision with its pnpm dependencies installed. The previous results must contain `evidence/{embedding-concat,relu}/effective-recipe.yaml` and `evidence/common/device-mapping.json`. The recorded device name and logical index supply the hardware context for both Proposers. The third argument is a local [CANNBot Skills checkout](https://gitcode.com/cann/cannbot-skills). The default revision is `2818cd2159ca0c14d4f30f70a940047862771acb`. Set `CANNBOT_SKILLS_REVISION` when building the kit to select another revision from that checkout.

From this example's source directory, run:

```sh
node ./prepare-kit.mjs "$results" "$new_kit" "$cannbot_skills_checkout"
```

The kit records both revisions, exports the pinned CANNBot Skills repository and indexes its `SKILL.md` files by repository path. During diagnosis, generation and repair, the Proposer gets the `cannbot-catalog` skill. It searches the index and reads relevant skills and references on demand. The experiment goal asks the Agent to cite the repository path and connect the guidance to source or profile evidence. The Policy supplies this revision's Ascend C prompts.

## Prepare and run on the target host

Copy the kit to the target container and keep the original recording paths mounted. Point `ARSI_CHECKOUT` at the built revision in `arsi-commit.txt`, or stage its `dist/`, `package.json` and target-platform production dependencies under `$new_kit/cli/`.

The launcher defaults to the bundled [runtime.example.sh](runtime.example.sh). Put machine-specific settings in a local Bash file and set `MMOE_RUNTIME_ENV` to its absolute path. For example, save these settings as `/path/to/mmoe-env.sh` and replace the paths with the ones on the target host.

```bash
source /path/to/cann/set_env.sh
export PATH="/path/to/node24/bin:$PATH"
export OPENCODE_CONFIG=/path/to/opencode.json
export CANNBOT_KNOWLEDGE_ROOT=/path/to/cannbot-knowledge
export MMOE_PYTHON=/path/to/python-env/bin/python
```

For device-specific knowledge queries, use a target platform ID from the knowledge registry. If the platform ID is available, set `CANNBOT_KNOWLEDGE_PLATFORM` in the local environment file.

Before preparing either workspace, review the generated `embedding.recipe.yaml` and `relu.recipe.yaml`. Update any host-specific paths for the OpenCode executable, embedding interpreter and model resources, evaluator Python, and `profiling.msprofBin` in both recipes as needed. The evaluator device and profiling device name should describe the target hardware. Use the same `MMOE_DEVICE_LOCK` path for launches that share an NPU. The default is `.rsi/serial.lock` under the parent of the runtime script's directory.

To use relaxed deadlines, set both `modelRequestTimeoutMs` values and `bindings.proposer.config.embedding.timeoutMs` to `0`. The SDK requires positive timeouts for the evaluator's `benchmark.config.timeoutSeconds`, `benchmark.config.profiling.attemptTimeoutSeconds`, and `run.timeoutSeconds`. To use about 24.9 days, set all three to `2147483` seconds.

```sh
export ARSI_CHECKOUT=/path/to/built/ARSI
export MMOE_RUNTIME_ENV=/path/to/mmoe-env.sh
export MMOE_DEVICE_LOCK=/path/to/experiment-state/npu0.lock
"$new_kit/rerun.sh" --prepare-only embedding "$previous_embedding" "$new_embedding"
"$new_kit/rerun.sh" --run-prepared embedding "$previous_embedding" "$new_embedding"
"$new_kit/rerun.sh" relu "$previous_relu" "$new_relu"
```

Choose a short, unused workspace path for each kernel. To reuse a site launcher, pass its path as the optional last argument. It must supply the same environment and support `@python`.

Before the first device call, the launcher runs `knowledge_query.py discover --json` and saves the knowledge coverage in `.rsi/cannbot-query.json`. It sets `RSI_CANNBOT_SKILLS_ROOT` to the shared `cannbot-skills` directory in the kit for RSI and its Agents. Doctor checks the configured catalog skill and writes `.rsi/rerun-doctor.json`. During search, inspect the Agent's catalog calls and proposal rationale to see which guidance it applied. From the new workspace, use `show` to inspect the result. Run the separate analysis script to print the search usage report from the same local records.

```sh
id=$(cat .rsi/rerun-id)
entries="${ARSI_CHECKOUT:-$new_kit/cli}/dist/src/entries"
"$new_kit/runtime.example.sh" node "$entries/cli/main.js" --plugin-dir "$new_kit/plugin" show "$id" --checkpoint
"$new_kit/runtime.example.sh" node "$entries/operator-search-usage.js" "$id"
```
