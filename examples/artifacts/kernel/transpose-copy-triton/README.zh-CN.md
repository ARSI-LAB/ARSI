# Transpose-copy 算子优化

> [English](./README.md) | 中文

Triton-Ascend 用于在昇腾 NPU 上运行 Triton 内核。
本例使用 `policy.operator-search` 评测已封存的 Triton-Ascend 基线，生成并修复候选，
选择改进结果，再独立复测选中的源码。可选的硬件诊断用于驱动后续搜索轮次。
`application.kernel` 管理源码工作区，`proposer.operator` 提出修改，
`summarizer.operator` 记录每次尝试的结果，
Recipe 将评测绑定到 RSI 插件 `evaluator.operatorbench`。该插件处理 `evaluate` 和 `profile`
时，都通过 Evaluator SDK 调用 `kernel` benchmark 和 `kernel-replay` solver，并将结果记录为 RSI Measurement。
策略在搜索前用 `full-call` 协议回放冻结基线，若精度检查失败则终止实验。搜索结束后再回放排名第一的候选。
[task/replay.py](./task/replay.py) 准备录制调用并校验返回结果。

任务接收形状为 `[381, 51200]` 的 FP16 张量，返回形状为 `[381, 80, 80, 8]`、
内存连续且独立存储的 FP16 张量，并保持输入不变。计算过程先调整形状，再交换两个
空间轴，最后将转置视图复制为连续内存。
固定用例使用种子 42，数值容差为零。入口为 `kernel_function`，
[参考实现](./task/problem.py)在搜索期间保持不变。[任务契约](./task/task.json)规定输入输出的形状、类型和存储要求，同时声明 `replay.py`，用于准备 full-call 交付所需的录制调用。任务契约支持 FP16、BF16、FP32 和标量，输入可显式声明 `contiguous: false`；省略时保持连续输入。

## 配置与运行

本例通过 Recipe 的 `application.config.entryFile` 指定 `input.py`。改名时，移动基线文件，同步更新入口路径和对应的 Target 编辑规则。Agent 从 `context/sources/<sourcePath>` 读取只读副本。生成和修复时，Agent 在 `candidate/` 下直接修改 `editablePaths` 中列出的文件，并在最终回复中说明改动。

使用装有 CANN、torch、torch_npu、triton-ascend，以及锁定版本 Evaluator SDK
所需 profiling 依赖的 Linux NPU 主机。在私有环境配置中设置 `MODEL_NAME`、
`MODEL_ENDPOINT` 和 `MODEL_API_KEY`。
本地 Evaluator 以评测账户的文件和进程权限运行候选 Python。
因此，只在此模式下运行可信候选，并将其他凭据和私有文件放在评测账户的访问范围之外。

普通评测时，Evaluator 导入内核入口并确认它可调用，入口也可通过别名提供。将 `benchmark.config.profiling.enabled` 设为 `true` 可在普通评测时采集性能数据。即使该字段为 `false`，Policy 显式发起的 profile 操作仍会采集新证据。

运行 [Recipe](./recipe.search.yaml) 前，替换其中 SDK Python 路径、embedding Python
路径、模型目录、身份文件、外部知识包和外部检索脚本的占位值。
[hardware-context.md](./hardware-context.md) 中的硬件描述应与所选设备一致。

该算子默认使用 ngo-agent 的 Triton-Ascend 优化指导。Policy 通过 `bindings.proposer.config.promptsDirectory` 提供五份提案提示词，
通过 `bindings.summarizer.config.promptFile` 提供独立的总结提示词。
本 Recipe 选择本地 [prompts-triton 目录](./prompts-triton)和[总结提示词](./prompts-triton/summarize.md)。
相对路径以 Recipe 所在目录为基准解析。提案器和评估器共用同一份基准任务目录。Memory 和 Reflection 复用 Recipe 的 `agent` 绑定和 `training` 证据视图。Memory 在每轮静态搜索和性能优化结束时运行。从性能优化第 2 轮起，每次进入新一轮时，Reflection 都会在提案前复盘累计证据。本示例通过 `reflection: true` 开启反思，可以修订提案器的 `historyWindow` 和 `embedding.similarityThreshold`，供本轮使用。参见 [Reflection 默认配置](../../../../src/policies/operator-search/reflection.yaml)。

