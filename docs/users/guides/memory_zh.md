# Memory 使用指南

[English](memory.md) | 简体中文 · [快速入门](../getting-started_zh.md)

Agent 获得 Memory 工具后，ARSI 会在每次新建 Agent 会话时简短介绍它实际可用的工具。Agent 自行决定是否、何时以及如何查阅本次实验的尝试或跨实验经验，可以不查询就完成任务。应用开发者无需修改业务提示词或 Skill。

这段说明会占用少量输入 Token，不会额外调用模型。同一会话恢复补交时不会重复发送。ARSI 不会自动附上历史记录、推荐结果或与 Watchdog 故障匹配的修复建议。工作区指令和原生评测反馈保持原样。Memory 关闭或 Agent 没有访问权限时，不发送说明。

## 第一次使用

新实验使用支持工具的 Agent 时，TypeScript Policy 和 Greedy 简写 Recipe 都默认开启 Memory。省略 `memory` 即可沿用 Policy 设置，无需新建 `memory.yaml`。没有 Agent 或只用纯文本 Pi 的策略默认关闭。已有实验恢复时沿用锁定的设置。

混用多个 Agent 时，纯文本 Pi 也不会收到 Memory 工具或能力说明。如果只有纯文本 Pi，又希望记录 Session，请在 Policy 的 `defaults.memory` 中设置 `dreaming: false`。Dreaming 需要支持工具的 Agent。

默认情况下，Dreaming 会在实验正常结束时检查是否有材料需要整理，可能产生模型费用。在 Recipe 中设置 `memory: false` 可完全关闭 Memory。

### 经验分类从哪里来

同一工作目录中的实验默认使用 `.rsi/memory/default/`。无需指定 `library` 或 `categories`。新库从空目录开始。Dreaming 首次发布有证据支持的发现时，Organizer 根据内容命名分类。没有可发布的发现时，目录保持不变。

如果下游项目已有分类，可在自己的 Policy 中指定首版目录。

```yaml
defaults:
  memory:
    categories: [Diagnostics, Validation]
```

`categories` 只在经验库还没有版本时生效。后续实验沿用当前目录，不会重置 Organizer 或人工修改过的分类。需要隔离示例和正式实验时，请使用不同的项目目录或显式选择独立的 `library`。已有命名库不会自动并入默认库。

### 运行实验

[配置支持工具调用的 Agent](configuration_zh.md)，在项目目录执行以下命令。

```sh
arsi doctor ./recipe.yaml
arsi run ./recipe.yaml --id batch-01
arsi dashboard
```

### 只记录和查询，关闭自动整理（可选）

在自己的 Policy 中设置以下默认值，保留 Session 记录和按需查询。如果已有 `defaults.memory`，把 `dreaming: false` 添加到同一个映射中。

```yaml
defaults:
  memory:
    dreaming: false
```

要恢复自动整理，请移除 `dreaming: false`。如果移除后 `memory` 为空，请一并删除这个键。默认情况下，实验正常结束时可以整理并发布长期经验。**另开一次实验**，选择同一经验库即可读取发布的版本。若还想查 `batch-01` 的原始记录，在新实验的 Memory 配置中加上 `history: [batch-01]`。只指定库名不会授予其他实验原件的访问权。

## 经验如何产生和使用

| 范围           | 保存什么                                                                               | 费用                                                                                              |
| -------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Session Memory | 每次调用尝试、候选和测量引用、可选笔记、Reflection 已生效的修改决策、Watchdog 恢复结果 | 框架从现有记录生成目录和预览，默认写入和维护目录额外模型调用数和模型 Token 均为 0。               |
| Global Memory  | 跨实验复用的主题、发现、适用条件和不可变证据                                           | Dreaming 需要调用模型。普通读者不启动推荐模型，简短的能力说明、工具定义、查询和回包会占用上下文。 |

### 沿引用查回原件

每个 Session 在 `.rsi/experiments/<id>/memory/sessions/<sessionId>/` 下有 `index.md`、`calls.jsonl` 和 `refs.json`。调用表列出绑定、路径、状态、输入和输出引用。笔记列出来源、编号、关联对象和 Preview。框架直接从已记录文本中取预览，合并空白并截断，无需模型写摘要。

短编号只在一个实验的一个 Session 内有效。后续 Session 可以引用早先的确切测量。例如，打开 `K1` 找到比较基准，沿引用查看 `M1` 和 `C1`。先核对测量的 `candidateRef` 和 `callId`，再核对候选的 `parentRef` 和 `artifactRef`。重试有单独的尝试编号。即使 `E2` 恢复成功，`E1` 仍指向首次执行。要判断当时使用的版本，查看该次回执里的修订引用。

