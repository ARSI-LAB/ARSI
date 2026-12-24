# Reflection 使用指南

[English](reflection.md) | 简体中文 · [快速入门](../getting-started_zh.md)

Reflection 可单独调整插件配置参数、修订资源文件，或在同一修订里同时完成两项修改。Runtime 校验提案并用新配置创建插件实例。后续调用会记录实际使用的修订版本。

## 在 Policy 和 Recipe 中启用或覆盖 Reflection

Reflection 默认**关闭**，由 Recipe 显式开启。Memory 有独立开关。省略 `reflection` 或设为 `false` 时，不调用反思插件，也不生成反思记录。

- 设置 `reflection: true` 即可调整插件可调配置。若 Policy 提供预设，将沿用其中的触发规则、证据过滤、标量限制和预算。预设不能授权编辑文件。
- 设置 `reflection: { configFile: ./reflection.yaml }` 使用相对于 Recipe 的完整配置文件。该文件替换预设，请保留需要的证据过滤、限制和触发规则。

### 内置 Policy 默认配置

下列预设仅在开启后生效，均不授权编辑提示词或 Skills。部分示例 Recipe 通过自带配置文件显式开放资源。

| Policy | 预设 |
| --- | --- |
| `policy.wikiskill` | 训练证据排除 `baseline`、`baseline_score`、`validate` 和 `test`。 |
| `policy.gym-rsi` | 训练证据排除 `baseline`、`baseline_score`、`validate` 和 `promotion`。 |
| `policy.harness2` | 每个任务结束后使用执行证据，超时为 3600 秒。 |
| `policy.gepa` | 仅使用 `proposal` 和 `proposal_evaluation` 的训练证据。 |
| `policy.operator-search` | 从指标优化第 2 轮起，在 `before_metrics_proposal` 后使用累计训练证据。可调整 `historyWindow`（非负整数）和 `embedding.similarityThreshold`（0 至 1）。 |
| `policy.parameter-agent`、`policy.parameter-grid`、`policy.parameter-optuna` | 使用 Runtime 默认值，包括 `loop` 和训练证据。 |

## 配置文件字段说明

省略 `targets` 时只开放标记为 `x-rsi-tunable: true` 的配置。仅配置触发器、证据过滤或预算时也遵守该规则。显式指定 `targets` 会替换默认范围。若希望在授权资源时保留默认可调配置，可加入 `config: '*'`。文件内路径相对于配置文件所在目录解析。详见[运行时演进 Schema](../../../src/contracts/runtime-evolution.ts)。

下例只允许修改修复插件的一个可调数组，每第 3 次进入修复步骤前触发。修订通过后，这一次修复就使用新实例。

```yaml
trigger: { on: before-step, step: repair, every: 3 }
targets:
  config:
    repairer: [/rules/enabled]
```

以下 Harness² 风格的配置授权两个 Proposer 各自的本地资源：

```yaml
trigger: { on: loop, every: 2 }
evidence: { view: execution }
targets:
  include:
    invariantProposer: '*'
    domainProposer: '*'
budget: { timeoutSeconds: 3600 }
```

### 顶层字段

| 字段 | 必填 | 类型 / 取值 | 默认值 | 用途 |
| --- | --- | --- | --- | --- |
| `targets` | 否 | 对象 | 插件可调配置 | 显式授权清单不能为空。 |
| `trigger` | 否 | 对象 | `{ on: 'loop', every: 1 }` | 触发 Reflection 的串行 Policy 边界与频次。 |
| `evidence` | 否 | 对象 | `{ view: 'training' }` | 证据视图及每次反思窗口的绑定/步骤过滤条件。 |
| `goal` | 否 | 非空路径字符串 | 内置 [`reflection-agent/goals/generic/prompt.md`](../../../src/plugins/reflection-agent/goals/generic/prompt.md) | UTF-8 非空文本文件，说明 Reflection 应改进什么问题。 |
| `implementation` | 否 | 对象 | `reflection.agent`（`contract.reflection`） | 选择并配置负责生成修订提案的插件实现。 |
| `budget` | 否 | 对象 | `{}`（不额外限制） | 单次 Reflection 调用的资源上限（`timeoutSeconds`、`evidenceBytes`）。 |

