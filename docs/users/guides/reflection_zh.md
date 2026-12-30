# 使用 Reflection 演化 TypeScript Strategy

[English](reflection.md) | 简体中文 · [快速入门](../getting-started_zh.md)

Reflection 可以提议修改 [Policy](writing-policies_zh.md)、业务插件、绑定、配置、测试和依赖。业务 Evaluator 也可以修改、替换或新增。Application 负责管理优化对象。Memory、Watchdog、Reflection 自身和独立验收均在可编辑的 Strategy 之外。

## 启用 Reflection

Reflection 默认关闭。在 Recipe 中加入以下字段即可启用。

```yaml
policyExecution:
  trust: strategy
reflection: true
```

这项授权允许受信任的代码及生成的修订在实验工作进程内使用宿主权限。请在隔离环境中处理不可信代码。依赖安装器默认使用 `permissions.dependencies: locked`。放宽安装权限需要在 Recipe 中另行显式授权。详见[配置指南](configuration_zh.md)。

业务绑定可以复用启动时已授权的受管服务。Runtime 在检查、激活和恢复版本时一并核对服务地址与凭据引用。模块重新加载时必须提供已选定的实现。即使工厂返回的默认值发生变化，Runtime 也使用已保存的配置。这些检查只覆盖受管调用，原生 Node.js 访问仍拥有宿主权限。

## 配置触发时机与证据范围

在 Recipe 中使用 `reflection: { configFile: ./reflection.yaml }` 替换 Policy 预设。相对路径从声明它的文件所在目录解析。即使文件与 Strategy 位于同一目录，草稿和导出也会排除 Recipe 指定的 Memory 与 Reflection 配置文件、其中引用的本地插件资源以及 Reflection 目标文件。请单独存放业务资源。下例假设已有 `proposer` 和 `evaluator` 两个绑定。

```yaml
trigger: { on: session-completed, every: 2 }
evidence:
  view: training
  window: incremental
  includeBindings: [proposer]
  excludeSteps: [validation]
budget:
  timeoutSeconds: 300
  evidenceBytes: 65536
```

- 授权范围覆盖整个 Strategy，包括共享模块和全部业务插件。旧 Reflection 配置中的 `permissions` 字段会导致加载失败。仅在同意上述修改范围后移除该字段。证据过滤规则仍然限制 Agent 能够读取的材料。
- 无预设时，默认每正常完成三个 Session 检查一次。失败和取消的 Attempt 不计入。使用 `on: coordination` 还可在让出执行权、保存检查点和显式安全点时检查。Step 只用于归组观测记录。
- 默认的证据视图为 `training`，也可选 `training-summary` 和 `execution`。绑定与 Step 的包含和排除条件只能缩小已授权的范围，排除条件优先。需要查看更早的材料时使用 `window: cumulative`，默认值为 `incremental`。
- `goal` 可指向本地目标说明文件。`implementation.ref` 选择 Reflection 插件，默认使用 `reflection.agent`。通过 `implementation.config.agentRef` 选择使用已注册 Agent 的绑定。即使 Strategy 替换或删除该业务绑定，Reflection 仍沿用初始的 Agent 配置。示例中的局部时间和证据上限仍受实验总预算约束。

## 从证据到激活

内置 `reflection.agent` 的[提示词](../../../src/plugins/reflection-agent/prompt.md)和[默认目标](../../../src/plugins/reflection-agent/goals/generic/prompt.md)引导 Agent 追查问题根因，考虑调整搜索算法、数据流或插件。Agent 可以在工作区的 `context/runtime-api.md` 按需查阅 [Runtime API 参考](../../../src/plugins/reflection-agent/runtime-api.md)。该文件位于可编辑的 `candidate/` 目录之外，只有读取时才会把正文传给模型。自定义提示词也可以引用同一路径。

生成提案时 Policy 会等待。证据窗口为空或已有待激活提案时跳过生成。Agent 在独立副本中编辑，通过 `diffStrategy` 查看变动，用 `checkStrategy` 检查，修正诊断后重新检查。`testStrategy` 可按需运行已检查副本中的 `tests/**/*.test.ts`。只有 `submitStrategy` 能封存刚刚通过检查的草稿。检查后继续编辑需要重检。

自定义 [Reflection 插件](../../../src/contracts/plugin-types/reflection.ts) 会收到 `draftId`、单一父版本 `parentRevision`、可编辑副本的 `resourceRef`、目标、证据引用和编辑约束。插件返回 `{ status: 'edited' | 'no-change', reason: string }` 描述草稿。编辑后未成功调用 `submitStrategy`，Strategy 会维持原状。提交已落盘后，即使插件随后报错，提交仍然有效。可以分别查看失败的调用和激活决定。更新自定义插件时，将 `parentRevisionRefs` 映射替换为 `parentRevision`，用 `edited` 表示草稿已编辑，并删除返回值中的 `proposal` 字段。

`ctx.yield()` 提供生成机会。`ctx.checkpoint()` 还会保存状态。两者都不会激活提案。调用 `ctx.safePoint()` 或正常结束 Session 后，Runtime 会等待受管调用完成、保存进度并基于最新状态准备新版本。迁移失败时继续使用当前版本。切换成功时，旧入口退出，旧实例释放，新版 `run(ctx)` 从迁移后的状态开始执行。要确认修订实际生效，请核对提交之后的调用、版本标识及下游使用记录。

## 导出与手动恢复

将生效版本导出到新目录。要选择其他已封存版本，先用 `arsi reflection list search-01` 查找 `revisionID`，然后在导出命令中加上 `--revision <revision-id>`。编辑副本后执行最后两条命令。保持 Policy ID、入口位置和锁定边界不变。手动替换需要显式授予 Strategy 信任权限，且实验尚未完成。

```sh
arsi show search-01 --checkpoint
arsi reflection export search-01 --to ./review
arsi policy check ./review --trust-strategy
arsi run recipe.yaml --id search-01 --resume --replace-strategy ./review
```

Runtime 会检查替换版本并迁移保存的状态。替换成功后，基于旧版本的待激活提案失效。普通恢复会保留生效版本和待激活提案。提高预算时保留已有开销。修改目标、基线、系统绑定、验收协议或信任边界需要新建实验。历史 YAML 和旧分段 TypeScript 实验仅支持查看。恢复决策详见 [Watchdog](watchdog_zh.md)。
