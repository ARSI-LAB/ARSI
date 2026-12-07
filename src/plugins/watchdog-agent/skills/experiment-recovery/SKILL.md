---
name: experiment-recovery
description: 根据 ARSI 的调用回执、实验记录和检查点判断一次中断能否安全续跑。
---

# ARSI 实验恢复

从 `incident.json` 取得实验 ID、数据目录、模式和用户授权。从数据目录读取 `facts/experiments/<id>.json` 和 `facts/definitions/<id>.json`，确认运行的 Recipe、Policy 和当前绑定。按事件里的 `interruptedCalls` 到 `facts/calls/<callId>.json` 找调用状态，再看对应的 `experiments/<id>/calls/<callId>/`、实验日志和 `facts/watchdog/<id>.json`。日志记录的是当时看到的现象，调用回执和外部作业状态可用于确认动作是否完成。

- 上游连接中断、输出截断或 Docker 临时不可用。确认旧调用已经结束，外部没有待运行的重复任务。服务已恢复且原配置仍有效时，可以按原条件重试。
- 环境或预算持续阻塞。先找出失败绑定、缺失的环境项或耗尽的预算。在 `repair` 下只编辑本实验的私有设置。预算遵守用户给定的上限，引用改动字段时省略密钥值。
- 子进程突然退出。退出码或信号只能描述进程怎么退出。要判断 OOM，应查看系统或容器的内存记录。远程任务可能仍在执行，先核对作业 ID、结果和回执。无法确认重试是否会重复提交时，返回 `blocked`。

只需给出本次处置的证据和动作。ARSI 负责按检查点执行，之后产生的调用回执才表明故障步骤是否通过。