### `targets` 字段

| 字段 | 必填 | 可选值 | 行为 |
| --- | --- | --- | --- |
| `targets.include` | 编辑文件时必填 | 非空的 `<绑定名>: '*' \| ['*'] \| string[]` 映射 | 授权修改已配置的本地 `x-rsi-path` 资源。 |
| `targets.exclude` | 否 | 与 `include` 选择器相同的映射 | 排除指定资源字段。用 `'*'` 或 `['*']` 排除整个绑定时，不能同时授权该绑定的参数。 |
| `targets.config` | 否 | `'*'` 或绑定名到非空 JSON 指针列表的映射 | 允许修改可调标量、对象或数组。指针不能彼此重叠，也不能与 `parameters` 重叠。 |
| `targets.parameters` | 否 | 绑定名到 JSON 指针和 JSON Schema 约束的映射 | 限制已配置的可调标量。 |
| `targets.policy` | 否 | `true` | 在 `policy/flow.json` 修改步骤和最终输出。Policy ID、契约、依赖和绑定集合保持不变。 |
| `targets.state` | 否 | `true` | 在 `policy/state.json` 增加字段声明和初始化规则。修改写入步骤还需要 `policy` 权限。 |
| `targets.triggers` | 否 | 由 `reflection` 或 `memory` 组成的非空列表 | 在 `policy/triggers.json` 修改列出的已启用模块的规则。 |

单个绑定的字段选择语法：

- `'*'` 或 `['*']`：选择该绑定已配置的全部本地 `x-rsi-path` 资源。对 `proposer.agent` 而言，涵盖主提示词 `prompt`、`messageTemplates`、`skills` 目录和 `subagents` 中的角色提示词。通配符会自动跳过远程 URL；若未匹配到任何本地路径，校验会报错。
- `[字段, ...]`（非空、无重复的字段名或以 `/` 开头的 JSON Pointer 列表，不能包含 `'*'`）：将权限缩小到具体 `x-rsi-path` 字段，例如 `proposer: [prompt]`、`proposer: [promptsDirectory]`、`summarizer: [promptFile]` 或 `proposer: ['/subagents/0/prompt']`。填写集合字段名（如 `skills` 或 `subagents`）会匹配其下全部已配置的 `x-rsi-path` 条目。显式列出未在插件 `configSchema` 中声明、未配置或指向远程 URL 的字段会在加载时报错。
- 通过 `include` 选择的资源必须是普通本地文件或目录，不能是符号链接。

**共享与嵌套资源。** 两个选中的字段引用同一文件时，Reflection 只编辑一份副本。选中的目录也覆盖其内部被选中的文件。如果通过符号链接访问项目，共享资源的字段应使用同一条项目路径。例如，提案器使用 `prompts/`，总结器使用 `prompts/summarize.md`。修改该文件会重新加载两个绑定，修改目录中的其他文件只会重新加载提案器。每次通过校验的更新只为实验生成一个联合修订版本，涵盖全部受影响的绑定。

**独立调参。** 假设自定义绑定 `sampler` 已将以下三个字段标记为可调。这个配置允许修改布尔开关、选择模式和调整嵌套的数值参数，无需授权任何文件。初始值必须满足插件和 Reflection 两边的约束。

```yaml
targets:
  parameters:
    sampler:
      /enabled: {}
      /mode: { enum: [fast, precise] }
      /sampling/temperature: { minimum: 0, maximum: 1 }
```

`{}` 沿用插件约束。可以用 `type`、`enum`、`const`、`minimum`、`maximum`、`exclusiveMinimum`、`exclusiveMaximum`、`multipleOf`、`minLength`、`maxLength` 和 `pattern` 进一步限制可选值。数值上下限不能超出插件声明的范围。参数可以是已配置的标量，包括数组中的单个标量。不能整体替换对象或数组，也不能通过参数修改资源路径或绑定引用。

**联合修改。** 以下算子搜索配置允许在同一修订中修改提示词目录和参数。