自定义提案提示词目录必须包含 `diagnose.md`、`diagnose-metrics.md`、
`generate.md`、`generate-metrics.md` 和 `repair.md`。复制或部署本例时，
将 `prompts-triton/` 与 Recipe 一同保留。已安装的 RSI 包提供自己的默认提示词，
不依赖仓库中的 `examples/` 目录。

后端支持范围与联网能力由配置的 Application、Evaluator 和 Agent 决定。
只有所选 Agent 实际提供已授权的联网工具时，才适用提示词中的联网查询建议。
提示词内容参与分析身份校验；续跑冻结实验时，须保留所选目录及其内容。

知识包和检索实现单独部署。`embedding.resourcesDirectory` 指向知识包根目录，
其中包含 `knowledge/manifest.json` 及其声明的资源。
`embedding.retrievalScript` 指向由 `embedding.python` 执行的 worker。
Manifest 记录资源的 SHA-256 摘要。模型文件、资源、提示词和 worker 均参与身份校验。
缺少文件、摘要不匹配，或返回结果的身份与请求不一致时，插件会拒绝该输入或结果。

Manifest 使用 `schemaVersion: rsi.operator-knowledge/v1`；`resources` 条目包含
相对 `path` 和 `sha256`；`techniques` 与 `metrics` 数组的条目引用 `id`、
`document` 和 `example`。可选的 `guidelines` 指定清单内的一份文本资源。
将所选知识提供方的知识包和 worker 作为有明确版本的输入部署。

Worker 命令为 `<embedding.python> <embedding.retrievalScript> --request
<json-path> --response <json-path>`。请求使用 `rsi.operator-retrieval-request/v1`，
包含模型与资源的位置和摘要、CPU 编码选项、相似度阈值，以及静态 `issues`，
或带有 `mode: metrics` 的指标 `query`。响应使用 `rsi.operator-retrieval/v1`，
回传模型与资源身份，并提供 `matches`、`knowledgeContext`、`omitted`
和运行时版本信息。匹配结果引用清单内的技术条目及其文档、示例摘要。
插件校验该边界，并记录 worker 自身的摘要。

Embedding 身份文件使用 `rsi.operator-embedding-identity/v1`，包含带 `id`
和不可变 `revision` 的 `model` 对象；`encoding` 对象包含
`queryPromptName: query`、`normalizeEmbeddings: true`、`device: cpu` 和
正整数 `batchSize`（例如 `32`）；`files` 清单记录相对路径与 SHA-256 摘要。

```bash
# Install locked dependencies and build the CLI.
pnpm install --frozen-lockfile
pnpm build
# Check the Recipe before starting a device run.
pnpm arsi doctor examples/artifacts/kernel/transpose-copy-triton/recipe.search.yaml
# Run with the matching HTTP timeout settings, then inspect the saved result.
node --import ./examples/artifacts/kernel/transpose-copy-triton/http-timeout.mjs dist/src/entries/cli/main.js run examples/artifacts/kernel/transpose-copy-triton/recipe.search.yaml --id transpose-copy-search-001
pnpm arsi show transpose-copy-search-001
```

运行命令预加载 [HTTP 超时配置](./http-timeout.mjs)，使客户端等待响应头及响应体数据的超时与 Recipe 的单次模型请求时限一致。如果模型端点经过缓冲代理，还需按部署情况调整代理超时，以允许该等待时间。设备编号由 `benchmark.config.device` 指定。

续跑时使用原实验 ID 再次执行 `run`，并添加 `--resume`。Policy 步骤和插件 contract 需要兼容，未完成步骤使用传入的 Recipe 和当前实现。
已完成步骤会复用已记录结果。
运行数据存放于 `.rsi/`。

Recipe 只选择正确且平均延迟降低超过 2% 的候选。`finalValidity` 记录交付决定，
`finalTimingStable` 检查基线与候选的 full-call 均值差是否不超过二者均值的 5%。
这些结论只适用于所记录的协议；可靠加速需要在真实设备上重复测量。
安排重复测量时，请考虑 Manager 按 Recipe 限制的操作调用次数、评测次数和时间预算。
预算耗尽后，通过标准失败与恢复路径停止执行。

## 搜索模式与限制

两种模式均由一个 `policy.operator-search` 编排。
将 `policy.config.metricsEnabled` 设为 `false` 时仅执行静态搜索；
保留本例的 `true` 时，在静态搜索后继续分析实测瓶颈。

