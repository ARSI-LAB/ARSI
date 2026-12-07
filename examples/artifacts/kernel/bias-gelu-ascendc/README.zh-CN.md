# 回放 Ascend C bias-GELU 算子的实录调用

> [English](./README.md) | 简体中文

该算子先加上广播偏置，再计算 GELU。[replay.py](replay.py) 按 Evaluator 的完整调用协议回放实录调用。运行示例需要外部算子包、录制的张量，以及能够运行该算子原有 Ascend C 编译器和启动程序的 NPU Python 环境。

1. 使用算子包中的 `common/prepare-rsi.py` 准备工作目录，指定 `operators/top2` 为算子目录，传入自己的配置，以 `baseline/input.py` 为初始候选。配置 Evaluator 的 Python 启动程序，让候选和参考实现在回放时都能读取同一份实录数据。
2. 将 `replay.py` 复制到工作目录的 `task/` 下，在 `task/task.json` 中添加 `"replay": "replay.py"`，在 Recipe 中设置 `application.config.format: ascendc`。若原始输入契约省略了 `contiguous`，用每个实录张量的 `is_contiguous()` 结果补齐。沿用原包中的 case、选择器设置、设备分配和精度容差。
3. 要复现原包的提示词，保留显式配置的 Proposer 提示词目录和 Summarizer 提示词文件。省略这两项配置时，Policy 使用内置的 `prompts-ascendc/` 及其中的 `summarize.md`。在准备好的工作目录先运行 `arsi doctor recipe.yaml`，再运行 `arsi run recipe.yaml`。

常规评测调用 `kernel_function`，汇总所有测得的设备核耗时，并按候选的热点表采集详细性能数据。独立交付评测预先准备好实录参数和输出快照。每轮计时都会还原调用方的输出缓冲区，并为每次实录调用执行 `_ascendc_impl`。正确性检查按顺序核对原输出对象的存储地址、偏移、形状和步长，再通过调用方保留的视图逐元素对照实录参考值。适配器在准备阶段检查参考张量的形状、dtype 和数值有限性。交付时将选中候选与冻结的 Ascend C 基线比较；报告原始 Triton 参考耗时时请单独列出。

在仓库根目录，使用带有 CPU 版 PyTorch 的解释器运行回放回归测试 `python3 tests/integration/recorded-ascendc-replay.py`。
