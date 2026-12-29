# 架构与核心概念

[English](architecture.md) | 简体中文 · [快速入门](../getting-started_zh.md)

ARSI 用于运行改进 Agent 和 AI 基础设施的实验。搜索过程产生的 **Candidate（候选）** 代表优化对象的一个版本。**Strategy（优化策略）** 则定义如何搜索。Runtime 会记录每个候选由哪个策略版本生成和评测，便于区分对象的变化与方法的变化。

## 核心概念

| 组件                                 | 职责                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------ |
| Recipe（实验配方）                   | 选择 Application 和 Policy，绑定插件，配置预算并授权执行。                                 |
| Application（应用）                  | 初始化优化对象，检查并提交允许的修改，获取和释放执行实例。                                 |
| Policy（策略程序）                   | 在 `policy.ts` 中用普通 TypeScript 函数、分支、循环和 Promise 实现算法。                   |
| Strategy（优化策略）                 | 将 Policy 及其业务插件、绑定、资源、测试和依赖作为一个整体进行版本管理。                   |
| Runtime 与 Manager（运行时与管理器） | 管理 Cordis 实例的加载和释放，检查调用准入，扣减预算，记录事实，管理实例租约并发布检查点。 |

```mermaid
flowchart TB
  Recipe --> R[Runtime 与 Manager]
  R --> A[Application]
  A --> C[候选]
  R --> S[生效中的 Strategy]
  S --> P[TypeScript Policy]
  P --> B[业务插件]
  B -->|受管调用| R
  R --> W[Watchdog]
  R --> M[Memory]
  R --> F[Reflection]
  F -->|已检查的提案| N[待激活的 Strategy]
  N -->|在安全点激活| R
  R --> V[可选的独立验收]
```

[Recipe](../guides/configuration_zh.md) 可以用 ID 选择内置 Policy，也可以用路径选择本地策略目录。Recipe 和静态配置可继续使用 YAML。可执行的 Policy 统一使用 TypeScript。加载本地代码或启用 Reflection 前，需要显式设置 `policyExecution: { trust: strategy }`。授权覆盖后续修订，代码在实验工作进程内运行，具有该进程的主机权限。

## Contract、Schema 与 Binding

**Contract（契约）** 规定兼容插件共用的输入和输出。例如，[`contract.proposer`](../../../src/contracts/plugin-types/proposer.ts) 接收父候选、优化目标和证据引用，并返回提案。**Schema（数据结构规则）** 描述字段、类型和约束，Runtime 会根据声明的 Schema 校验实际数据。

**Binding（绑定）** 将逻辑名称连接到插件实现及其配置。[Harness² 声明](../../../src/policies/harness2/definition.yaml) 要求 `domainProposer` 遵循 `contract.proposer`，默认使用 `proposer.agent`。Recipe 可以选择满足该契约的其他实现。

Strategy 也可以在 `bindings.ts` 中直接定义本地业务插件。本地调用可以传递原生 TypeScript 值，并通过可选的 `observe` 函数提供便于检查的简明 JSON 记录。详见[编写插件](../guides/writing-plugins_zh.md)。

## Candidate、Artifact 与 Measurement

| 记录                                                                | 含义                                                         |
| ------------------------------------------------------------------- | ------------------------------------------------------------ |
| [Candidate（候选）](../../../src/contracts/models/candidate.ts)     | 优化对象的一个版本，记录内容引用、父候选和所属实验。         |
| Artifact（制品）                                                    | 不可变的已保存对象，如 JSON 文档、文件快照、日志或轨迹。     |
| [Measurement（测量）](../../../src/contracts/models/measurement.ts) | 对某个候选的评测，记录状态、覆盖范围、条件、指标和证据引用。 |

