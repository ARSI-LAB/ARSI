# Memory 使用指南

[English](memory.md) | 简体中文 · [快速入门](../getting-started_zh.md)

Memory 把实验中的发现、适用条件和依据保存在项目经验库。后续 Agent 可以在动手前收到相关发现，也可以自己检索。

原始记录按实验分开保存，整理出的发现按主题存入**经验库**。一个项目可以有多个库。选择同一个库的实验，就能查到彼此积累的发现。

## 第一次使用

如果 Recipe 没写 `memory`，ARSI 会沿用 Policy 的 `defaults.memory`。**两处都没写时，Memory 自动开启，无需新建配置文件。** 按[内置默认配置](#内置默认配置)运行时，经验保存在项目的 `.rsi/memory/default/` 目录中。`default` 是库名，经验只保存在本机。

1. **库里还没有经验时**，Agent 直接执行原任务，Memory 跳过主动推荐。
2. **每轮结束后**，Memory 核对本轮的执行记录和训练反馈，把可复用的发现写进库。实验正常结束时还会检查剩余记录。
3. **下次调用 Agent 时**，如果库里已有相关发现，Memory 可以主动推荐，Agent 也可以自行查询。同一实验的下一轮就能用到这些经验。

先按[配置指南](configuration_zh.md)准备支持工具调用的 Agent，再在项目目录运行以下命令。`doctor` 检查配置和前置条件。`run` 会实际调用模型，整理和推荐可能产生额外用量。

```sh
arsi doctor ./recipe.yaml
arsi run ./recipe.yaml --id batch-01
arsi dashboard
```

在 Dashboard 的 **Workspace → Memory** 查看积累的发现。在实验的 **Reflection & Memory → Memory** 查看每次整理的结果。核对后没有新发现也算整理完成。

## 经验如何产生和使用

### 整理实验记录

```mermaid
flowchart LR
    P["待整理调用 · pending"]
    P --> L["Lead 分配任务"]
    L --> A["Analyzer 核对证据"]
    A --> O["Organizer 审查主题并解决冲突"]
    A --> K[("项目经验库")]
    O --> K
```

- 每批结束后，Runtime 按实验 ID 和业务 `callId` **登记调用**。失败调用也保留，重试和子 Agent 轨迹归入原调用。原始记录留在 `.rsi/experiments/<id>/`。
- 内置 [Dreaming Policy](../../../src/policies/memory/dreaming.yaml) 允许跨轮对照，最多并行执行 4 个 Analyzer。每个主题可以有别名、多条独立发现和带理由的有向关联。每条发现有稳定 ID，可附条件、建议和完整可见依据。
- Lead 优先调查能帮助后续 Agent 选择方案、检查前置条件或避免重复错误的线索。即使某个错误只在特定输入长度下出现过一次，也可能值得调查。Analyzer 核对证据后决定是否新增或修订发现。
- Lead 提交的计划必须把本批每个调用至少分配一次。只列入 `compare` 不算分配。同一调用可以由不同任务分别审查。计划补交耗尽后，整批保留为 `pending`，Analyzer 不会启动。
- 四个角色都通过 `submit_result` 提交结果。Lead、Analyzer 和 Organizer 最多各补交 3 次。经验修改仍由原有写入工具完成。Analyzer 和 Organizer 可以用 `reviewed: false` 说明未完成原因。局部冲突只影响关联任务的调用，共享冲突会暂停发布。
- 参数校验失败后可修正并重新提交，多个已有主题须按 ID 分别编辑。进入持久化阶段后写入失败，应先核对当前状态，再尝试原操作。对同一主题的其他编辑不能确认该操作。续跑时未确认的写入仍会阻止 `reviewed: true`。无法安全确认原操作时，应报告未完成。
- Analyzer 根据实际操作和测量结果独立核实 Lead 的假设。仅凭没达到验收门槛，不能判定方法无效。新证据可以补强已有发现，条件不同时也可以单独保留发现。Analyzer 可以重试一次自己发生冲突的修改。
- Organizer 统筹各任务的修改。回答同一问题的主题可以合并，适用条件或结果不同的发现仍分别保留。拆分或关联主题应有助于后续查找和使用，已有条目清晰实用时可以保持原样。只有 Organizer 能移动发现、合并或删除主题、解决共享冲突。
- 同一调用的所有分析任务都已完成核实，且写入冲突已解决，才记为 `processed`。确认无需改动也算完成。遗漏、失败或超时的调用保留为 `pending`，已提交的修改保留。材料有变化时重新纳入整理。

### 向下一次 Agent 调用提供经验

接入的业务组件和 Reflection 每次调用 `ctx.invokeAgent` 最多触发一次推荐。子 Agent、后续工具轮次、Dreaming 和 Recommender 自己都不会再次触发。

```mermaid
sequenceDiagram
    participant R as Runtime
    participant M as Recommender
    participant K as 经验库
    participant A as 业务 Agent 或 Reflection
    opt 推荐开启且库非空
        R->>M: 当前任务和可见条件
        M->>K: 检索主题，读取发现
        K-->>M: 发现原文、条件和依据引用
        M-->>R: 按相关性排列的发现 ID
    end
    R->>A: 原任务、使用指导、入选发现（如有）和只读工具
    A->>K: 按需补查反例和依据
```

Recommender 围绕当前任务主动检索经验，关注容易忽略的前置条件、风险和反例。调用者收到的是发现原文，不包含推荐者的额外解释。提示词引导 Recommender 跳过容易误导或重复的发现，只保留能补充决策信息的内容。推荐数量可以少于上限，同一主题可以推荐多条，也可以不推荐。

未读、重复或超出上限的 ID 会触发纠错。Runtime 按提交顺序注入本次实际读到的原文。每个主题首次出现时注明注入数和总数。

无论是否收到推荐，接入的 Agent 都会获得相同的使用指导和只读工具。Memory 模块总结以往的经验，供 Agent 参考。条件匹配时，Agent 可以直接采用相关经验，部分匹配时可以作为线索。查询和核实均可按需进行。方法或条件改变、出现新证据时，可以重新尝试曾经失败的方案。应区分历史观察和本次结果。

推荐关闭、跳过、超时、失败或无匹配结果时，发现列表为空。具体原因只保留在调用记录中。

| 工具 | 用途 |
| --- | --- |
| `memory_search` | 空格分词检索，每页最多 5 个主题。省略查询词可浏览全库。 |
| `memory_read` | 按 `id` 读一个主题，或传 `ids` 一次读 1–5 个不同主题，查看全部发现和关联。 |
| `material_path` | 传入已注入发现、已读主题或材料清单中的可见 `ref`，获得材料的名称、字节数和临时文件路径。 |

整理经验时，`memory_read({origin,callId})` 只列出授权材料的 `ref`、名称和字节数，不写入临时文件。Agent 选中一份材料并调用 `material_path({ref})` 后，ARSI 才会创建脱敏的只读副本，返回相对于当前工作目录的 `path`。Agent 自行使用原生工具搜索、控制单次读取量和管理上下文。

Analyzer 必须逐个列出所分配调用的材料。每份非空清单至少要成功取得一个材料路径，否则这次整理会留待补录。要确认 Agent 是否查看了副本，请检查后续的读取或搜索记录。

引用依据时使用 `ref`。当前 Agent 执行轮次结束时，临时路径就会失效，ARSI 随后才会保存交付检查点。如果同一次调用还需要 Agent 补交结果，请在补交时重新调用 `material_path`。即使原生工具改动了副本，ARSI 仍按原始记录保存依据。清单中的 `readOnly` 表示材料超过入库大小限制，只能查阅。

一次 `memory_read` 列出的执行文件在各次尝试和评测之间共享 64 MiB 预算。若已配置更小的证据上限，则按更小值执行。索引保留被省略归档的引用。

**Agent 保留原生工具和权限。** 副本只能控制 Memory 主动提供的内容。Shell 能否访问工作目录外的文件，取决于 Agent 及其宿主环境。需要隔离原始记录时，请在合适的沙盒里运行 Agent。详见 [Agent 权限](configuration_zh.md#agent-权限)。

## 配置 Memory

在 Recipe 顶层选择是否开启 Memory 和使用哪份配置。需要调整行为时，再编辑 `memory.yaml`。

| 需求            | 在 Recipe 顶层设置                                             |
| ------------- | --------------------------------------------------------- |
| 沿用 Policy      | 省略 `memory`。Policy 也未设置时使用内置默认配置                          |
| 显式开启          | `memory: true`，优先复用 Policy 指定的配置文件                        |
| 全部关闭，避免额外模型调用 | `memory: false`，同时关闭整理、推荐和 Memory 工具                      |
| 换库或调整行为       | `memory: { configFile: ./memory.yaml }`，整份替换 Policy 的配置文件 |

相对路径从声明它的文件所在目录解析。Recipe 自己指定 `configFile` 后，文件中省略的字段使用内置默认值。若要保留 Policy 对材料范围等选项的限制，先复制它的配置文件再改。

### 内置默认配置

启用 Memory 且 Recipe 和 Policy 均未指定配置文件时，效果等同于下面这份 `memory.yaml`。所有字段都可省略。

```yaml
library: default
targets: {}
recommendation:
  limit: 12
  timeoutSeconds: 600
trigger: { on: loop, every: 1 }
evidence:
  view: training
  maxMaterialBytes: 262144
implementation:
  contract: contract.memory
  ref: memory.experience
  config:
    policyRef: policy.memory.dreaming
budget: {}
```

- **接收范围**由 `targets` 控制。空对象 `{}` 表示所有调用 Agent 的业务组件都能接收经验。
- **整理**在每轮顶层循环结束后执行，可以读取训练反馈和执行记录。`budget: {}` 表示单次整理不额外限时，实验预算仍然生效。
- **推荐**每次最多注入 12 条发现，时限为 600 秒，默认不限制工具调用次数。
- **整理和推荐默认共用同一个 Agent**。Policy 只声明了一个 Agent 时直接复用，未声明或声明了多个时使用内置的 `agent.pi`。
- **选择 Agent 时**，请确认它能调用 Memory 工具并读取本地文件。DSH 和 OpenCode 也可以用于整理和推荐。
- **共享**默认关闭。同时省略 `shared` 和 `sharedBranch` 时，Memory 只读写本机库。

### 自定义配置

在 Recipe 中设置 `memory: { configFile: ./memory.yaml }`，再在同目录新建 `memory.yaml`。下例把经验存入 `batch-tuning` 库，每两轮整理一次。业务组件中只有 `proposer` 接收经验，请换成所用 Policy 声明的绑定名。

```yaml
library: batch-tuning
targets: { include: [proposer] }
trigger: { on: loop, every: 2 }
```

下例关闭主动推荐，保留自主查询。每次训练步骤结束后，只整理该步骤的纯执行材料。将 `train` 换成实际步骤 ID。

```yaml
recommendation: false
trigger: { on: after-step, step: train }
evidence:
  view: execution
  includeSteps: [train]
budget: { timeoutSeconds: 300 }
```

| 配置项                                                                             | 用法                                                                                                                          |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `library`、`shared`、`sharedBranch`                                              | 库名只能填单个目录名。仓库和分支的设置见[开启共享](#开启共享)。                                                                                         |
| `targets.include`、`targets.exclude`                                             | 用业务绑定名，先包含再排除。`include: []` 不接入任何业务绑定。已启用的 Reflection 单独接入。                                                                 |
| `trigger`                                                                       | 设置[整理时机与频率](#整理时机与频率)。默认每轮顶层循环结束后整理一次。                                                                |
| `evidence.view`                                                                 | `training` 允许训练反馈和执行材料。`training-summary` 只提供训练反馈汇总。`execution` 只提供纯执行材料。                                                   |
| `evidence` 下的 `includeSteps`、`excludeSteps`、`includeBindings`、`excludeBindings` | 用步骤 ID 或绑定名数组限定整理来源，排除优先。`targets` 只控制谁收到经验。                                                                                |
| `evidence.maxMaterialBytes`                                                     | 每份新依据默认最多 256 KiB，按名称、视图和正文合计。超限的材料仍可查阅，不会截断入库。                                                                             |
| `implementation.contract`、`implementation.ref`                                  | 替换内置插件时需实现 `contract.memory` 并完成注册。                                                                                         |
| `implementation.config` 下的 `policyRef`、`agentRef`                               | `policyRef` 选择整理流程，`agentRef` 指定 Policy 声明的 Agent 绑定。                                                                       |
| `budget.timeoutSeconds`                                                         | 给单次整理增加时限，单位为秒。                                                                                                             |

同一批 Memory 分析中，多个分析器同时读取同一条已授权的调用记录时，ARSI 只读取一次证据，分别返回独立的材料列表。读取成功或失败后，后续请求都会重新读取产物。ARSI 在共享的证据预算内逐个处理执行文件。`evidence.maxMaterialBytes` 单独限制每份写入 Memory 的材料大小。

### 整理时机与频率

`trigger` 决定**什么时候整理**。省略它等同于 `trigger: { on: loop, every: 1 }`，即每轮顶层循环结束后整理一次。`on` 选择计数方式，`every` 是正整数，默认值为 `1`。

| `trigger.on` | 怎样计数 | `trigger.step` |
| --- | --- | --- |
| `loop`（默认） | 每完成 `every` 轮顶层循环整理一次。没有顶层循环时，在实验正常结束时整理。 | 不能填写 |
| `after-step` | 指定步骤每完成 `every` 次整理一次。选中循环步骤本身时，整个循环退出才计一次。 | 必填。用步骤 ID 唯一定位一个串行步骤，不能选并行 `foreach` 分支内的步骤。 |

- **每两轮整理一次**。写 `trigger: { on: loop, every: 2 }`。如果总共运行 5 轮，第 2、4 轮结束后会整理，实验结束时再检查第 5 轮剩余的调用。
- **每训练三次整理一次**。写 `trigger: { on: after-step, step: train, every: 3 }`。请把 `train` 换成实际步骤 ID。若还要限定只整理该步骤的记录，在 `evidence` 下设置 `includeSteps: [train]`。
- **只在结束时整理**。没有顶层循环时保留默认配置。有顶层循环时，可以用 `after-step` 指向所有执行路径都会经过且只执行一次的最后一个业务步骤。如果没有这样的步骤，就无法保证只在结束时触发。

**实验正常结束时会独立检查待整理调用**。即使未达到 `every`，也会在生成最终输出前检查。若与最后一次触发重合，只整理一次。常规触发会跳过材料未变且上次失败或漏分配的调用，结束时再试一次。仍未完成的可[手动补录](#补录已有实验)。

### 单独调整主动推荐（Recommender）

主动推荐默认开启，沿用整理经验的 Agent。要让 Recommender 单独使用另一个 Agent，在 `recommendation.agentRef` 填写 Policy 的 `require` 中声明的 `contract.agent` 绑定名。模型、后端和凭证都从该绑定读取。

假设 Policy 声明了 `agent` 和 `reviewer` 两个 Agent。下面的 `memory.yaml` 让 `agent` 负责整理、`reviewer` 负责推荐。如果只想调整推荐数量和时限，省略 `recommendation.agentRef` 即可。

```yaml
implementation:
  config:
    agentRef: agent
recommendation:
  agentRef: reviewer
  limit: 6
  timeoutSeconds: 60
  maxToolCalls: 4
```

| 选项 | 含义 |
| --- | --- |
| `recommendation` | 省略、设为 `true` 或填写配置对象时开启。设为 `false` 只关闭主动推荐，保留整理和只读工具。 |
| `agentRef` | 省略时复用整理用的 Agent。绑定不存在或类型不符时，启动会报错。 |
| `limit` | 最多注入多少条发现，默认 12 条。 |
| `timeoutSeconds` | 单次推荐时限，默认 600 秒，最多占原任务剩余时间的一半。 |
| `maxToolCalls` | 单次推荐调用 Memory 工具的次数上限。省略时不限制次数，推荐时限仍然生效。一次批量读取计一次，并行请求分别计数，翻页和失败请求也计数。原生工具由 Agent 单独管理。 |

Recommender 最多补交一次，仍受原有时限约束。`submit_result` 不占 `maxToolCalls`。业务调用记录的 `metadata.memory.delivery` 给出各轮启动、会话续用和 Runtime 交付日志的写入次数、序列化字节数与耗时。根据 `callId` 和 `round` 在推荐调用的轨迹中查找 `usage.reported`，按后端上报的累计或增量口径核对 Token。后端未上报时，用量未知。

次数、大小和时限都填正整数，单次超时最多 `2147483` 秒。旧配置中的 `recommendation.config` 已移除。要换模型，请先配置对应的 Agent 绑定，再用 `agentRef` 引用。

## 补录已有实验

原实验关闭了 Memory、整理中断或想把记录整理到另一个库时，可以手动补录，无需重跑实验。

```sh
arsi memory backfill batch-01 --dry-run
arsi memory backfill batch-01
arsi memory backfill batch-01 --config ./memory.yaml --call "$CALL_ID"
```

先用 `--dry-run` 核对配置来源、库、共享仓库、实际分支、Agent 和待整理调用。预览不写库、不调模型、不访问 Git。本机库已绑定其他仓库或分支时，预览会在 `warnings` 中提示，跳过该库的处理状态检查，`pending` 留空。此时启动实验或正式补录都会报错停止。正式补录仅处理目标库中待整理的调用，不重跑业务步骤，也不调用 Recommender。

默认使用实验锁定的 Memory 配置。原实验关闭了 Memory 时采用内置默认值。`--config` 相对当前目录，整份替换本次配置。`CALL_ID` 取预览中的业务调用编号，可重复传 `--call`。补录遵守 `evidence` 和 `budget`，不受 `trigger` 或 `targets` 限制。

按 Ctrl+C 取消补录，命令以退出码 `130` 结束。未完成的调用保留为 `pending`。用相同配置和调用范围重试时，材料未变的调用可复用已完成的审核。

## 开启共享

要在多台机器间复用经验，让各自的 `memory.yaml` 指向同一个 Git 仓库的同一分支。`library` 选择本机库，`shared` 指定已有仓库的地址。只填 `shared` 时默认使用 `arsi-memory` 分支。要指定其他分支，在 `sharedBranch` 中填分支短名，省略 `refs/heads/` 前缀。设置 `sharedBranch` 时必须同时填写 `shared`。

**首次推送会上传所选库已有的全部主题、关联和仍被引用的完整依据。** 如果历史经验应留在本机，先选一个全新的库名。

```yaml
library: team
shared: git@github.com:my-team/my-project.git
sharedBranch: memory/team
```

```mermaid
flowchart LR
    G["Git · memory/team"] -->|"启动及整理前拉取"| M["三方合并"]
    M -->|"无冲突"| K[("本机库")]
    M -->|"冲突"| O["Organizer 核对依据"]
    O -->|"确认取舍"| K
    K -->|"无冲突时推送变更"| G
```

- 使用本机 Git 的非交互式 SSH 或 HTTPS 凭证。HTTPS 也可设置环境变量 `ARSI_MEMORY_GIT_TOKEN`。指定分支不存在时，首次推送会创建该分支。不要把令牌写进 URL 或 YAML。
- 每个分支各自保存一张经验图谱。一个本机库只绑定一个仓库和分支。要更换仓库或分支，请改用新的 `library`。需要把已有经验复制到新库时，见[离线传递](#离线传递)。
- 如果无法核实本机绑定，ARSI 会中止启动。确认绑定后，即使网络中断，也能继续在本机整理。
- 以上次同步为基准，不同发现独立合并。同一发现被改成不同内容时，由 Organizer 核对取舍。未解决的冲突会暂停推送，Git 失败时保留本机改动。即使没有待整理调用，补录也能同步手动编辑。
- 分支只保存 `experiences/` 和被引用的 `evidence/`，不上传 SQLite、整理状态或整个实验目录。远端已有的超限依据会保留并告警，超限的新依据会暂停推送。

### 离线传递

```sh
arsi memory export ./team.json --library team
arsi memory import ./team.json --library review
```

省略 `--library` 时使用 `default`。普通导入遇到同 ID 不同内容会整批拒绝。只有从未绑定共享仓库的本机库能用 `--replace` 整库替换。导入不改变各实验的整理状态。

## 浏览和编辑项目经验库

运行 `arsi dashboard`，进入 **Workspace → Memory**。检索优先展示单条发现命中全部词的结果，其次是同一条发现与主题或别名联合命中，最后是仅主题或别名命中。不同发现之间不会拼接命中。

下图使用演示数据。选择 `team`，搜索 `Concurrency 116`。别名命中第一个词，单条发现命中第二个词。勾选 **Matches only** 保留原编号，点击 **Evidence** 下的[执行日志](../assets/memory-evidence.png)核对条件。

![Dashboard 联合检索别名和发现，展示条件、建议、依据及双向关联](../assets/memory-search.png)

- 用 **New topic** 创建主题和首条发现，**Add finding** 补充发现，**Add link** 关联其他主题。入边到来源主题编辑。点 **Save changes** 保存到所选库。保存冲突时保留草稿，先对照最新内容。每个主题至少留一条发现。
- 在实验的 **Reflection & Memory → Memory** 查看每次整理的结果和待处理原因，点 **Open project Memory** 进入对应库。
- 在 **Call history** 打开 Agent，展开 [Injected findings 和 Agent lookups](../assets/memory-delivery.png)。**Recommender** 单独显示推荐时的查询。如果推荐被跳过或失败，可查看原因和 Agent 是否主动检索。交付记录只能证明收到经验，实际采用还要核对后续操作、候选差异和测量。

## 注意事项

- `evidence.view` 限制材料回查，经验正文仍在同库共享。训练和留出评测需要隔离时，请分库并使用不同仓库或关闭共享。公开只读 Dashboard 隐藏依据引用和编辑入口，经验正文仍可见。
- 优先比较实测模型、版本、硬件和负载。`updatedAt` 是编辑时间。
- 库位于 `.rsi/memory/<library>/`。同时省略 `shared` 和 `sharedBranch` 只暂停本次同步。以后重新开启会包含期间的本机改动。移除最后一个引用会在下次同步时从分支最新内容删除文件，Git 历史仍保留。
- 迁移旧配置时，从 `memory.yaml` 移除 `goal`、`directory` 和 `implementation.config.prompt`。整理时会结合实验描述、Policy 输入和可见的业务记录判断任务目标。