重放和重建目录都沿用已保存的映射。映射丢失或冲突时，对应引用不可用，框架不会改查最近一次尝试。保留实验时要一并保留映射和原始产物。

### 只查询任务需要的内容

| 工具            | 参数示例                                                         | 返回内容                                                                                                               |
| --------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `session_index` | `{}` 或 `{"list":true}`                                          | 当前目录或可见 Session 列表。传 `sessionId` 可以查看其他轮次。                                                         |
| `session_query` | `{"sessionId":"round-4","outcome":"rejected"}`                   | 匹配的记录。支持 `binding`、`keyword`、`status`、`source` 和 `outcome`。                                               |
| `session_query` | `{"sessionId":"round-4","id":"P1","view":"diff"}`                | 相对父本的实际差异。省略 `view` 读取详情，使用 `view: "materials"` 列出材料，再传 `material` 读取一份。                |
| `global_index`  | `{"category":"Evaluation & Debugging"}`                          | 本实验绑定版本的目录。可用 `keyword` 搜索，用 `page` 翻页。                                                            |
| `global_query`  | `{"model":"HSTU","hardware":"910B4"}`                            | 跨主题查发现。可叠加 `topic`、`keyword`、`framework`、`dtype`、`shape` 或 `environment`。传 `findingId` 展开完整发现。 |
| `global_query`  | `{"topicId":"I09","evidenceId":"E01"}`                           | 已保存的证据快照和完整来源引用。                                                                                       |
| `global_query`  | `{"topicId":"I09","candidateId":"C13"}`                          | 关联的证据编号、快照模式、跳过的文件数和一页文件路径。                                                                 |
| `global_query`  | `{"topicId":"I09","candidateId":"C13","path":"model/hstu.py"}`   | 单个源码文件的一页内容。加 `file: true` 可在预算内获取临时副本。                                                       |
| `global_query`  | `{"source":"history","experimentId":"batch-01","keyword":"P99"}` | 授权实验的原始记录。查详情时同时传 `experimentId`、`sessionId` 和 `id`。                                               |

