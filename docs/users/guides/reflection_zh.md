# Reflection 使用指南

[English](reflection.md) | 简体中文 · [快速入门](../getting-started_zh.md)

Reflection 可在运行中修改插件配置、资源和实现，也可调整 Policy 步骤、State 和触发规则。修订通过 Runtime 校验后生效。

## 启用 Reflection

Reflection 默认关闭。在 Recipe 中选择一种开启方式。

- `reflection: true` 允许修改插件标记为可调的配置。若 Policy 提供预设，则沿用其中的触发规则、证据过滤、标量限制和预算。
- `reflection: { configFile: ./reflection.yaml }` 用指定文件替换预设。修改资源、插件实现或 Policy 时，在该文件中授权。路径相对于 Recipe 所在目录解析。

### 内置 Policy 默认配置

| Policy | 预设 |
| --- | --- |
| `policy.wikiskill` | 训练证据排除 `baseline`、`baseline_score`、`validate` 和 `test`。 |
| `policy.gym-rsi` | 训练证据排除 `baseline`、`baseline_score`、`validate` 和 `promotion`。 |
| `policy.harness2` | 每完成三个任务使用一次执行证据，超时为 3600 秒。 |
| `policy.gepa` | 仅使用 `proposal` 和 `proposal_evaluation` 的训练证据。 |
| `policy.operator-search` | 从指标优化第 2 轮起计数，每完成三次 `before_metrics_proposal` 使用一次累计训练证据。可调整 `historyWindow`（非负整数）和 `embedding.similarityThreshold`（0 至 1）。 |
| `policy.parameter-agent`、`policy.parameter-grid`、`policy.parameter-optuna` | 使用 Runtime 默认值，包括 `loop` 和训练证据。 |

## 配置文件字段说明

默认情况下，Runtime 从业务插件绑定中查找可调字段。在 Policy 自身的配置 Schema 中标记字段不会使其成为可编辑的插件配置。如果没有可用目标，Runtime 会跳过本轮修订并记录 `no editable configuration`。

省略 `targets` 时，只有标记为 `x-rsi-tunable: true` 的配置可修改。指定 `targets` 会替换默认范围，加入 `config: '*'` 可保留全部可调配置。路径相对于配置文件所在目录解析。详见[配置 Schema](../../../src/contracts/runtime-evolution.ts)。

