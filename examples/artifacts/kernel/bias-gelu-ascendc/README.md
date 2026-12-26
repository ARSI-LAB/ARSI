# Replaying the Ascend C bias-GELU operator

> English | [Simplified Chinese](./README.zh-CN.md)

This operator adds a broadcast bias and applies GELU. [replay.py](replay.py) replays its recorded calls using the full-call protocol of the evaluation plugin (Evaluator). Use the external operator package, its recorded tensors and a working NPU Python environment with the operator's existing Ascend C compiler and launcher.

1. Prepare a workspace with the package's `common/prepare-rsi.py`, passing `operators/top2` as the operator and supplying your settings. Keep `baseline/input.py` as the initial candidate. Configure the Evaluator's Python launcher so both the candidate and the reference can locate the same recordings throughout replay.
2. Copy `replay.py` into the workspace's `task/` directory and add `"replay": "replay.py"` to `task/task.json`. Set `application.config.format: ascendc` in the experiment configuration (Recipe). If the archived input contract omits `contiguous`, set it for each input from `is_contiguous()` on the corresponding recorded tensor. Keep the recorded case, the selector settings, the device assignment and the precision tolerances from the package.
3. To reproduce the package's prompts, retain its explicit proposer prompt directory and summarizer prompt file. Omit those two overrides to use the shipped `prompts-ascendc` directory and its `summarize.md`.

4. For skills-guided search, place a pinned local checkout of [CANNBot Skills](https://gitcode.com/cann/cannbot-skills) at `./cannbot-skills` in the prepared workspace. The paths below are available at commit `2818cd2159ca0c14d4f30f70a940047862771acb`. Keep each selected `SKILL.md` and its references. Merge the excerpt into the existing Recipe. The boolean `policy.config.metricsEnabled` defaults to `false`. Set it to `true` to enable search rounds guided by profiling data after static optimization.

```yaml
policy:
  config:
    metricsEnabled: true
bindings:
  proposer:
    config:
      skills:
        - ./cannbot-skills/ops/ascendc-tiling-design
        - ./cannbot-skills/ops/ascendc-performance-best-practices
        - ./cannbot-skills/community/ops/ascendc-evolution-strategies
```

The built-in prompts consult the mounted skills for compatible work splits, DMA transfers, UB allocations and pipeline choices. When another metrics round remains, the search profiles each distinct candidate that passes correctness checks, even if it is more than 5% slower than the incumbent. The next proposal can use that feedback while starting from the incumbent.

Run `arsi doctor recipe.yaml` and then `arsi run recipe.yaml` from the prepared workspace.

The ordinary assessment calls `kernel_function` and reports the total time across all measured device kernels. Detailed profiling then uses the hotspot table for that candidate. For independent delivery measurement, the adapter prepares the recorded arguments and output snapshots once. Each timed round restores the caller's outputs and calls `_ascendc_impl` for each recorded invocation. Correctness checks require the original output objects in order with their original storage addresses, offsets, shapes and strides. They compare every element through the caller's retained views against the recorded references. The adapter checks the reference shapes, dtypes and finiteness during preparation. Before timing, it also checks the storage and layout of tensor arguments and compares read-only inputs with their snapshots. For views that share storage with an output, only the recorded output region may change. The final decision compares the selected candidate to the frozen Ascend C baseline. Preserve the original Triton reference timing separately when reporting results.

To check the replay adapter separately, run the regression with a CPU PyTorch interpreter from the repository root using `python3 tests/integration/recorded-ascendc-replay.py`.
