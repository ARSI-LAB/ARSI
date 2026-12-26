# 回放 Ascend C bias-GELU 算子的实录调用

> [English](./README.md) | 简体中文

该算子先加上广播偏置，再计算 GELU。[replay.py](replay.py) 按评测插件（Evaluator）的完整调用协议回放实录调用。运行示例需要外部算子包、录制的张量，以及能够运行该算子原有 Ascend C 编译器和启动程序的 NPU Python 环境。

1. 使用算子包中的 `common/prepare-rsi.py` 准备工作目录，指定 `operators/top2` 为算子目录，传入自己的配置，以 `baseline/input.py` 为初始候选。配置 Evaluator 的 Python 启动程序，让候选和参考实现在回放时都能读取同一份实录数据。
2. 将 `replay.py` 复制到工作目录的 `task/` 下，在 `task/task.json` 中添加 `"replay": "replay.py"`，在实验配置（Recipe）中设置 `application.config.format: ascendc`。若原始输入契约省略了 `contiguous`，用每个实录张量的 `is_contiguous()` 结果补齐。沿用原包中的 case、选择器设置、设备分配和精度容差。
3. 要复现原包的提示词，保留显式配置的 Proposer 提示词目录和 Summarizer 提示词文件。省略这两项配置时，Policy 使用内置的 `prompts-ascendc/` 及其中的 `summarize.md`。

4. 要使用技能指导搜索，将固定版本的 [CANNBot Skills](https://gitcode.com/cann/cannbot-skills) 本地检出放在准备好的工作目录下的 `./cannbot-skills`。提交 `2818cd2159ca0c14d4f30f70a940047862771acb` 可使用下面的路径。保留所选技能的 `SKILL.md` 和参考文件，将片段合并到现有 Recipe。布尔字段 `policy.config.metricsEnabled` 默认为 `false`，设为 `true` 后会在静态优化结束后启用由性能采样数据指导的搜索轮次。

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

内置提示词会查阅已加载的技能，为工作划分、DMA 搬运、UB 分配和流水线选择提供参考。如果还有下一轮指标搜索，策略会为每个通过正确性校验的不同候选采集性能数据，即使它比当前最优慢超过 5%。下一轮提案仍从当前最优版本出发，并可参考这些采样结果。

在准备好的工作目录依次运行 `arsi doctor recipe.yaml` 和 `arsi run recipe.yaml`。

常规评测调用 `kernel_function`，汇总所有测得的设备核耗时，随后根据该候选的热点表采集详细性能数据。独立交付评测预先准备好实录参数和输出快照。每轮计时都会还原调用方的输出缓冲区，并为每次实录调用执行 `_ascendc_impl`。正确性检查按顺序核对原输出对象的存储地址、偏移、形状和步长，再通过调用方保留的视图逐元素对照实录参考值。适配器在准备阶段检查参考张量的形状、dtype 和数值有限性。计时前还会检查张量参数的存储和布局，并对照快照校验只读输入。输入视图与输出共享存储时，只允许修改实录输出覆盖的区域。交付时将选中候选与冻结的 Ascend C 基线比较；报告原始 Triton 参考耗时时请单独列出。

如需单独检查回放适配器，请在仓库根目录使用带有 CPU 版 PyTorch 的解释器运行回放回归测试 `python3 tests/integration/recorded-ascendc-replay.py`。