```yaml
targets:
  include: { proposer: [promptsDirectory] }
  parameters:
    proposer:
      /historyWindow: { minimum: 0, maximum: 20 }
      /embedding/similarityThreshold: { minimum: 0.4, maximum: 0.9 }
```

Agent 在 `candidate/parameters/<绑定名>.json` 中修改对应的 JSON 指针。通过 `config` 授权的可选字段可以增删。Runtime 校验完整插件配置和 Policy 声明的绑定 Schema。资源路径、绑定引用、凭据、环境和预算始终受保护。

### 在运行中修订 Policy

在 Recipe 指定的文件中授权联合修订。下例允许修改流程、扩展 State、更新修复提示词和规则列表，以及修改 Reflection 的触发规则。

```yaml
trigger: { on: after-step, step: propose, every: 3 }
targets:
  config:
    repairer: [/rules/enabled]
  include:
    repairer: [prompt]
  policy: true
  state: true
  triggers: [reflection]
```

编辑器从只读的 `policy/inspect.json` 查看活动作用域、依赖、授权和历史版本引用。每个 `boundary` 分隔标记都要留在原来的步骤块中。要在本次执行新增的步骤，将其放在标记右侧。放在左侧的新增步骤等下次进入时执行。已完成的步骤即使从定义中移除也保留提交结果。新增检查不能依赖本次跳过的回顾，即使只有可选分支读取该结果。活动容器、已选分支和触发、证据过滤目标都须保持有效。

Runtime 在提交完整修订前校验最终草稿并准备受影响的插件。自定义 Reflection 插件收到 `draftId` 时须在提案中原样返回，标识父版本、执行边界、授权和证据。发生变化的触发规则从下个边界重新计数。未变规则保留原计数。

内置编辑器仅获配置授权时也支持回滚。若收到 `policy/restore.json`，编辑器可将 `revisionRef` 设为清单中的祖先版本，不作其他修改，以请求整体回滚。无法唯一确定接续位置时 Runtime 拒绝回滚。已提交的工作、用量、Memory 和最新 State 都保留。活动 Policy 只看到自己声明的字段，重新启用字段后恢复它的值。续跑使用原始 Policy、绑定和已提交的切换记录。仅写回文件无法复现流程、State 或触发规则的修改。

编辑策略草稿时，内置 Reflection Agent 提供三个只读工具，均以 `{}` 调用。`policy_inspect` 列出执行位置、待执行步骤、可用的输出名和授权，`policy_validate` 校验当前草稿，`policy_diff` 预览变更声明、文件、受影响的绑定、新字段和各层后续步骤。预览不会激活修订。Runtime 提交前会再次校验最终捕获的草稿。

续跑时，本地存储从实验历史重建已提交的检查点和激活记录，并核对具体调用尝试和制品。Runtime 可从已提交的快照重建缺失的修订目录。发现意外改动时停止恢复。如果大体积 State 写入的两份副本均丢失，Runtime 会从较早的进度重新计算该纯步骤，核对原始摘要后才能继续，并在历史中记录 `checkpoint.recovered`。缺少必要回执或业务调用结果未知时，先停止恢复，等待核对。已发生的调用和用量继续保留。部分输出使用当前版本的 State 视图，包含已初始化的新字段，排除回滚后隐藏的字段。

### `trigger` 字段

| 字段 | 必填 | 可选值 | 默认值 | 行为 |
| --- | --- | --- | --- | --- |
| `trigger.on` | 否 | `loop` \| `before-step` \| `after-step` | `loop` | `loop` 跨顶层循环累计完成的轮次，包括以 `break` 或 `continue` 结束的轮次。若未声明顶层循环，在最终输出求值前匹配一次。已声明但执行零轮时不匹配。步骤触发分别在输入求值前和结果提交后执行。 |
| `trigger.every` | 否 | `>= 1` 的整数 | `1` | 每匹配 *N* 次边界执行一次（如 `every: 2` 在第 2、4、6 等次匹配时执行）。 |
| `trigger.step` | 条件必填 | 非空步骤 ID 字符串 | 无 | `before-step` 和 `after-step` 必填，`loop` 禁止填写。必须唯一定位一个串行步骤。并行 `foreach` 只能监听整体。 |

