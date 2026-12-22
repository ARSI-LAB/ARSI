# Memory 使用指南

[English](memory.md) | 简体中文 · [快速入门](../getting-started_zh.md)

Memory 把实验中的发现、适用条件和依据保存在项目经验库。后续 Agent 可以在动手前收到相关发现，也可以自己检索。例如，遇到显存不足时，先查当时的并发数和批大小，再决定是否沿用建议。

## 快速开始

Recipe 省略 `memory` 时沿用 Policy 的 `defaults.memory`。**两处都省略时，自动整理和主动推荐默认开启，使用本机 `default` 库。** 使用内置配置无需新建文件。

| 需求 | 在 Recipe 顶层设置 |
| --- | --- |
| 显式开启 | `memory: true`，优先复用 Policy 指定的配置文件 |
| 全部关闭，避免额外模型调用 | `memory: false`，同时关闭整理、推荐和 Memory 工具 |
| 换库或调整行为 | `memory: { configFile: ./memory.yaml }`，整份替换 Policy 的配置文件 |

例如，只让 `proposer` 接收经验，每两轮整理一次。在 Recipe 旁新建 `memory.yaml`，并使用上表第三种写法。绑定名以所用 Policy 为准。

```yaml
library: batch-tuning
targets: { include: [proposer] }
trigger: { on: loop, every: 2 }
```

在项目目录执行以下命令。先按 [配置指南](configuration_zh.md) 准备支持工具调用的 Agent。`doctor` 检查配置和前置条件，`run` 会实际调用模型。

```sh
arsi doctor ./recipe.yaml
arsi run ./recipe.yaml --id batch-01
arsi dashboard
```

## 经验如何产生和使用

### 整理实验记录

```mermaid
flowchart LR
    P["待整理调用 · pending"]
    P --> L["Lead 分配任务"]
    L --> A["Analyzer 核对证据"]
    A --> O["Organizer 合并与纠错"]
    A --> K[("项目经验库")]
    O --> K
```

- 每批结束后，Runtime 按实验 ID 和业务 `callId` **登记调用**。失败调用也保留，重试和子 Agent 轨迹归入原调用。原始记录留在 `.rsi/experiments/<id>/`。
- 内置 [Dreaming Policy](../../../src/policies/memory/dreaming.yaml) 允许跨轮对照，最多并行执行 4 个 Analyzer。每个主题可以有别名、多条独立发现和带理由的有向关联。每条发现有稳定 ID，可附条件、建议和完整可见依据。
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
    R->>A: 原任务、入选发现或检索提示、只读工具
    A->>K: 按需补查反例和依据
```

Runtime 只接受本次推荐已读到的 ID，按顺序去重并注入原文。每个主题首次出现时注明注入数和总数。推荐关闭、超时、失败或无结果时，接入的 Agent 仍可用四个只读工具。

| 工具 | 用途 |
| --- | --- |
| `memory_search` | 空格分词检索，每页最多 5 个主题。省略查询词可浏览全库。 |
| `memory_read` | 按 `id` 读一个主题，或传 `ids` 一次读 1–5 个不同主题，查看全部发现和关联。 |
| `material_read` | 用发现中的 `ref` 读取依据，可用 `offset` 和 `limit` 按行查看，首行为 1。 |
| `material_grep` | 用正则表达式搜索同一份可见依据，运行环境需要 `rg`。 |

## 配置 memory.yaml

所有字段均可省略。相对路径从声明它的文件所在目录解析。下例关闭主动推荐，保留自主查询，只整理训练步骤的纯执行材料。将 `train` 换成实际步骤 ID。

```yaml
recommendation: false
trigger: { on: after-step, step: train }
evidence:
  view: execution
  includeSteps: [train]
