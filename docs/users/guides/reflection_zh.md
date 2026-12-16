# Reflection 使用指南

[English](reflection.md) | 简体中文 · [快速入门](../getting-started_zh.md)

Reflection 可单独调整插件配置参数、修订资源文件，或在同一修订里同时完成两项修改。Runtime 校验提案并用新配置创建插件实例。后续调用会记录实际使用的修订版本。

## 在 Policy 和 Recipe 中启用或覆盖 Reflection

Policy 通过 `defaults.reflection` 设置默认行为，Recipe 通过 `reflection` 覆盖：

| 取值 | 行为 |
| --- | --- |
| 省略 | Recipe 沿用 Policy 的 `defaults.reflection`；若 Policy 也省略，则 Reflection 保持**关闭**。 |
| `false` | 关闭 Reflection。 |
| `true` | 沿用 Policy 的 `defaults.reflection` 配置文件。若 Policy 未提供该文件，加载会失败。 |
| `{ configFile: <路径> }` | 加载完整的 Reflection YAML 配置文件，路径相对于声明它的 Policy 或 Recipe 文件解析。Recipe 指定的文件会完整替换 Policy 的配置。 |

### 内置 Policy 默认配置

七个内置 Agent Policy 都提供 Reflection 配置文件；Parameter Grid 和 Optuna 默认关闭 Reflection：

| Policy | 默认 Reflection 配置 |
| --- | --- |
| `policy.wikiskill` | 启用（`./reflection.yaml`）：`trigger: { on: loop-iteration }`，`evidence.view: training`，`excludeSteps: [baseline, baseline_score, validate, test]`，`targets.include: { proposer: '*' }`。 |
| `policy.gym-rsi` | 启用（`./reflection.yaml`）：`trigger: { on: loop-iteration }`，`evidence.view: training`，`excludeSteps: [baseline, baseline_score, validate, promotion]`，`targets.include: { proposer: '*' }`。 |
| `policy.ahe` | Policy 默认启用，示例 Recipe 显式关闭。每轮根据提案和训练证据改进 `proposer.prompt`，验证集和测试集用于独立评测。 |
| `policy.harness2` | 启用（`./reflection.yaml`）：`trigger: { on: loop-iteration }`（每个任务结束后），`evidence.view: execution`（对评判结果盲测），`targets.include: { invariantProposer: '*', domainProposer: '*' }`，`budget: { timeoutSeconds: 3600 }`。 |
| `policy.gepa` | 启用（`./reflection.yaml`）：`trigger: { on: loop-iteration }`，`evidence.view: training`，`includeSteps: [proposal, proposal_evaluation]`，`targets.include: { proposer: '*' }`。 |
| `policy.parameter-agent` | 启用（`./reflection.yaml`）：`trigger: { on: loop-iteration }`，`evidence.view: training`，`targets.include: { proposer: '*' }`。 |
| `policy.operator-search` | 默认启用。自指标优化第 2 轮起，每个实际进入的轮次在 `before_metrics_proposal` 读取累计训练证据。可修订 `proposer.promptsDirectory`、`summarizer.promptFile`，以及 Proposer 的 `historyWindow`（非负整数）和 `embedding.similarityThreshold`（0 至 1）。 |
| `policy.parameter-grid`、`policy.parameter-optuna` | 默认关闭（`defaults.reflection: false`）。 |

如果 Reflection 修改了 Proposer 提示词，或上一次诊断尚未完成，算子搜索会在下一次静态尝试时重新诊断。

## 配置文件字段说明

Reflection YAML 文件至少要声明 `targets.include` 或 `targets.parameters` 之一，两者可以选择不同的绑定。未知字段会导致校验失败。相对路径按配置文件所在目录解析。完整规则见[运行时演进 Schema](../../../src/contracts/runtime-evolution.ts)。

以下 Harness² 风格的配置授权两个 Proposer 各自的本地资源：

