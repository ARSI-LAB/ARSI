---
name: cannbot-catalog
description: Find and read pinned CANNBot Skills and references for the target Ascend platform, operator, or measured bottleneck.
---

# CANNBot Skills catalog

Search with terms from the operator source, target platform, or profile. Refine the query if the matches are too broad.

```sh
node .agents/skills/cannbot-catalog/catalog.mjs search ascendc profiling pipeline
```

Choose a match by its repository path. Read its `SKILL.md` and the relevant references before applying its guidance.

```sh
node .agents/skills/cannbot-catalog/catalog.mjs read ops/ascendc-perf-optimize/SKILL.md
```

Use `read` for linked files, with paths relative to the repository. Use `locate` to resolve a file path when a selected skill calls for running one of its scripts. Keep the catalog unchanged and cite the skill's repository path and the evidence it informs in the proposal rationale.
