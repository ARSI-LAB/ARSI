# Watchdog 使用指南

[English](watchdog.md) | 简体中文 · [快速入门](../getting-started_zh.md)

CLI 和 SDK 都可以启动 Watchdog。使用默认运行服务时，`arsi run` 和通过 `createRuntime({ pluginDirectories })` 启动的 `manager.run()` 都默认启用守护。实验遇到异常时，Watchdog 会请 Agent 查看调用回执和检查点，判断实验能否继续、是否需要重试，或是否需要你介入。

## 选择恢复模式

两个入口都读取 Recipe 顶层的 `watchdog`。工作进程会从磁盘重新加载内置插件和扩展。SDK 使用自定义插件时，通过 `pluginDirectories` 传入插件目录。如果实验依赖只在启动进程里注册的插件或 Policy，请设置 `watchdog: false`，让实验在该进程内运行。

如果 SDK 启动时传入了自己的注册表、上下文或存储服务，省略 `watchdog` 会在启动进程内运行。此时显式设置 `basic` 或 `repair` 会报配置错误。

| Recipe 设置 | Watchdog 可以做什么 |
| --- | --- |
| 省略，或写 `watchdog: { mode: basic }` | 诊断故障，决定继续运行、按当前设置重试或停止。 |
| `watchdog: { mode: repair }` | 还允许 Agent 在重试前修改本次实验专用的 Recipe 副本和环境变量。 |
| `watchdog: false` | 关闭自动诊断与恢复。 |

## 哪些情况会触发诊断

- 插件调用失败（`rsi/call-failed`）或结果未知（`rsi/call-unknown`），即使调用方已经处理了这个错误，也会触发诊断。
- 实验失败，例如耗尽实验预算。
- 实验工作进程意外退出。守护进程会记录退出码或信号，并可启动新的工作进程诊断这次中断。

Memory 或 Reflection 拒绝一次更新时，ARSI 会记录原因并继续实验。如果更新期间的插件调用报错或结果未知，Watchdog 仍会收到相应的调用事件。

实验仍在运行时，Watchdog 会暂停新的独立任务，等正在执行的工作走完已有的回退流程，再进行诊断。相关的几个错误可能合并为一条记录。如果调用可能卡住却不报错，请给调用本身设置超时。

## 理解恢复决定

假设预测结果已经保存，随后调用评分服务失败。接下来怎么处理，取决于调用回执里记录了什么。

| 决定 | 适用情况 |
| --- | --- |
| `continue`（继续） | Policy 的回退流程已经取得所需评分。暂停的工作进程可以沿用当前设置继续运行。 |
| `retry`（重试） | 请求在提交前失败，评分服务也已恢复。ARSI 沿用实验 ID 启动新的工作进程，从检查点续跑。已写入检查点的预测结果可直接用于评分。 |
| `blocked`（停止） | 服务可能已接单，Agent 无法核实结果，也无法排除重复提交。此时停止恢复，由你核查外部任务。如果重试后仍遇到相同故障，也没有证据表明再试会成功，Agent 同样应当停止。 |

在工作台中打开该实验的 **Watchdog** 页面。**Agent decision** 显示决定和理由，**Changed settings** 列出改过的字段。重试后查看 **Replay progress**，可以确认先前中断的调用是否成功、实验是否完成，或进展是否仍待确认。

## 停止或手动恢复实验

在运行 CLI 的终端按 Ctrl+C，或在同一工作区执行 `arsi cancel <experiment-id>`，可以停止实验及其自动恢复。实验正常结束时，守护也随之结束。如果 Agent 返回 `blocked`，或诊断本身失败、超时，自动恢复也会停止。

处理故障并确认重试安全后，在原工作区执行 `arsi run recipe.yaml --id <experiment-id> --resume`。检查点的兼容条件见[取消与恢复](running-experiments_zh.md#取消与恢复)。

## 可选配置与修复权限

需要给 Agent 补充修复说明时，在 Recipe 中加入以下配置，并在旁边创建 `watchdog.md`。例如可以写「如果评分请求在提交前超时，允许将请求超时调高到 120 秒。实验总预算保持不变。」

```yaml
watchdog:
  mode: repair
  promptFile: ./watchdog.md
```

| 字段 | 用法 |
| --- | --- |
| `mode` | 将 `watchdog` 写成对象时必填，可选 `basic` 或 `repair`。 |
| `agentRef` | 指定 Policy 声明的一个 `contract.agent` 绑定名。省略时优先使用 Policy 唯一的 Agent 绑定。没有或有多个 Agent 绑定时，使用内置的 `agent.pi`。 |
| `promptFile` | 补充说明文件的路径，相对于 Recipe 解析。省略时只使用内置恢复说明。 |
| `timeoutMs` | 单次诊断的时限，单位为毫秒，取正整数。默认给诊断 30 分钟。如果所选 Agent 的任务时限更长，则沿用该时限。可显式设置此字段来缩短或延长诊断时间。请求和实验的时限见[限制与预算](configuration_zh.md#限制与预算)。 |

在 `repair` 模式下，Agent 可以按授权修改私有的 `settings/recipe.yaml` 和 `settings/environment.json`，重试时经校验后生效。Codex 在诊断目录默认使用 `workspace-write`，显式设置的 Agent 绑定沙箱权限优先。

在修复说明中写明允许修改的字段，以及允许增加多少预算。这些授权由 Agent 按说明执行。ARSI 校验配置和检查点的兼容性。内置说明把框架代码、原项目文件、数据集、模型、评分规则和已有结果排除在修复范围之外。