```yaml
trigger: { on: loop-iteration, every: 2 }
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
| `targets` | **是** | 对象 | 无 | 在 Policy 绑定上选择至少一个可编辑的资源或参数。 |
| `trigger` | 否 | 对象 | `{ on: 'loop-iteration', every: 1 }` | 触发 Reflection 的串行 Policy 边界与频次。 |
| `evidence` | 否 | 对象 | `{ view: 'training' }` | 证据视图及每次反思窗口的绑定/步骤过滤条件。 |
| `goal` | 否 | 非空路径字符串 | 内置 [`reflection-agent/goals/generic/prompt.md`](../../../src/plugins/reflection-agent/goals/generic/prompt.md) | UTF-8 非空文本文件，说明 Reflection 应改进什么问题。 |
| `implementation` | 否 | 对象 | `reflection.agent`（`contract.reflection`） | 选择并配置负责生成修订提案的插件实现。 |
| `budget` | 否 | 对象 | `{}`（不额外限制） | 单次 Reflection 调用的资源上限（`timeoutSeconds`、`evidenceBytes`）。 |

### `targets` 字段

| 字段 | 必填 | 可选值 | 行为 |
| --- | --- | --- | --- |
| `targets.include` | 编辑文件时必填 | 非空的 `<绑定名>: '*' \| ['*'] \| string[]` 映射 | 授权修改已配置的本地 `x-rsi-path` 资源。 |
| `targets.exclude` | 否 | 与 `include` 选择器相同的映射 | 排除指定资源字段。用 `'*'` 或 `['*']` 排除整个绑定时，不能同时授权该绑定的参数。 |
| `targets.parameters` | 调整参数时必填 | 绑定名到 JSON 指针和 JSON Schema 约束的非空映射 | 授权修改插件标记为 `x-rsi-tunable: true` 的已配置标量字段。 |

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

Agent 在 `candidate/parameters/<绑定名>.json` 中修改现有 JSON 指针对应的值。Runtime 在激活前检查键集合、各字段约束和完整的插件配置。

### `trigger` 字段

| 字段 | 必填 | 可选值 | 默认值 | 行为 |
| --- | --- | --- | --- | --- |
| `trigger.on` | 否 | `'loop-iteration'` \| `'loop-end'` \| `'experiment-end'` \| `'after-step'` | `'loop-iteration'` | `loop-iteration`：顶层循环每轮结束时触发；若 Policy 无顶层循环，则在实验结束时触发。<br>`loop-end`：顶层循环结束时触发一次。<br>`experiment-end`：最后一个顶层步骤结束后、生成最终输出前触发一次。<br>`after-step`：匹配 `trigger.step` 的串行步骤结束后触发。 |
| `trigger.every` | 否 | `>= 1` 的整数 | `1` | 每匹配 *N* 次边界执行一次（如 `every: 2` 在第 2、4、6 等次匹配时执行）。 |
| `trigger.step` | 条件必填 | 非空步骤 ID 字符串 | 无 | 仅当 `trigger.on` 为 `'after-step'` 时必填，其他触发类型禁止填写。必须是 Policy 中位于并行 `foreach` 分支之外的串行步骤 ID。 |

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

**Memory 快照隔离。** 观察 `memory` 绑定时，`training` 和 `execution` 视图会提供本次更新产生的 Memory 快照（如有），其中可能保留 Memory 自身证据窗口中的观察结果。需要隔离留出集时，应让两者的过滤范围一致，或在 Reflection 中设置 `excludeBindings: [memory]`。证据窗口为空时跳过本次生成。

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

1. 在插件的 [`configSchema`](writing-plugins_zh.md#configschema) 中给允许调优的非敏感标量字段添加 `'x-rsi-tunable': true`，例如 `enabled: { type: 'boolean', 'x-rsi-tunable': true }`。为允许编辑的文件和目录声明 `x-rsi-path`。
2. 在 Policy 或 Recipe 中设置初值，也可使用 Schema 默认值。在 Reflection 文件中通过 `targets.parameters` 选择参数，通过 `targets.include` 选择文件。
3. 在 `create(config, context)` 中读取修订后的配置，让后续调用使用新值。

## 执行结果与持久化

`reflection.agent` 编辑 `candidate/` 中选定的资源。Runtime 在激活修订前校验资源归属和修改后的绑定配置。

| 状态 | 含义 |
| --- | --- |
| `activated` | 校验通过的修改已保存为联合修订、物化到 `.rsi/experiments/<experiment-id>/revisions/<revision-id>/resources/`，并为所有受影响的绑定（`changedBindings`）激活。 |
| `no-change` | 生成器未提出实质改动，继续沿用当前活动修订。 |
| `skipped` | 当前证据窗口没有可用观察，跳过本次调用。 |
| `rejected` | 生成器失败、触及局部超时或提出了非法修改（如修改 `targets` 之外的路径、删除文件、变更文件权限或写入非 UTF-8 内容）。当前活动修订保持不变，实验继续运行。 |

实验取消、实验级预算耗尽和关键持久化失败仍会停止实验。记录保存在 `.rsi/facts/`（`revisions`、`activations`、`evolution-runs`）与 `.rsi/artifacts/` 下。

## 将版本应用到后续实验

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