业务 Evaluator 为搜索提供反馈，可与其他业务插件一样新增、修改或替换。Recipe 还可以用锁定的 `evaluationProtocol` 配置[独立验收](../guides/configuration_zh.md#独立验收)。Runtime 管理验收评测器、任务划分和验证反馈的可见范围。验收协议可省略。策略查询接口不提供测试分数和隐藏任务。

## RuntimeContext

[TypeScript Policy](../guides/writing-policies_zh.md) 的 `run(ctx)` 接收 [Policy 上下文](../../../src/contracts/typescript-policy.ts)。策略通过 `ctx.invoke` 调用绑定，按授权读取事实、保存制品并维护 JSON 状态。注册插件的 `execute` 接收 `RuntimeContext`。例如，插件可通过 `context.readCandidate(candidateRef)` 读取候选引用对应的记录。详见[使用 RuntimeContext](../guides/writing-plugins_zh.md#使用-runtimecontext)和 [Runtime 服务接口](../../../src/contracts/runtime/services.ts)。

## Session 与恢复

**Session** 是执行和经验的归组单元。Policy 可以按任务、批次或试验划分 Session，名称允许重复。继续执行已保存的 Session 时会保留原 ID，并开始新的 **Attempt（尝试）**。可选的 **Step（步骤）** 可以嵌套，用于组织关联调用。算法轮数和停止条件由 Policy 管理，可通过 `ctx.reportProgress` 报告已完成的试验数等进度。

| 协调时机           | Reflection 可生成提案 | 保存状态 | 允许激活 |
| ------------------ | --------------------- | -------- | -------- |
| `ctx.yield()`      | 是                    | 否       | 否       |
| `ctx.checkpoint()` | 是                    | 是       | 否       |
| `ctx.safePoint()`  | 是                    | 是       | 是       |
| Session 正常结束   | 是                    | 是       | 是       |

是否生成提案取决于触发条件和可用证据。交接成功后，旧入口退出，新版本的 `run(ctx)` 从迁移后的状态开始执行。应在结束 Session 前更新搜索进度。若准备失败，当前版本继续生效。

恢复时，Runtime 用已保存的状态重新调用 `run(ctx)`。采样结果、分支和调用顺序都可能变化。`ctx.once` 会用检查点保存成功的初始化结果，发布检查点前发生中断仍可能再次执行初始化。重试前 Manager 会核对结果尚未确认的操作。回退会保留已经消耗的预算和外部文件改动。旧版 YAML 和分段式 TypeScript 实验只支持查看历史记录。

## Evidence

证据包括执行轨迹、日志、评测反馈和交付物。[证据服务](../../../src/runtime/services/facts/evidence.ts) 按授权范围提供材料。

| 视图               | 执行证据                       | 评测反馈                     |
| ------------------ | ------------------------------ | ---------------------------- |
| `training`         | 证据预算内的脱敏轨迹与文件。   | 授权的测量指标、检查和诊断。 |
| `execution`        | 脱敏执行轨迹与文件。           | 屏蔽评分和判题字段。         |
| `training-summary` | 包含轨迹片段的有界 JSON 预览。 | 授权的测量指标、检查和诊断。 |
| `delivery`         | 供交付物选择器使用的匿名预览。 | 无。                         |

Memory 和 Reflection 默认使用 `training`。需要对评判结果盲测时，设置 `evidence: { view: execution }`。底层 `context.readEvidence` 服务和 `proposer.agent` 默认使用 `execution`。

## 实验监督、经验积累与策略演化

Runtime 统一协调三个相互独立的机制。

- [Watchdog](../guides/watchdog_zh.md) 监督工作进程，诊断中断并协调恢复。
- [Memory](../guides/memory_zh.md) 为 Session 事实建立索引，可将有证据的发现发布到版本化的全局经验库。获授权的 Agent 可按需查询两层记录。
- [Reflection](../guides/reflection_zh.md) 提议改进 Policy 及其业务插件。只有显式提交已检查的草稿，才会产生待激活版本。演化范围排除 Application、独立验收机制、Watchdog、Memory 和 Reflection 自身。

可在[工作台](../guides/running-experiments_zh.md)查看激活决定、变更文件和后续调用。已提交的提案表明变更已准备好，后续带有该版本标识的调用能帮助确认新代码在哪里运行。

## 执行链路

[Harness² Policy](../../../src/policies/harness2/policy.ts) 按任务组织搜索。下图跟踪领域提案的校验、评测和选择过程，为便于阅读，省略并行的通用提案及合并过程。

```mermaid
sequenceDiagram
  autonumber
  participant Core as RSI Core
  participant App as Application
  participant Proposer
  participant Agent as Agent 后端
  participant Evaluator
  participant Selector

  Note over Core: Recipe 指定 Policy、任务<br/>和插件配置
  Core->>App: 初始化
  App-->>Core: 初始候选

  Core->>Proposer: domainProposer<br/>候选、目标和证据
  Proposer->>Core: 读取候选和授权执行记录
  Core-->>Proposer: 候选文件与执行记录
  Proposer->>Core: 使用当前项目调用 Agent
  Core->>Agent: 请求文件修改方案，接入 Memory 时附上相关发现和查询工具
  Agent->>Agent: 编辑候选副本
  Agent-->>Core: 完成任务，可附上说明
  Core-->>Proposer: 已保存的文件快照和说明
  Proposer->>Core: 提交修改（commit）
  Core->>App: commit，校验修改

  break 修改校验失败
    App-->>Core: 拒绝提交
    Core-->>Proposer: 提交失败
    Proposer-->>Core: 提案失败，结束本次调用
  end

  alt 有修改且检查通过
    App-->>Core: 新候选与差异引用
  else 没有修改
    App-->>Core: 原候选
  end
  Core-->>Proposer: 提交结果
  Proposer-->>Core: 提案结果

  Core->>Evaluator: 评测候选
  Note over App,Evaluator: Evaluator 通过 RSI Core 获取和释放运行实例
  Evaluator->>Evaluator: 执行任务，保存评测结果
  Evaluator-->>Core: 评测结果引用

  Note over Core: 各候选完成评测后
  Core->>Selector: 比较交付物
  Selector-->>Core: 选出的结果
```

对应源码见 [Proposer 契约](../../../src/contracts/plugin-types/proposer.ts)、[实现](../../../src/plugins/proposer-agent/service.ts) 和 [共享编辑配置](../../../src/plugins/shared/agent-editing/schema.ts)。