下例允许修改 Harness² 两个 Proposer 的本地资源。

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
| `trigger` | 否 | 对象 | `{ on: 'loop', every: 3 }` | 触发 Reflection 的串行 Policy 边界与频次。 |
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
| `targets.policy` | 否 | `true` | 在 `policy/flow.json` 中修改 YAML 步骤和最终输出，或在 `policy/policy.ts` 中修改 [TS 代码](writing-policies_zh.md#编写-typescript-policy)。 |
| `targets.state` | 否 | `true` | 在 `policy/state.json` 增加字段声明和初始化规则。修改写入步骤还需要 `policy` 权限。 |
| `targets.triggers` | 否 | 由 `reflection` 或 `memory` 组成的非空列表 | 在 `policy/triggers.json` 修改列出的已启用模块的规则。 |
| `targets.plugins.create` | 否 | `true` | 新增插件并接入流程。需同时启用 `targets.policy`，并在 Recipe 的 `evolutionScope.plugins.create` 中授权。 |
| `targets.plugins.bindings` | 否 | 绑定名到 `modify`、`replace` 操作列表的映射 | 在 Recipe 的 `evolutionScope.plugins.bindings` 授权范围内修改或替换插件。 |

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

下例每调用 3 次 `repair`，就在第 3 次调用前触发 Reflection。修订通过后，当次调用即使用新版本。

```yaml
trigger: { on: before-step, step: repair, every: 3 }
targets:
  config:
    repairer: [/rules/enabled]
  include:
    repairer: [prompt]
  policy: true
  state: true
  triggers: [reflection]
```

在 `policy/flow.json` 中，插在 `boundary` 之后的步骤本次即可执行，插在之前的步骤下次进入时执行。已完成步骤的结果保留。修改过的触发规则从下个边界重新计数。

Runtime 在每次 Reflection 输入中提供初始权限 `editConstraints.evolutionPermissions`，内置 Agent 也会在任务消息和 `context/input.json` 中收到。分别查看资源操作、Policy、State、触发器、回退和插件权限。`candidate/manifest.json` 仅描述资源与配置。正式评测始终不可修改。

用 `policy_inspect`、`policy_validate` 和 `policy_diff` 检查草稿。`plugins` 为 null 时禁用插件开发。可用时，`plugin_inspect` 会列出允许的契约、各绑定的编辑模式、服务和证据权限、不可变绑定以及扣除已保留和草稿新增绑定后的 `remainingSlots`。查看 `canAddBinding`，每次调用 `plugin_scaffold` 和 `plugin_bind` 前都要刷新草稿 ID 和快照。绑定前对源码运行 `plugin_build`、`plugin_test` 和 `plugin_validate`。绑定后查看 `plugin_diff`。提交时 Runtime 再次校验实际变更和授权。

在 POSIX 系统上可以保留 `umask 077` 等严格设置。Runtime 写入插件草稿时会按声明设置文件权限，校验时会同时检查 `candidate/plugins/changes.json` 的内容和权限。请保持该文件不变，修改插件源码后重新调用 `plugin_bind`。

回滚时，将 `policy/restore.json` 的 `revisionRef` 设为 `policy/inspect.json` 列出的祖先版本，不同时提交其他修改。回滚保留已完成的工作、用量和 Memory。重新启用的 State 字段沿用上次的值。

### 向 Proposer 传递训练分析

内置 Reflection 提示词要求 Agent 检查之前的变更是否影响了后续行为，并比较调整提示词、修改 Policy、增加 State、开发插件和保持不变这几种方案。是否创建插件由 Agent 自主决定。

Policy 调用 `contract.proposer` 时，可传入 `observations.trainingAnalysis`。其中必须包含 `evidenceRefs`，并从 `failureClusters`、`severeRegressions`、`recurringFailures`、`previousAttempts` 和 `recommendedDirections` 中提供至少一个非空字符串列表。整个对象的 UTF-8 JSON 上限为 8192 字节。每个引用必须属于当前实验，指向本次提案父候选的成功训练测量，并出现在提案自己的 `evidenceRefs` 中。Runtime 校验训练集划分和接收方的证据权限。观察结果不会授予额外访问权限。

- 单次分析时，拥有流程编辑权限的 Reflection 可在 `policy/flow.json` 的 `with.observations.trainingAnalysis` 中直接填写对象，原样引用本轮 Reflection 训练摘要中可见的测量。Runtime 校验当前生效的修订。如果后续提案不再使用其中任何测量，Runtime 会移除这份分析，保留其他观察结果。
- 重复分析时，动态插件可读取引用的证据并返回 `{ trainingAnalysis: { sourceCallId: context.callId, evidenceRefs, failureClusters } }`。若步骤名为 `diagnose`，可通过 `${{ steps.diagnose.output.trainingAnalysis }}` 传递完整对象。Runtime 会校验上游调用、Policy 修订、原始输出及该次尝试的授权读取回执。

文件编辑型 Agent 从 `context/input.json` 读取分析，并应结合训练证据复核结论。Reflection 的最终答复保留在修订记录中。导出策略时会移除直接填写的本实验分析，保留能重新计算分析的表达式。Runtime 校验来源与权限，无法判断分析结论是否正确。

### `trigger` 字段

默认在第 3 次匹配时首次触发 Reflection。短实验可能直到结束都没有触发。对于 TypeScript Policy，`loop` 统计已完成的检查点。如果只想统计名为 `round-end` 的检查点，可在 Reflection 配置文件中写 `trigger: { on: after-step, step: round-end }`，省略 `every` 即使用默认值 3。

| 字段 | 必填 | 可选值 | 默认值 | 行为 |
| --- | --- | --- | --- | --- |
| `trigger.on` | 否 | `loop` \| `before-step` \| `after-step` | `loop` | `loop` 跨顶层循环累计完成的轮次，包括以 `break` 或 `continue` 结束的轮次。若未声明顶层循环，在最终输出求值前匹配一次。已声明但执行零轮时不匹配。步骤触发分别在输入求值前和结果提交后执行。 |
| `trigger.every` | 否 | `>= 1` 的整数 | `3` | 每匹配 *N* 次边界执行一次（如 `every: 2` 在第 2、4、6 等次匹配时执行）。 |
| `trigger.step` | 条件必填 | 非空步骤 ID 字符串 | 无 | `before-step` 和 `after-step` 必填，`loop` 禁止填写。必须唯一定位一个串行步骤。并行 `foreach` 只能监听整体。 |

Memory 和 Reflection 在同一边界同时命中时，先执行 Memory。

### `evidence` 字段

| 字段 | 必填 | 可选值 | 默认值 | 行为 |
| --- | --- | --- | --- | --- |
| `evidence.view` | 否 | `'training'` \| `'execution'` \| `'training-summary'` | `'training'` | `training` 提供 `context/evolution/training-summary.json` 中已授权的评分反馈、脱敏执行文件、调用记录、符合条件的子 Agent 诊断与工作区。<br>`execution` 排除评分与判题反馈。<br>`training-summary` 提供精简调用摘要、有界预览和已授权的评分反馈。<br>详见 [Evidence](../concepts/architecture_zh.md#evidence)。 |
| `evidence.window` | 否 | `'incremental'` 或 `'cumulative'` | `'incremental'` | 累计模式可选取当前触发时刻之前、同一实验及 Policy 范围内各轮已完成的调用。绑定、步骤、可见性和字节限制继续生效。 |
| `evidence.includeBindings` | 否 | 无重复的 Policy 绑定名和/或 `'memory'` 数组 | 全部 Policy 绑定；Memory 启用时另含 `'memory'` | 仅观察指定绑定的主调用。显式填写 `'memory'` 要求启用 Memory。 |
| `evidence.excludeBindings` | 否 | 无重复的 Policy 绑定名和/或 `'memory'` 数组 | 无 | 排除指定绑定的调用。即使 Recipe 关闭了 Memory，共用的 Reflection 配置文件仍可在 `excludeBindings` 中列出 `'memory'`。 |
| `evidence.includeSteps` | 否 | 无重复的 Policy 步骤 ID 数组 | 全部 Policy 步骤 | 仅观察指定步骤内的 Policy 调用（不作用于 Memory 更新回执）。 |
| `evidence.excludeSteps` | 否 | 无重复的 Policy 步骤 ID 数组 | 无 | 排除指定步骤内的 Policy 调用（例如留出的验证集或测试集步骤）。 |

Runtime 根据数据集划分核对 `taskId` 和 `taskIds`。即使训练集包含同名任务，Reflection 和 Memory 也优先执行验证集、测试集和其他留出集的限制。只要一次评测包含受限任务，整次评测就不会开放。经其他步骤、State 或测量引用得到的派生结果也受相同限制。

**追溯训练提案**

在 `context/evolution/index.json` 中，沿提案的 `trainingInputs` 查找父候选获准查看的 AgentBench 训练测量。`trainingResults` 列出与该提案存在调用依赖、且评测了其输出候选的可见训练测量。可在 `comparisons.json` 中核对候选变更。当选优等上游依赖阻止公开完整调用时，`training-receipt` 仅提供受限的执行记录。记录使用证据视图内的标识，不授权访问原始请求、理由、Agent 工作区或子调用。

Runtime 在派发时核验分析插件成功读取的训练证据及输出后，`analysisSource` 指向对应记录。通过 `trainingReads` 和 `deliveredTo` 可以确认结果交付给 Proposer，无法据此证明模型采纳或效果提升。按默认绑定范围观察时，新建的分析插件也可提供核验后的回执。显式指定的绑定和步骤过滤仍然生效。

`decision` 记录提案决策。有训练结果且启用差异投影时，按 `candidateChanges` 中的路径核对父子候选的实际变化。分析器只接收授权训练测量、同一次执行有读取回执且输出与投递内容一致时，受限调用文件可包含 `trainingAnalysis` 的五类发现和 `verifiedTrainingReads`。未评测或没有改动都不能推断为收益。

提供 `evidence_read` 时，传入训练证据中的 `measurementRef` 和 `itemId` 可以详细查看一个训练样本。工具只接受当前快照授权的测量和样本组合，关闭 Memory 仍然可用。单次返回沿用训练摘要投影和字节限制。仅执行视图不提供此工具。在线选优仍会影响下一轮父候选。如要求验证集零反馈，请使用互不重叠的数据划分，并在候选集合冻结后再进行验证选优。

比较同一题时，增加 `compareTo` 指向同一快照中的另一条测量。两边必须有相同的评测器配置、指标定义和成功的该题分数。工具分别读取两侧，返回引用、分数以及当前分数减去对照分数的差。跨轮使用累计窗口。不同批次中的同题差异只用于诊断，不能用于批次选优或因果归因。

**Memory 与留出集隔离**

`excludeBindings: [memory]` 从证据窗口中排除整理回执。启用 Memory 时，Reflection 可以主动查询两层记录。框架自动记录生效的修改。在 Memory 配置中设置 `session.writers.reflection: true` 可授权补充笔记。需要隔离的工作负载使用不同经验库。Reflection 证据窗口为空时跳过生成。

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
| `budget.evidenceBytes` | 否 | `>= 1` 的整数 | 无模块级上限 | 单次证据投影的最大字节数。运行时将投影文件总量限制在 64 MiB 以内，过大的产物不展开预览。配置更小时以配置为准，原始产物仍保留。 |

Recipe 的实验级预算及 Agent 后端自身的超时设置仍会同时生效，见[限制与预算](configuration_zh.md#限制与预算)。

Reflection 逐个处理已授权的执行文件。默认的 `training` 视图保留预算内的文件，并在证据索引中记录省略项。`training-summary` 视图的预览、反馈和索引共享投影预算，可用 `budget.evidenceBytes` 调低 64 MiB 上限。续跑同一次调用时直接复用已保存的快照。后续调用根据历史快照确定已经观察过的调用记录。

## 自定义插件如何接入 Reflection

1. 在插件的 [`configSchema`](writing-plugins_zh.md#configschema) 中给非敏感配置添加 `'x-rsi-tunable': true`，例如 `enabled: { type: 'boolean', 'x-rsi-tunable': true }`。为可编辑的文件和目录声明 `x-rsi-path`。
2. 在 Policy 或 Recipe 中设置初值，也可使用 Schema 默认值。Recipe 可通过 `targets.config` 缩小范围，通过 `targets.parameters` 限制标量，通过 `targets.include` 授权文件编辑。
3. 在 `create(config, context)` 中读取修订后的配置，让后续调用使用新值。

实现 `contract.reflection` 时，若输入含 `draftId`，请在提案中原样返回。

## 执行结果与持久化

`reflection.agent` 编辑 `candidate/` 中选定的资源。Runtime 在激活修订前校验资源归属和修改后的绑定配置。

| 状态 | 含义 |
| --- | --- |
| `activated` | 校验通过的修改已保存为联合修订、物化到 `.rsi/experiments/<experiment-id>/revisions/<revision-id>/resources/`，并为所有受影响的绑定（`changedBindings`）激活。 |
| `no-change` | 生成器未提出实质改动，继续沿用当前活动修订。 |
| `skipped` | 没有可编辑的配置或可用观察，跳过本次生成。 |
| `rejected` | 生成器失败、触及局部超时或提出了非法修改（如修改 `targets` 之外的路径、删除文件、变更文件权限或写入非 UTF-8 内容）。当前活动修订保持不变，实验继续运行。 |

实验取消、实验级预算耗尽和关键持久化失败仍会停止实验。版本和运行结果保存在 `.rsi/experiments/<experiment-id>/evolution/`（`revisions/`、`runs/`）下。

在 Dashboard 的 **Reflection & Memory → Reflection** 中可比较修订，查看各版本下的调用。插件使用配置后可以调用 `context.reportRevisionUse?.('/historyWindow')` 记录用到的字段。用 `arsi reflection evidence <experiment-id>` 查看下游使用情况。

## 将版本应用到后续实验

### 从已有策略启动实验

用 `arsi reflection list <experiment-id>` 选择已激活的修订。在同一存储中复用时，在新 Recipe 中指定 Policy ID 和修订版本。需要覆盖导入的配置时，使用 `overrides.bindings`。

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

如需单独导出插件，追加 `--binding <alias>`，在新 Recipe 中通过 `bindings.<alias>.package` 加载。新实验按策略初始化 State，使用新 Recipe 的权限和预算。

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

如需恢复基线，请预览并应用初始版本（**Initial version**）。其预览会将所有选中的根与当前目标逐一比较。用 `arsi reflection apply <initialRevisionID> --to ./baseline` 可导出完整基线。项目经验库和共享配置见 [Memory](memory_zh.md)。