budget: { timeoutSeconds: 300 }
```

| 配置项 | 默认值和用法 |
| --- | --- |
| `library`、`shared` | 本机库名默认 `default`，只能填单个目录名。省略 `shared` 时本次不访问 Git。 |
| `targets.include`、`targets.exclude` | 用调用 Agent 的业务绑定名，先包含再排除。默认全部接入，`include: []` 不接入任何业务绑定。已启用的 Reflection 自动接入。 |
| `trigger.on`、`trigger.every`、`trigger.step` | 默认 `loop`，每 `1` 轮顶层循环整理一次。`after-step` 必须指定唯一串行步骤，不能选并行 `foreach` 分支内的步骤。指定循环本身时，退出整个循环计一次。 |
| `evidence.view` | `training` 默认允许训练反馈和执行材料。`training-summary` 只提供训练反馈汇总。`execution` 只提供纯执行材料。 |
| `evidence` 下的 `includeSteps`、`excludeSteps`、`includeBindings`、`excludeBindings` | 用步骤 ID 或绑定名数组限定整理来源，排除优先。`targets` 只控制谁收到经验。 |
| `evidence.maxMaterialBytes` | 默认 `262144` 字节。按每份完整材料的名称、视图和正文计算。超限可查阅，不截断入库。 |
| `goal` | 非空 UTF-8 目标文件路径。省略时使用[内置目标](../../../src/plugins/memory-agent/goal.md)。 |
| `implementation.contract`、`implementation.ref` | 默认 `contract.memory` 和 `memory.experience`。替换插件时需实现同一契约并完成注册。 |
| `implementation.config` 下的 `policyRef`、`agentRef` | 内置插件默认运行 `policy.memory.dreaming`。`agentRef` 可指定已声明的 Agent 绑定。省略时复用唯一 Agent，否则用 `agent.pi`。 |
| `budget.timeoutSeconds` | 单次整理的额外时限，默认不另设。仍受实验预算约束。 |

**实验正常结束时会再检查一次剩余调用**，没有顶层循环或尚未达到 `every` 时也一样。与最后一次触发重合时只执行一次。常规触发跳过材料未变的失败或漏分配调用，结束时补试一次。

### 单独调整主动推荐

`recommendation` 省略、设为 `true` 或对象都会开启推荐。下例给 `agent.pi` 换用轻量模型，只覆盖推荐的同名后端字段。模型名请换成服务实际提供的名称。

```yaml
recommendation:
  limit: 6
  timeoutSeconds: 60
  maxToolCalls: 4
  config: { model: your-lightweight-model }
```

默认 `limit: 12` 条发现、`timeoutSeconds: 600` 秒、`maxToolCalls: 6` 次。推荐最多占原任务剩余时间的一半。批量读取计一次，翻页和失败请求也计数。`config` 默认复用整理所用的 Agent 配置。次数、大小和时限都填正整数，单次超时最多 `2147483` 秒。

## 补录已有实验

```sh
arsi memory backfill batch-01 --dry-run
arsi memory backfill batch-01
arsi memory backfill batch-01 --config ./memory.yaml --call "$CALL_ID"
```

先用 `--dry-run` 核对配置来源、库、共享仓库、Agent 和待整理调用。预览不写库、不调模型、不访问 Git。正式补录仅处理目标库中待整理的调用，不重跑业务步骤，也不调用 Recommender。

默认使用实验锁定的 Memory 配置。原实验关闭了 Memory 时采用内置默认值。`--config` 相对当前目录，整份替换本次配置。`CALL_ID` 取预览中的业务调用编号，可重复传 `--call`。补录遵守 `evidence` 和 `budget`，不受 `trigger` 或 `targets` 限制。

## 开启共享

**首次推送会上传所选库已有的全部主题、关联和仍被引用的完整依据。** 如果历史经验应留在本机，先选一个全新的库名。将以下两项写入 `memory.yaml`，换成已有仓库地址。

```yaml
library: team
shared: git@github.com:my-team/my-project.git
```

```mermaid
flowchart LR
    G["Git · arsi-memory"] -->|"启动及整理前拉取"| M["三方合并"]
    M -->|"无冲突"| K[("本机库")]
    M -->|"冲突"| O["Organizer 核对依据"]
    O -->|"确认取舍"| K
    K -->|"无冲突时推送变更"| G
```

- 使用本机 Git 的非交互式 SSH 或 HTTPS 凭证。HTTPS 也可设置环境变量 `ARSI_MEMORY_GIT_TOKEN`。首次推送需要创建 `arsi-memory` 分支的权限。不要把令牌写进 URL 或 YAML。
- 同一仓库对应一张共享图谱，本机库名可以不同。以上次同步为基准，不同发现独立合并。同一发现被改成不同内容时，由 Organizer 核对取舍。未解决的冲突会暂停推送，Git 失败时保留本机改动。即使没有待整理调用，补录也能同步手动编辑。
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
- 优先比较实测模型、版本、硬件和负载。`updatedAt` 是编辑时间。主题命中、更新时间或引用次数都不能证明结论适用于当前任务。
- 库位于 `.rsi/memory/<library>/`。省略 `shared` 只暂停本次同步。以后重新开启会包含期间的本机改动。移除最后一个引用会在下次同步时从分支最新内容删除文件，Git 历史仍保留。
- 迁移旧配置时，移除 `directory` 和 `implementation.config.prompt`，改用 `library`、`goal` 和新的触发方式。旧实验的快照命令不管理当前经验库。插件资源修订见 [Reflection](reflection_zh.md)。
