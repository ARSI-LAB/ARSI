# Rerun the batch-128 MMOE Ascend C experiment

English | [简体中文](README.zh-CN.md)

Prepare separate Embedding-Concat and ReLU Recipes from the standalone 950DT experiment. The kit keeps the recorded inputs, model, retrieval configuration, precision checks, per-call timeouts and both full-call measurements. It generates each Recipe without a top-level `budget`. The Runtime still counts operations and evaluations.

Each kernel gets three static attempts and ten metrics rounds in the reference export. The experiment Policy continues after no change, no new hypothesis or a plateau. A failed required profile can still end metrics search. Near-miss profiles use the current Policy rules. For feasible rejected candidates more than 5% slower, `maxExplorationProfiles: 10` covers every opportunity in this run (one static candidate and up to nine metrics candidates with a subsequent round).

## Build the kit

Use a checkout of this RSI revision with its pnpm dependencies installed. The previous results must contain `evidence/{embedding-concat,relu}/effective-recipe.yaml` and `evidence/common/device-mapping.json`. The recorded device name and logical index supply the hardware context for both Proposers. The third argument is a local [CANNBot Skills checkout](https://gitcode.com/cann/cannbot-skills) containing commit `2818cd2159ca0c14d4f30f70a940047862771acb`.

```sh
node examples/artifacts/kernel/mmoe-950dt/prepare-kit.mjs "$results" "$new_kit" "$cannbot_skills_checkout"
```

The kit records both revisions, exports the pinned CANNBot Skills repository and indexes its `SKILL.md` files by repository path. During diagnosis, generation and repair, the Proposer gets the `cannbot-catalog` skill. It searches the index and reads relevant skills and references on demand. The experiment goal asks the Agent to cite the repository path and connect the guidance to source or profile evidence. The Policy supplies this revision's Ascend C prompts.

## Prepare and run on the 950DT

Copy the kit to the configured container and keep the original recording paths mounted. Point `ARSI_CHECKOUT` at the built revision in `arsi-commit.txt`, or stage its `dist/`, `package.json` and target-platform production dependencies under `$new_kit/cli/`. The historical launcher must support `@python` and supply the model, Node 24, CANN and the prepared CANNBot knowledge base (`CANNBOT_KNOWLEDGE_ROOT`, platform `950`). Choose a short unused workspace path for each kernel.

```sh
export ARSI_CHECKOUT=/path/to/built/ARSI
"$new_kit/rerun.sh" --prepare-only embedding "$previous_embedding" "$new_embedding" "$runtime_sh"
"$new_kit/rerun.sh" --run-prepared embedding "$previous_embedding" "$new_embedding" "$runtime_sh"
"$new_kit/rerun.sh" relu "$previous_relu" "$new_relu" "$runtime_sh"
```

Before the first device call, the launcher runs the knowledge-query script against the 950 index and saves its response in `.rsi/cannbot-query.json`. It sets `RSI_CANNBOT_SKILLS_ROOT` to the shared `cannbot-skills` directory in the kit for RSI and its Agents. Doctor checks the configured catalog skill and writes `.rsi/rerun-doctor.json`. During search, inspect the Agent's catalog calls and proposal rationale to see which guidance it applied. From the new workspace, inspect the result and search accounting with:

```sh
node "${ARSI_CHECKOUT:-$new_kit/cli}/dist/src/entries/cli/main.js" --plugin-dir "$new_kit/plugin" show "$(cat .rsi/rerun-id)" --operator-search-usage --checkpoint
```
