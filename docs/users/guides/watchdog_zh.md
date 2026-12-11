# 用 Watchdog 恢复实验

[English](watchdog.md) | 简体中文 · [快速入门](../getting-started_zh.md)

用 CLI 或 SDK 启动实验时，Watchdog 默认开启。某一步报错、请求结果无法确认，或实验意外退出时，它会请 Agent 判断能否继续。比如评分服务短暂掉线，如果预测结果已经保存，恢复后可以直接重试评分。

## 要让 Agent 改设置吗？

在 Recipe 顶层设置 `watchdog`。

| 你希望怎么处理 | Recipe 写法 |
| --- | --- |
| 保留原设置，能继续就继续，需要时重试 | 省略 `watchdog`，默认是 `basic` |
| 允许 Agent 调整本次实验的配置或环境变量，再重试 | `watchdog: { mode: repair }` |
| 出错时自己处理 | `watchdog: false` |

用 `repair` 时，可以在 Recipe 旁边放一份 `watchdog.md`，写明允许改什么。例如可以写「评分请求超时，可以把等待时间延长到 120 秒」。如果允许增加实验预算，写明上限。Agent 把修复写进本次实验使用的配置副本。

```yaml
watchdog:
  mode: repair
  promptFile: ./watchdog.md
```

SDK 使用自定义插件时，用 `pluginDirectories` 指定插件目录。如果插件、Policy 或服务只在启动脚本里注册，请设置 `watchdog: false`。

## 实验停下了怎么办？

打开实验的 **Watchdog** 页面，可以看到出错原因、Agent 改过的设置和重试结果。看到 `blocked` 表示需要你处理。例如，评分请求超时了，Agent 查不到服务是否已经接单。这时先去评分服务查看任务，避免重复提交。

处理好问题后，在原工作区用原实验 ID 续跑。假设这次的 ID 是 `grading-01`。

```sh
arsi run recipe.yaml --id grading-01 --resume
```

要主动停止实验和自动恢复，按 Ctrl+C。遇到一直等待、也没有报错的调用，请给该调用设置超时，Watchdog 才能在超时后介入。