Memory 和 Reflection 在同一边界同时命中时，先执行 Memory。

### `evidence` 字段

| 字段 | 必填 | 可选值 | 默认值 | 行为 |
| --- | --- | --- | --- | --- |
| `evidence.view` | 否 | `'training'` \| `'execution'` \| `'training-summary'` | `'training'` | `training`：同时提供 `context/evolution/training-summary.json` 中已授权的评分反馈、脱敏执行文件、调用记录、符合条件的子 Agent 诊断与工作区，以及本次更新产生的 Memory 快照（如有）。<br>`execution`：提供脱敏执行文件、调用记录、符合条件的子 Agent 诊断与工作区及 Memory 快照，屏蔽评分与判题反馈，适合对评判结果盲测。<br>`training-summary`：提供精简调用摘要、有界预览、已授权的评分反馈，对 Memory 仅保留更新回执（不含快照文本）。<br>详见 [Evidence](../concepts/architecture_zh.md#evidence)。 |
| `evidence.window` | 否 | `'incremental'` 或 `'cumulative'` | `'incremental'` | 累计模式可选取当前触发时刻之前、同一实验及 Policy 范围内各轮已完成的调用。绑定、步骤、可见性和字节限制继续生效。 |
| `evidence.includeBindings` | 否 | 无重复的 Policy 绑定名和/或 `'memory'` 数组 | 全部 Policy 绑定；Memory 启用时另含 `'memory'` | 仅观察指定绑定的主调用。显式填写 `'memory'` 要求启用 Memory。 |
| `evidence.excludeBindings` | 否 | 无重复的 Policy 绑定名和/或 `'memory'` 数组 | 无 | 排除指定绑定的调用。即使 Recipe 关闭了 Memory，共用的 Reflection 配置文件仍可在 `excludeBindings` 中列出 `'memory'`。 |
| `evidence.includeSteps` | 否 | 无重复的 Policy 步骤 ID 数组 | 全部 Policy 步骤 | 仅观察指定步骤内的 Policy 调用（不作用于 Memory 更新回执）。 |
| `evidence.excludeSteps` | 否 | 无重复的 Policy 步骤 ID 数组 | 无 | 排除指定步骤内的 Policy 调用（例如留出的验证集或测试集步骤）。 |

Runtime 会按 Policy 配置中 `dataset` 的任务划分核对实际 `taskId` 和 `taskIds`，并追踪调用、控制分支、State 字段和测量引用的来源。读取整个 State 时合并所有可见字段的来源。改名步骤不会改变数据权限。独立的训练集评测可以交付，选择依据仍受过滤。

Reflection 还会按自己的权限检查 Memory 使用的证据窗口和历史版本。若来源不明、包含被排除的结果或超出 `execution` 视图，相关内容不会交付。可用 `excludeBindings: [memory]` 排除 Memory。证据窗口为空时跳过本次生成。

算子搜索的训练视图会提供获准访问的轮次摘要正文。摘要生成器、提案、修复、测量和决定都需在授权范围内。可通过调用索引中的 `summaryPath` 查阅。完成的性能采集通过 `OPERATOR_PROFILE` 诊断提供实测内核信息。

### `implementation` 字段

| 字段 | 必填 | 可选值 | 默认值 | 行为 |
| --- | --- | --- | --- | --- |
| `implementation.contract` | 否 | `'contract.reflection'` | `'contract.reflection'` | 所选插件必须遵循的公共契约。 |
| `implementation.ref` | 否 | 已注册的插件 ID | `'reflection.agent'` | 实现 `contract.reflection` 的插件。 |
| `implementation.config` | 否 | 插件配置对象 | `{}` | 传给所选插件的配置，按其 `configSchema` 校验（内置 `reflection.agent` 支持的字段见下表）。 |

内置 `reflection.agent` 在 `implementation.config` 下支持以下字段（见[共享编辑 Schema](../../../src/plugins/shared/agent-editing/schema.ts)），并内置 `reflection-reviewer` 子 Agent 用于委派聚焦证据核查：

| 字段 | 必填 | 可选值 | 默认值 | 行为 |
| --- | --- | --- | --- | --- |
| `implementation.config.agentRef` | 否 | Policy 已声明的 `contract.agent` 绑定名 | 唯一 `contract.agent` 绑定，否则 `_evolutionAgent` | 指定执行 Reflection 的 Agent。省略时复用 Policy 声明的唯一 `contract.agent` 绑定；若 Policy 未声明或声明了多个这类绑定，Runtime 会用内置 `agent.pi` 创建 `_evolutionAgent`（读取 `MODEL_NAME`、`MODEL_ENDPOINT` 和 `MODEL_API_KEY`）。 |
| `implementation.config.prompt` | 否 | 非空文件路径字符串 | 内置 [`reflection-agent/prompt.md`](../../../src/plugins/reflection-agent/prompt.md) | 自定义提示词文件，指导 Reflection 如何分析证据并修改目标资源。 |
| `implementation.config.messageTemplates.default` | 否 | 本地 Markdown 文件路径 | 内置任务正文 | 覆盖任务正文。 |
| `implementation.config.skills` | 否 | 目录路径字符串数组 | `[]` | 本地 Skill 目录列表，会复制到 Reflection Agent 工作区的 `.agents/skills/` 中。 |

### `budget` 字段

| 字段 | 必填 | 可选值 | 默认值 | 行为 |
| --- | --- | --- | --- | --- |
| `budget.timeoutSeconds` | 否 | `1`–`2147483` 的整数 | 无局部上限 | 单次 Reflection 调用的墙钟时长上限（秒）。 |
| `budget.evidenceBytes` | 否 | `>= 1` 的整数 | 无模块级上限 | 单次证据投影的最大字节数。 |

Recipe 的实验级预算及 Agent 后端自身的超时设置仍会同时生效，见[限制与预算](configuration_zh.md#限制与预算)。

## 自定义插件如何接入 Reflection

1. 在插件的 [`configSchema`](writing-plugins_zh.md#configschema) 中给非敏感配置添加 `'x-rsi-tunable': true`，例如 `enabled: { type: 'boolean', 'x-rsi-tunable': true }`。为可编辑的文件和目录声明 `x-rsi-path`。
2. 在 Policy 或 Recipe 中设置初值，也可使用 Schema 默认值。Recipe 可通过 `targets.config` 缩小范围，通过 `targets.parameters` 限制标量，通过 `targets.include` 授权文件编辑。
3. 在 `create(config, context)` 中读取修订后的配置，让后续调用使用新值。

## 执行结果与持久化

`reflection.agent` 编辑 `candidate/` 中选定的资源。Runtime 在激活修订前校验资源归属和修改后的绑定配置。

| 状态 | 含义 |
| --- | --- |
| `activated` | 校验通过的修改已保存为联合修订、物化到 `.rsi/experiments/<experiment-id>/revisions/<revision-id>/resources/`，并为所有受影响的绑定（`changedBindings`）激活。 |
| `no-change` | 生成器未提出实质改动，继续沿用当前活动修订。 |
| `skipped` | 没有可编辑的配置或可用观察，跳过本次生成。 |
| `rejected` | 生成器失败、触及局部超时或提出了非法修改（如修改 `targets` 之外的路径、删除文件、变更文件权限或写入非 UTF-8 内容）。当前活动修订保持不变，实验继续运行。 |

实验取消、实验级预算耗尽和关键持久化失败仍会停止实验。版本和运行结果保存在 `.rsi/experiments/<experiment-id>/evolution/`（`revisions/`、`runs/`）下。

在 Dashboard 打开 **Reflection & Memory → Reflection**，按步骤、版本或结果筛选反思记录。每次尝试使用固定标识，显示触发方式、累计次数、耗时、授权来源、证据引用及原因。回滚会保留父版本和恢复来源。激活结果待确认或快照不可用时，不能据此推断策略未使用。

**Show Policy graph** 在父版本和选中版本间切换。流程图自动展开切换时活动的步骤块。公开只读模式隐藏快照写回入口。节点标记新增、修改、删除和下一步。边界列表标出已完成与本轮跳过的步骤。配置和资源差异使用历史快照。**View Reflection call** 打开提出修订的调用。**Execution under this Policy** 中的链接打开具体业务调用尝试，可从 **Call information** 返回当时的 Policy 和绑定版本。

插件在实际读取配置或资源后可调用 `context.reportRevisionUse?.('/historyWindow')`。Runtime 仅保留授权字段。页面区分已记录调用、交付和插件报告的使用。仅凭这些记录无法判断效果是否提升，仍需比较质量和成本。

没有记录时，Dashboard 会区分 Reflection 已关闭和已开启但尚未触发。未记录开关的旧实验会显示状态未知。

## 将版本应用到后续实验

### 从已有策略启动实验

通过 `arsi reflection list <experiment-id>` 选择已激活的版本。以下两种方式都需要注册对应的 Policy 和兼容的插件。Application、任务数据、环境、凭据和预算由新实验的 Recipe 指定。

```yaml
policy:
  id: policy.operator-search
  revision: revision-<64-hex-digits>
  overrides:
    bindings:
      proposer:
        config: { historyWindow: 5 }
```

跨存储使用时，运行 `arsi reflection export <revisionID> --to ./optimized-strategy` 导出到新目录。复制该目录，在新 Recipe 中使用相对路径。

```yaml
policy:
  package: ./optimized-strategy
```

策略包的 `strategy.json` 带有摘要，包含流程、State 声明和初始化规则、触发规则、绑定身份、选中的可调配置和内嵌资源。请像审查 Recipe 一样审查导入内容。摘要只能校验完整性。不要在提示词和 Skills 中存放凭据。所选资源列表保留原有顺序和空目录。覆盖资源时，相对路径以新 Recipe 所在目录为准。导出时会拒绝检测到的本机路径、实验引用、已知凭据和常见的凭据赋值。

每次启动独立实验都会重新初始化 State，在定义锁中记录来源。候选、测量、进度、Memory 和权限不会继承。请省略有冲突的绑定值，或在 `policy.overrides.bindings` 中显式替换导入字段。普通默认值不会覆盖历史配置。新 Recipe 需显式开启 Reflection。启用的模块会根据新 Policy 校验历史触发器，遇到显式规则冲突会拒绝启动。续跑使用锁定的来源并保留进度。

### 只导出资源文件

若参数值与初始版本不同，`arsi reflection apply` 会拒绝整份修订，包括其中的文件改动。可在 `arsi reflection show <revisionID>` 返回的 `snapshot` 中检查参数文件，并在后续实验的 Policy 或 Recipe 中设置所需的值。

用 `arsi reflection list <experiment-id>` 按从新到旧的顺序查看修订。生成的修订在 `changedBindings` 中列出受影响的绑定。同一存储下的所有实验结束或完成恢复后，先用 `arsi reflection show <revisionID>` 预览累计变更，再用 `arsi reflection apply <revisionID>` 将变更写回原路径。

> [!IMPORTANT]
> **受保护路径与原地写回。** 实验运行期间，Reflection 将通过校验的修订保存在 `.rsi/` 中，后续调用会热重载受影响的绑定。原始文件保持原样，包括内置 Policy 提供的资源。
>
> 原地 `apply` 禁止覆盖框架的 `src/policies/` 和 `src/plugins/`、`dist/`、`node_modules/`、`.rsi/` 或 `.git/` 下的路径，也禁止以整个项目根目录或文件系统根目录为写入目标。目标本身或任一祖先目录是符号链接或 Windows 目录联接（junction）时，写回也会被拒绝。
>
> 生成的联合修订只写回相对初始快照发生内容或文件权限变化的资源根。如果只有用户自有资源发生变化，未改动的内置根不会阻止原地写回。如果受保护的根发生了变化，请导出该修订。

**在后续实验中复用已修订的内置资源**

1. 执行 `arsi reflection show <revisionID> --to ./exported-resources` 预览变更。通过 `sourceRoots` 核对资源及其所属绑定，通过 `destinations` 确认实际导出路径。也可在工作台打开 **Reflection & Memory → Reflection → Preview application**，填写导出目录并选择 **Preview destination**。
2. 执行 `arsi reflection apply <revisionID> --to ./exported-resources`，导出到用户自有的专用目录。整个目标路径中都不能有符号链接或目录联接。修订只有一个目录根时，其内容直接写入该目录。共享资源根的绑定共用同一个导出路径。
3. 修改 `recipe.yaml` 中对应绑定的资源路径，指向导出的文件或目录。以 Proposer 为例，可修改主提示词 `prompt`、`skills` 中的目录或角色提示词 `subagents[].prompt`。后续实验就可以使用这些副本并原地写回。

**需要跨实验持续原地写回时**，建议在编写 Recipe 时就将所有计划演化的资源放入自己项目的专用子目录，并让绑定指向这些副本。启动前运行 `arsi doctor recipe.yaml`，查看 `reflection.targets` 是否提示需要导出内置资源。应用具体修订前，再用 `reflection show` 确认写入路径。

如需恢复基线，请预览并应用初始版本（**Initial version**）。其预览会将所有选中的根与当前目标逐一比较。用 `arsi reflection apply <initialRevisionID> --to ./baseline` 可导出完整基线。共享经验目录见 [Memory](memory_zh.md)。

## 插件编辑范围

在 Recipe 选定的文件中设置 `targets.plugins.create` 和 `targets.plugins.bindings`。每种操作（`modify` 或 `replace`）均须得到 `evolutionScope.plugins.bindings` 授权。创建还要求 `targets.policy` 和 `evolutionScope.plugins.create`。使用 `evolutionScope.plugins.immutable.bindings` 或 `implementations` 冻结别名或某个实现的全部绑定。Reflection 不能自行增加权限。

### 在草稿中开发插件

显式启用插件目标后，用 `plugin_inspect` 获取 `draftId` 和 `snapshot`，编辑后刷新。将它们与实现 ID 和契约传给 `plugin_scaffold`，再编辑私有文件。对相同插件和配置调用 `plugin_build`、`plugin_test`、`plugin_validate`，每项均要求构建通过测试。用 `plugin_bind` 提交绑定名、插件和配置，通过 `plugin_diff` 检查差异。宿主管理 `plugins/changes.json`，绑定草稿不会改变活动实例。改动源码后需重新绑定。

验证当轮生效时，核对修订、加载的 Worker 和调用回执中的制品摘要，再比对训练引用、新操作输出和后续 Proposer 的实际输入。正式采纳还需要独立的验证决定。

### 限次修复

Runtime 持久化已测试插件的注册信息，在派发 Reflection 前记录修复请求。修复可获得失败步骤、契约、已知的源码位置和输入摘要。修复不能编辑 Policy 流程、State、正式协议或恢复控制。重试原调用前会核对已发布版本和生效版本。前提条件见 [Watchdog 指南](watchdog_zh.md)。

### 导出代码

使用 `arsi reflection export <revisionID> --to <directory>` 导出已提交策略。添加 `--binding <alias>` 可单独写出插件和源码树。含代码策略使用 `rsi.strategy/v2`，每个唯一包在 `plugins/<digest>/` 中保存一份。纯数据策略保留 `rsi.strategy/v1`。文件回写拒绝含生成代码的变更。导出内容包括源码、测试、声明资源和依赖身份。分享前请核查源码中的私有数据。目标实验依据本地权限重新构建并从声明的 State 开始。

`plugin_inspect` 的 `permissions` 列出允许的编辑方式、服务授权、获准依赖的精确版本和绑定数量限制，省略源码目录和凭据。Runtime 仍按原始授权检查实际操作。使用证据要求下游在生产者完成后发出请求。只有相同的状态字段或原样转发的输入时，使用状态仍为未知。

校验草稿时会一起检查之前已生效的插件依赖及其消费者。恢复时，同一逻辑请求复用已确认的服务写入。如果写入结果未确定，或目标版本已失败，自动重试会被阻止。