静态搜索先评测基线，再诊断冻结源码并检索外部指导。
每次新尝试从阶段入口候选开始，修复则从失败候选开始。
正确但更慢的候选会被总结，但不会替换当前最佳候选。
接受一次改进后结束静态搜索；静态诊断为空时跳过候选生成。
如果初始诊断在补交轮次结束后仍不可用，静态搜索记录一次失败尝试，并以
`diagnosis-unavailable` 结束。上述三种情况都可以继续进入可选的指标阶段。

指标阶段采集当前最佳候选的 profile，分析实测瓶颈、检索指导，
并基于该候选生成新实现。每次接受改进后，在下一轮之前重新采集 profile；
没有接受改进时，复用未改变候选的诊断证据。
Profiling 不可用时停止指标阶段。诊断可返回 `no-new-hypothesis`，跳过检索和生成后停止搜索。
默认连续 3 轮指标提案为空时也停止；产生候选即重置这项独立计数。
两种模式都在完成总结并记录历史后晋升候选。补交后总结仍不完整时，实验报告交付错误并停止，
保留之前的最佳候选、已完成的测量和调用记录。搜索正常结束后，两种模式都用 full-call 协议回放选中的源码。

生成阶段提交合理、可测的候选，不要求提前证明提速，由正式评估和选择决定结果。
历史经验逐项包含 `text`、`basis`（`evaluation`、`agent-report`、`hypothesis`），
分别表示正式评估观察、Agent 自述和推断。指标诊断需填写有实际内容的文本，包括
`no-new-hypothesis` 的理由。业务工具会拒绝仅包含空白的诊断字段和经验文本。本地探测与静态解释仅供参考，
不能作为正式测量或整类实验的禁令。空编辑轮次没有候选计时证据。

| Recipe 设置                                                    | 示例值     | 含义                                                                                 |
| -------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------ |
| `policy.config.maxAttempts`                                    | `3`        | 静态尝试次数上限，取正整数。                                                         |
| `policy.config.repairLimit`                                    | `3`        | 每条无效候选链的修复次数上限，取非负整数。                                           |
| `policy.config.maxRounds`                                      | `10`       | 指标阶段轮数上限，取正整数。                                                         |
| `policy.config.maxNoImprovement`                               | `5`        | 上次接受改进后，未被接受的有效候选数上限，取正整数。                                 |
| `policy.config.maxConsecutiveNoChange`                         | `3`        | 连续空指标提案数上限，取正整数；产生候选后重置计数。                                 |
| `bindings.proposer.config.historyWindow`                       | `5`        | 提供给诊断与生成阶段的最近总结数量，默认 5；`0` 关闭近期历史注入，完整历史仍被保存。 |
| `bindings.agent.config.timeoutMs`                              | `1800000`  | 单次模型请求的上限（30 分钟）。                                                      |
| `bindings.proposer.config.modelRequestTimeoutMs`               | `0`        | 关闭提案阶段的时限，一个阶段可包含多次模型请求。                                     |
| `bindings.summarizer.config.modelRequestTimeoutMs`             | `0`        | 关闭总结阶段的时限。                                                                 |
| `bindings.proposer.config.embedding.timeoutMs`                 | `300000`   | 检索 worker 的时间上限，单位 ms；`0` 关闭此期限。                                    |
| `bindings.proposer.config.embedding.maxPayloadBytes`           | 省略       | 可选的单份外部检索 JSON 数据字节上限。                                               |
| `bindings.proposer.config.embedding.maxLogBytes`               | 省略       | 可选的检索 worker 单个输出流的字节上限。                                             |
| `bindings.proposer.config.embedding.similarityThreshold`       | `0.6`      | 检索匹配分数下限。                                                                   |
| `bindings.evaluator.config.benchmark.config.warmup` / `repeat` | `5` / `20` | 评测预热次数与计时重复次数。                                                         |
| `bindings.selector.config.minRelativeImprovement`              | `0.02`     | 合格候选平均延迟所需的相对降低比例。                                                 |

Manager 的预算为 4,096 次操作、65 次评测、12 小时总时长，另设 60 秒清理预留。每次 `evaluate`、`profile` 和 `full-call` 调用均计为一次评测。可按设备可用时间调整这些上限。

Proposer 的阶段和检索超时均接受 0 到 2147483647 的整数毫秒数。省略检索字节上限时，不限制对应维度。
Application 的 [Target](./target.yaml) 控制源码大小与修改字节数上限；
本例将两者显式设为 32,768 字节。授权更大源码时，提高或省略这些 Target 限制。

## Ascend 性能采集配置

