# AHE with DSH

[Agentic Harness Engineering](https://arxiv.org/abs/2604.25850) motivates three parts of this example. The Target names editable components, training executions expose experience, and each change carries a prediction that later rounds can check. Following [Meta-Harness](https://arxiv.org/abs/2603.28052), the Proposer searches the original training records on demand. This avoids a separate model call to debug every task.

The [default WorkBuddy Recipe](recipe.yaml) uses two training tasks, one validation task and one test task. It runs two rounds after H0 with two training rollouts per candidate and selects by validation `meanReward`.

Configure Docker, the benchmark and `MODEL_NAME`, `MODEL_ENDPOINT`, `MODEL_API_KEY` and `EVALUATOR_MODEL_NAME`. From the repository root run

```sh
pnpm build
pnpm arsi doctor examples/harness/dsh-ahe/recipe.yaml
pnpm arsi run examples/harness/dsh-ahe/recipe.yaml
```

The [Target](target.yaml) and [editing contract](baseline/HARNESS_CONTRACT.md) expose the DSH prompt, skills, static memory, hooks and tools. Static memory starts empty. The Proposer checks task scores in `context/training.json`, searches training traces with `tools/trace.mjs`, and records each change, rationale and prediction in `change-manifest.json`. It can revert a previous change by ID with `tools/changes.mjs` before making a new edit.

Each evaluated candidate becomes the next starting point. A strict improvement on validation updates the best candidate. Only the best candidate runs on the test set. Follow `currentManifestRef` through `previousManifestRef` to inspect the edit history.

The default Recipe sets `reflection: false`. Custom Recipes that omit the field inherit the Policy’s enabled Reflection preset. Set `reflection: true` in the same Recipe to review each round after selection. Reflection can revise the Proposer prompt for future rounds. History and rollback work in both modes.
