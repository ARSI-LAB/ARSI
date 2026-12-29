# 用 Watchdog 恢复实验

[English](watchdog.md) | 简体中文 · [快速入门](../getting-started_zh.md)

用 CLI 或 SDK 启动实验时，Watchdog 默认开启。某一步报错、无法确认请求是否成功，或实验进程意外退出时，Watchdog 会请 Agent 查看已有结果，判断实验可以继续、值得重试，还是需要你处理。即使 Evaluator 调用成功，任务结果无效、任务不受支持或基础设施超时也会在当前调用全部结束后触发诊断。有效零分或 Agent 自身超时不会单独触发诊断。

同一 Worker 内，Reflection 连续两次执行出错或 Memory 连续两次被拒绝会触发诊断。跳过和检查点回放不计入次数。本地解析器允许 JSON 末尾多余的逗号，无需再次调用 Agent。字段重复或其他 JSON 语法错误会阻止恢复。

启用 [Memory](memory_zh.md) 后，Runtime 将事故、处理决策和重放状态记入 `WatchDogMemory`。即使历史故障完全匹配，也不向故障提示追加建议。诊断 Agent 可以主动查询获准的记录。只有 `session.writers.watchdog: true` 才允许补充笔记。仅作出重试决策不能证明已恢复。

诊断工作区的 `incident.json` 会附上中断调用和报告任务失败的调用回执摘要。可用信息包括脱敏错误预览、对应的父调用尝试，以及相关调用尝试所记录的测量状态和覆盖范围。测量文件缺失时会标记为不可用。申请实例失败时，Runtime 会查找同一次父调用中该实例的释放回执。即使释放成功，也需要单独核实外部任务能否安全重试。

## 选择恢复模式

在 Recipe 顶层设置 `watchdog`。

| Recipe 怎么写 | 实验出错后会怎样 |
| --- | --- |
| 省略，或写 `watchdog: { mode: basic }` | Agent 可以查看故障，按原设置继续或重试。适合想保留实验条件、只处理临时故障的情况。 |
| `watchdog: { mode: repair }` | Agent 还可以调整本次实验的配置或环境变量，再重试。改动写入本次实验的配置副本。 |
| `watchdog: { mode: dangerous }` | Agent 可直接修改代码、依赖和运行环境。外部改动不会自动回滚，仅限可信的隔离环境。 |
| `watchdog: false` | 关闭自动恢复，由你决定如何处理故障。 |

如果某个调用可能一直等下去，请给**这个调用**设置超时。只有它报错或超时后，Watchdog 才能处理这种卡住的情况。

## 配置参数

设置 `watchdog: { mode: repair }` 可开启修复。请先检查所选 Agent 的原生沙盒和审批策略，确认它无需交互审批就能修改本次实验的配置副本。ARSI 不会授予写权限，也不能代替用户批准请求。详见 [Agent 权限](configuration_zh.md#agent-权限)。

下面是用到全部参数的例子。假设你的 Policy 有一个名为 `agent` 的 Agent 绑定，你希望用它来排查故障，每次最多给它 10 分钟。

```yaml
watchdog:
  mode: repair
  agentRef: agent
  promptFile: ./watchdog.md
  timeoutMs: 600000
```

| 参数 | 什么时候填 | 省略时的行为 |
| --- | --- | --- |
| `mode` | 写 `watchdog` 配置块时必填，可选 `basic`、`repair` 或 `dangerous`。 | 省略整个 `watchdog` 时使用 `basic`。 |
| `agentRef` | 想指定由谁排查时，填 Policy 中的 Agent **绑定名**，如 `agent`。 | Policy 只声明了一个 Agent 时使用它。声明了多个或没有声明时，使用内置的 `agent.pi`。 |
| `promptFile` | 想给 Agent 补充要求时，填说明文件的路径。相对路径从 Recipe 所在目录算起。 | 只用内置的恢复说明。 |
| `timeoutMs` | 想调整 Agent **每次排查故障**的时限时填写，单位为毫秒，取正整数。 | 默认 30 分钟。如果所选 Agent 的任务时限更长，则沿用该时限。 |

使用上面的例子时，在 Recipe 旁创建 `watchdog.md`。可以写「评分请求在提交前超时，允许把评分服务的等待时间延长到 120 秒」。这里的 120 秒用于评分请求，YAML 里的 10 分钟用于 Agent 排查故障。如果允许增加实验预算，请在说明中明确授权并写出上限。修复应保留原来的测试集、模型和评分规则。

要让 Watchdog 在生成的插件出错时请求修复，请将 `watchdog.mode` 设为 `repair`，将 `pluginRuntime.maxRepairAttempts` 设为正整数，并授权 [Reflection](reflection_zh.md) 修改该绑定。修复成功后，Runtime 会重试失败的调用。

SDK 使用自定义插件时，通过 `pluginDirectories` 传入插件目录。如果实验依赖只在启动脚本中可用的插件、Policy 或服务，请设置 `watchdog: false`。

## 查看结果，决定是否接手

打开实验的 **Watchdog** 页面，查看故障原因和 **Agent decision**。如果 Agent 改过设置，**Changed settings** 会列出改动。重试后，**Replay progress** 会显示进展。假设实验调用评分服务时超时了。

| 页面上的决定 | 接下来会发生什么 |
| --- | --- |
| **Continue**（继续） | 实验已经通过备用方式拿到所需评分，可以直接做下一步。 |
| **Restart from checkpoint**（重试） | 确认请求还没提交，服务也已恢复。ARSI 沿用原实验 ID 续跑，复用已保存且仍可用的预测结果，重新评分。 |
| **Stop**（需要你处理） | 服务可能已经接单，重复提交会再跑一遍。自动恢复停止，请先到评分服务确认任务状态。 |

如果只有任务失败，评测结果已提交，Watchdog 可以沿用该结果继续，也可以停下来等你处理。用原 ID 续跑会保留该结果。要重新评测，请新建实验。

如果 Agent 排查失败或超时，自动恢复也会停止。对于中断的调用，解决问题并确认可以安全重试后，在原工作区用原实验 ID 续跑。下面以实验 `grading-01` 为例。

```sh
arsi run recipe.yaml --id grading-01 --resume
```

要主动停止实验和自动恢复，在运行终端按 Ctrl+C，或在同一工作区执行 `arsi cancel grading-01`。
