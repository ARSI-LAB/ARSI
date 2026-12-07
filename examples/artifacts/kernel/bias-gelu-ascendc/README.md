# Replaying the Ascend C bias-GELU operator

> English | [Simplified Chinese](./README.zh-CN.md)

This operator adds a broadcast bias and applies GELU. [replay.py](replay.py) replays its recorded calls using the Evaluator full-call protocol. Use the external operator package, its recorded tensors and a working NPU Python environment with the operator's existing Ascend C compiler and launcher.

1. Prepare a workspace with the package's `common/prepare-rsi.py`, passing `operators/top2` as the operator and supplying your settings. Keep `baseline/input.py` as the initial candidate. Configure the evaluator's Python launcher so both the candidate and the reference can locate the same recordings throughout replay.
2. Copy `replay.py` into the workspace's `task/` directory and add `"replay": "replay.py"` to `task/task.json`. Set `application.config.format: ascendc` in the recipe. If the archived input contract omits `contiguous`, set it for each input from `is_contiguous()` on the corresponding recorded tensor. Keep the recorded case, the selector settings, the device assignment and the precision tolerances from the package.
3. To reproduce the package's prompts, retain its explicit proposer prompt directory and summarizer prompt file. Omit those two overrides to use the shipped `prompts-ascendc` directory and its `summarize.md`. Run `arsi doctor recipe.yaml`, then `arsi run recipe.yaml` in the prepared workspace.

The ordinary assessment calls `kernel_function` and reports the sum of all measured device kernels. Its candidate hotspot table drives detailed profiling. For independent delivery measurement, the adapter prepares the recorded arguments and output snapshots once. Each timed round restores the caller's outputs and calls `_ascendc_impl` for each recorded invocation. Correctness checks require the original output objects in order with their original storage addresses, offsets, shapes and strides. They compare every element through the caller’s retained views against the recorded references. The adapter checks the reference shapes, dtypes and finiteness during preparation. The final decision compares the selected candidate to the frozen Ascend C baseline. Preserve the original Triton reference timing separately when reporting results.

Run the replay regression with a CPU PyTorch interpreter from the repository root using `python3 tests/integration/recorded-ascendc-replay.py`.