有后续内容时，沿 `nextPage` 或 `nextOffset` 继续读取。查询 Session 详情或 Global 证据时，可以传 `file: true` 获取证据上限内的临时副本。框架在 Agent 回合结束时清理副本。原生文件系统权限仍由后端决定，详见 [Agent 权限](configuration_zh.md#agent-权限)。

框架先限定分支、可见时间和证据权限，再匹配过滤条件。并行分支看不到彼此刚产生的内容，后续调用可以查已交付的工作。仅开放执行材料时隐藏分数、选择结果和自由文本笔记。主题摘要可能泄露受限发现时也会隐藏。实验启动时绑定 Global 版本和授权历史快照。获准读取原实验的新读者可以在 `pendingReview` 和 `newMeasurements` 中看到相同候选后来补入的测量。修订判断前，用 `source: "history"` 沿引用复核。

### 按需共享候选源码

在本地 Dashboard 点击经验正文中有链接的候选编号，例如 **C13**。打开 **Changes** 或 **Evaluation** 核对引用的记录。点击 **Files** 查看已保存的源码列表，按路径筛选后选择文件才会加载内容。公开只读模式隐藏证据。

Agent 可以给 `global_query` 传入 `findingId` 查看 `candidateLinks`，再用上表中的主题和候选编号查询。给主题传入返回的 `evidenceId` 可以读取变更或评测记录。如果多个来源使用相同的短编号，在候选查询中加上选定的 `evidenceId`。来源有歧义时不能直接读取文件。采用经验前应先核对证据和适用条件。

需要附带源码时，在发布方实验的 Memory 配置或补录配置中加入以下设置。

```yaml
evidence:
  view: training
  candidateSnapshots: full
```

- 省略 `candidateSnapshots` 时默认不采集源码。旧版的结构化 diff 和评测记录仍可以提供关联。新增文件的 diff 可能包含完整源码。需要补齐缺失的快照时，开启采集后从原实验重新补录。
- `changed` 保存相对父候选新增或修改的合规文件的完整当前内容。`full` 还保存未修改的源码。采集范围限于已核验的训练证据涉及的候选，只读取封存的实验产物。
- 采集范围包括 UTF-8 源码、脚本、补丁和 Markdown。跳过二进制文件、隐藏路径、权重、数据集、缓存目录和不支持的格式。沿用 Memory 脱敏规则并标记内容有变化的文件。共享前应检查源码，快照可能包含专有代码，无法保证仅凭快照就能复现实验。
- 内容相同的文件只保存一次。每个文件和索引均受单份证据大小限制，采集总量也受证据预算限制。通过 `omitted` 和 `snapshot` 确认覆盖范围。即使快照缺失，原证据依然可读。
- 导出和 Git 共享都会携带引用的索引及文件。在共享分支启用前，请确认接收端版本支持候选快照。接收方无需原实验即可读取保存的文件，原始历史权限保持不变。只有明确请求单个文件时，查询才返回源码。

### 在 TypeScript 中划分 Session

没有标记时整个实验使用 `default`。checkpoint 保留打开的 Session，不自动换轮。以已知父本和对照测量为例，在 [TypeScript Policy](writing-policies_zh.md) 的 `run` 内可以调用下面的函数。

```ts
import type { PolicyContext } from 'arsi/policy';

async function proposeRound(
  ctx: PolicyContext<{ proposer: 'contract.proposer' }>,
  parentRef: string,
  incumbentMeasurementRef: string,
) {
  await ctx.session.start('round-4');
  await ctx.memory.write({
    id: 'comparison-base',
    text: 'Compare against the parent retained in round 3.',
    refs: [parentRef, incumbentMeasurementRef],
  });
  const result = await ctx.invoke('proposer', {
    parent: parentRef,
    goal: 'Reduce latency without a tail regression.',
    evidenceRefs: [incumbentMeasurementRef],
  });
  await ctx.session.end();
  return result;
}
```

写 Policy 笔记前，请等待所需调用返回。Session 名称可以重复，每次开始时分配新 ID，不可嵌套。若存在待续接的 Session 且希望继续，可用 `await ctx.session.resume(ctx.session.resumable.id)` 创建新的执行尝试。`ctx.memory.write` 追加 `PolicyMemory`，接收本实验的候选和测量完整引用。未处于显式 Session 的调用进入 `default`。

笔记继承写入者已收到的所有结果和业务拒绝消息的可见范围，即使 `refs` 未列出这些来源也一样。无权查看这些内容的读者无法通过编号、预览或关键词读取该笔记。引用校验失败后可修改引用并沿用原编号。重复提交相同编号和内容时保留原笔记及其可见范围。编号相同但内容冲突时拒绝写入。写入中断后，只有完全匹配的记录才能确认本次写入。Policy 写入结果无法确认时，Runtime 会停止执行，等待恢复。

## 配置 Memory

Recipe 省略 `memory` 时继承 Policy 的 `defaults.memory`。`memory: true` 显式开启并沿用 Policy 的内联设置或配置文件。默认证据视图为 `training`，每份新材料上限为 262,144 字节。

在 Policy 内联该流程特有的约束。例如，Harness² 只使用执行材料，并禁止最终选择器查询 Memory。

```yaml
defaults:
  memory:
    evidence: { view: execution }
    targets: { exclude: [selector] }
```

Policy 也支持 `memory: { configFile: ./memory.yaml }`。内联设置和 `configFile` 只能选一种，资源路径相对于声明它的文件解析。Recipe 只接受布尔值或 `configFile`。Recipe 指定的文件会整体替换 Policy 的 Memory 设置，请保留需要的证据过滤和权限限制。

- Organizer 可调整分类和摘要、移动发现或合并主题。按解决的问题归类，在适用条件中记录模型和硬件。
- `targets.include` 和 `targets.exclude` 控制获得工具的业务绑定，`include: []` 表示不向业务绑定开放。另用 `evidence.includeBindings`、`excludeBindings`、`includeSteps` 和 `excludeSteps` 限制材料范围。步骤过滤匹配 `ctx.step` 的名称，嵌套时用斜杠分隔。`training-summary` 限制候选与反馈范围，`execution` 限制训练反馈。
- 所有写权限默认关闭。仅获授权的调用者收到 `write_session_note` 和一句可选写入说明。业务 Agent 追加 `AgentMemory`。Reflection 和 Watchdog 授权后可以另加笔记。框架只将生效的修改记为 Reflection 决策。查看这条决策需要具备所有来源调用的读取权限，包括此前 Session 中用于对比的调用。框架按事故记录和重放回执补全 Watchdog 恢复结果，不需要 Agent 写总结。笔记中的推测无法覆盖框架事实。
- 内置插件 `memory.experience` 使用 `policy.memory.dreaming`。通过 `implementation.config.agentRef` 指定使用已注册 Agent 的绑定。未指定时优先使用唯一符合条件的 Agent，否则使用默认 Pi Agent。Memory 使用独立实例，切换 Strategy 版本和实验重启后仍使用初始配置。替换插件需实现 [Memory 契约](../../../src/contracts/plugin-types/memory.ts)。

### 整理时机和频率

| Memory 触发配置                                           | 执行时机                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------ |
| 省略 `trigger` 或设置 `trigger: { on: policy-completed }` | 默认正常结束后一次，包含提前成功退出。省略 `every`。取消时不做收尾整理。 |
| `trigger: { on: session-completed, every: 3 }`            | 每正常完成三个 Session 执行一次。                                        |

配置定期触发后，实验结束时还会检查剩余变更。上次成功整理后材料快照不变就跳过，包括上次正常判断没有新发现的情况。早先 Session 后来补入测量时可以再次进入概览。显式补录允许重新查看相同材料。

Lead 先看到实验标识、可用的简短目标和指标，以及最多 20 个有变化的 Session 的统计。完整 Policy 输入和调用清单不随首条提示发送。Lead 可以通过 `session_index` 翻页查看所有可见 Session。没有任务也没有发现时只运行 Lead。直接提交发现时进入 Organizer。有委派时，多道问题可以共享部分 Session，也可以跳过其他 Session。每个 Analyzer 只读取分配给自己的 Session。只要有发现，Organizer 统一整理一次。每条发现都需要适用条件和实际读取详情获得的证据。引用不可用或交付格式错误时拒绝交付。未选中的材料不会被标成已核验。

`budget.timeoutSeconds`、`budget.evidenceBytes` 和 `budget.tokens` 作用于本次整理。原生调用可能在结束时才上报用量。Token 上限按包含缓存读取的总量判断，在继续派发和发布前检查。设置 Token 上限后，缺少用量时停止派发。演进记录分别提供 `knownTokens`、`unknownRounds`、`cachedInputTokens` 和 `uncachedTokens`。缺少缓存明细时保持未知。回包字节只作诊断，不重复计入 Token。中断后按已持久化的阶段回执恢复，已经确认发布的版本不会重复发布。

## 补录已有实验

```sh
arsi memory backfill batch-01 --dry-run
arsi memory backfill batch-01
arsi memory backfill batch-01 --config ./memory.yaml --call "$CALL_ID"
```

先预览 `sources` 和使用的 Agent。实际补录可以调用模型并发布新版本。默认沿用实验保存的 Memory 配置和初始化时锁定的 Agent，后续修订更换业务 Agent 不影响补录。补录可从已保存的制品还原 Agent 文件，无需原始 Recipe、Strategy 目录或 Harness 可执行文件。原实验关闭 Memory 时使用内置设置。`--config` 替换 Memory 配置，`--call` 限定复核范围。

## 开启共享

如需把已有命名库的经验并入项目默认库，例如从 `team` 库迁移，用 `arsi memory export ./team.json --library team` 导出，检查内容后执行 `arsi memory import ./team.json`。原有命名库会保留。旧 SQLite 经验库先用旧版 CLI 导出并保留备份，再导入新库。导入时忽略旧的关系边。`--replace` 会替换本地库，绑定 Git 的库不允许替换。

Git 共享可配置 `shared: git@github.com:my-team/my-project.git` 和独立分支 `sharedBranch: memory/team`。默认分支为 `arsi-memory`。各机器使用相同库名和分支。首次推送前检查主题和证据内容。共享内容包含 `catalog/index.json`、主题和被引用的证据。发生冲突时保留本地工作，解决冲突后再发布。旧格式迁移请使用新分支。

## 浏览和编辑项目经验库

Dashboard 展示主题、摘要、发现和证据。通过每次调用的 Memory 元数据区分是否获得工具、是否发起查询和是否收到内容。仅有阅读记录无法证明经验改变了决策。

Global 库位于 `.rsi/memory/<library>/`。`HEAD.json` 指向不可变版本，版本目录包含 `index.md`、`manifest.json`、`sources.json` 和 `topics/<id>.md`。证据存放在 `evidence/`。`I09/E01` 定位该版本主题中的一份证据，Session 的 `E1` 定位一次调用尝试。目录变更通过 Dashboard 或经过校验的发布完成。手工改写已发布文件会使版本校验失败。
