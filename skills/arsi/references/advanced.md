# Memory and Reflection

For a normal experiment, follow the [Recipe rules](recipes.md#memory-and-reflection). Skip the demos unless you want to test how a model edits a candidate or how the runtime learns from a run.

- **Proposer** changes the candidate being measured.
- **Memory** records experience for later queries. Consolidation defaults to Policy completion, so a finding may first help a future experiment.
- **Reflection** can revise authorized instructions or settings for a later step in the same experiment. Codex can also revise a Policy between runs without enabling Reflection.

## Pick one demo

All four Recipes share [one Policy](../examples/evolution/evolution.yaml). It scores the baseline, asks the model to add “Check the answer” to a prompt, scores changed candidates and keeps the winner. This checks wiring with a text predicate. It cannot establish benchmark gains.

| Recipe ID | What it tests | Rounds |
| --- | --- | --- |
| `recipe.skill-model` | [Model editing only](../examples/evolution/model-recipe.yaml) | 1 |
| `recipe.skill-memory` | [Record experience](../examples/evolution/memory-recipe.yaml) for the Proposer | 2 |
| `recipe.skill-reflection` | [Revise Proposer instructions](../examples/evolution/reflection-recipe.yaml) using business calls only | 2 |
| `recipe.skill-evolution` | [Run both modules](../examples/evolution/evolution-recipe.yaml) | 2 |

Set `SKILL_DIR` as in the [quickstart](quickstart.md). Copy the minimal example and overlay the evolution files in the same fresh directory. Choose one Recipe and review the code and budget. Set `MODEL_NAME`, `MODEL_ENDPOINT` and `MODEL_API_KEY` in the launching environment. With authorization for real model calls, the combined demo runs as follows.

```sh
mkdir -p .rsi && mkdir .rsi/skill-demo && cp -R "${SKILL_DIR:?}/examples/minimal/." .rsi/skill-demo/ &&
  cp -R "${SKILL_DIR:?}/examples/evolution/." .rsi/skill-demo/
cd .rsi/skill-demo
arsi recipe inspect evolution-recipe.yaml --plugin-dir extension --plugin-dir evolution-extension
arsi doctor evolution-recipe.yaml --plugin-dir extension --plugin-dir evolution-extension --json
arsi run evolution-recipe.yaml --plugin-dir extension --plugin-dir evolution-extension --id evolution-01
arsi show evolution-01 --summary
```

## Verify the effect

Check **Reflection & Memory** and **Call history** in the [Dashboard](web.md). Include model calls from both modules in the budget. A no-change decision is valid.

- **Memory:** distinguish recording from consolidation. Verify publication, the version pinned by the next experiment, the Agent’s query and the resulting action. No findings are injected automatically. Keep held-out evidence out of learning.
- **Reflection:** check `reflection.targets` in doctor. With no tunable fields or grants, generation can be skipped. The demos explicitly authorize Proposer edits and trigger every round. Match an accepted revision to a later call’s `revisionRef`, loaded instructions, actual behavior and score. A proposal or validation receipt alone cannot show use.

For explicitly requested custom settings, start with [Memory scope under defaults.memory](../examples/evolution/evolution.yaml) or [Reflection permissions](../examples/evolution/reflection.yaml). Keep the two modules independent. If both trigger at one boundary, Memory runs first. See [TypeScript Policy editing](typescript-policy.md#online-reflection) for authorized changes to the search itself.