SDK 与 CPU embedding 使用独立的 Python 环境，避免安装 embedding 依赖时
替换选定的 torch_npu/CANN 环境。外部检索 worker 的依赖与模型权重单独部署；
RSI 包不会在搜索过程中安装知识提供方或下载权重。

Recipe 选择 `benchmark.config.profiling.collection: Default`，预热 25 次，最多采集两次，
每次上限 300 秒。`benchmark.config.profiling.enabled: false` 关闭普通评测中的自动诊断；
Policy 的显式 `profile` 操作仍会启用采集，并强制关闭磁盘缓存。

详细采集要求所选 SDK Python 环境中具有可用的 `msprof` 和兼容的 `mstx` 模块。
先加载匹配的 CANN 环境；使用独立安装的 profiler 时，显式配置
`bindings.evaluator.config.benchmark.config.profiling.msprofBin`。
解释器、设备、采集模式及实际工具版本均须随运行证据保留。
可编辑的 hardware-context 模板不能代替实际观测的设备事实。

`Default` 采集 PipeUtilization、L2Cache 和 ResourceConflictRatio 三类 CSV 表，时间线证据标为不可用。
没有时间线证据时，无法判断流水线各阶段是否重叠、是否存在空闲间隔（气泡），也无法确认是否采用了双缓冲（Double Buffer）。双缓冲通过交替使用两个缓冲区，让数据传输与计算重叠。
需要可用 trace 证据时，显式选择 `PipeTimeline,Default`。
采集、清理、指标单位和证据校验由 SDK 负责；见锁定版本的
[NPU kernel 指南](https://github.com/ARSI-LAB/ARSI-Evaluator/blob/99392461cfdac9edb4ad2b49fa7c52a954125f1b/docs/users/benchmarks/kernel-npu.zh-CN.md)。

## 结果与验证

检查 Policy 输出中的 `bestCandidateRef`、`bestMeasurementRef`、
`finalMeasurementRef`、`finalValidity`、`finalTimingStable` 和 `stopReason`。
`attempts`、`metricsRounds`、`diagnosticRefs` 及历史引用保留搜索决策与证据。
没有候选优于基线时，已完成实验可以保留基线。

Selector 优先检查标记为 `prerequisite: true` 的约束，与 Recipe 中的排列顺序无关。测得 `candidateValid: 0` 时跳过耗时比较，Policy 可进入修复流程。普通约束未通过时，决策仍保留实测目标值供后续反馈使用。

`candidateValid` 表示正确性，`latencyMeanMs` 是候选的平均设备延迟，
`speedupVsReference` 比较候选与数学 PyTorch 参考。
要证明优化了原始 kernel，须在相同任务、协议和环境下比较原始与选中 kernel；
仅凭相对 PyTorch 的比值不能证明这一收益。

离线软件检查使用 `pnpm check` 和 `pnpm check:package`。
这些检查使用受控 worker，不能证明真实 NPU 上的正确性或性能。
`doctor` 检查配置和适用的本地前提；真实运行还须验证设备就绪、严格正确性、计时证据和资源清理。
导出实验时，保留 `.rsi/` 中的 Manager 事实及引用的不可变产物，
包括 SDK run ID 和原始证据。仅保留摘要或选中的源码不足以恢复或审计。
凭证不得放入共享示例或导出的记录。

## 任务来源

本例随附[基线源码](./baseline/input.py)和[任务文件](./task/)，运行时直接读取这些副本。
除将换行符从 CRLF 统一为 LF 外，原文件内容和声明均予保留。

| 原始文件     | 原始字节 SHA-256                                                   | 随附 LF UTF-8 文件 SHA-256                                         |
| ------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `input.py`   | `de4a94cc5092f5260b414609af0f34e4c12b5db4e1bedc0b78d18de2913c6d81` | `cfbd24fab79b29be38e9c4ebdd4298be60310ad5c9db31bfdcf3f245fd973bd8` |
| `problem.py` | `1ae6e43d88d15ca0a6211662d2978dc59b8b1cc04c81f32df25b7140c64aecd8` | `8e4afaa3a4dde97a95f65dec490402cd2f93103af9c0201800f53883414f8f6a` |
| `test.py`    | `045f9d743e59fd97624885eec3fa894b9496820c3f8494208d594eb01f943dfe` | `407feea703eb23bc7eff8757edff5928841c1e76d29e205fd81f13ecea21a796` |

随附 `test.py` 记录原始行为。实际正确性与计时以 SDK 的冻结参考和严格检查器为准。
