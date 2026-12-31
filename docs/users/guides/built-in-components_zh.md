# 内置组件

[English](built-in-components.md) | 简体中文 · [快速入门](../getting-started_zh.md)

本指南介绍内置 Policy 和插件的用途及搭配，帮助你为实验选择合适的组件。

可通过以下命令查看当前可用的组件：

- `arsi catalog`：列出已注册的插件和 Policy ID。
- `arsi list plugins`：查看插件描述、契约及输入、输出和配置 Schema。
- `arsi list policies`：查看 Policy 描述、Schema、所需契约及符合契约的插件。

[内置注册表](../../../src/runtime/builtins.ts) 注册插件，并加载 [Policy 目录和共享源码清单](../../../src/runtime/builtin-policies.ts)。契约匹配表示接口兼容，选择插件时还需确认其功能是否适合当前任务。

## Policy

所有内置搜索 Policy 都使用 TypeScript Strategy。Recipe 通过 ID 选择策略。策略入口 `policy.ts` 声明 Schema、依赖契约、默认配置和执行逻辑。策略可以从 TypeScript 模块导入共享声明。Policy 自行管理 `maxRounds` 等搜索上限，在 Session 结束前将当前选择和搜索进度写入状态。Session 正常结束时自动进入安全点，Runtime 可以在此交接策略执行权。恢复从最近提交的状态开始，之后尚未提交的工作可能再次执行。

每个内置搜索策略都声明自己的输入 Schema。策略优先使用 `policy.input.candidateRef`，未指定时使用 Application 的初始候选。

每个内置策略的快照都包含策略目录。三个参数搜索策略还会额外包含[共享搜索模块](../../../src/policies/parameter/search.ts)。[WikiSkill](../../../src/policies/wikiskill/skill-search.ts) 和 [Gym RSI](../../../src/policies/gym-rsi/skill-search.ts) 各自维护搜索循环和提案提示词。修改其中一个策略导出的搜索代码或提示词，不会影响另一个策略。

各 Policy 的配置和运行方式见下表。

| Policy                                                         | 适用场景                                                                                                                     | 使用说明                                                                                                                                                                     |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `policy.harness2`（[论文](https://arxiv.org/abs/2610.14224)）  | 尝试多种 Agent 改进方案，按最终交付质量选择结果。`deliveries` 保存选中结果，`missingDeliveries` 列出未选出结果的任务及原因。 | [README](../../../examples/harness/dsh-harness2/README.md)                                                                                                                   |
| `policy.greedy`                                                | 先评测基线，每轮提出修改，仅在相同任务上得分提高时替换当前候选。                                                             | [示例](../../../examples/harness/README.zh-CN.md)                                                                                                                            |
| `policy.wikiskill`（[论文](https://arxiv.org/abs/2608.27454)） | 根据训练任务的经验持续改进 Agent 的 Skill。                                                                                  | [README](../../../examples/harness/dsh-wikiskill/README.md)                                                                                                                  |
| `policy.gepa`                                                  | 通过反馈驱动的变异和种群搜索优化模块化提示词。                                                                               | [README](../../../examples/harness/dsh-gepa/README.md)                                                                                                                       |
| `policy.parameter-agent`                                       | 先建立可测量的基线，再由 Agent 提出并验证推理引擎参数。                                                                      | [README](../../../examples/artifacts/inference/parameter-agent/README.md)                                                                                                    |
| `policy.parameter-grid`                                        | 逐一尝试预设参数组合，选择更好的推理服务配置。                                                                               | [README](../../../examples/artifacts/inference/parameter-grid/README.md)                                                                                                     |
| `policy.parameter-optuna`                                      | 利用评测反馈搜索参数，在有限预算内优化推理服务性能。                                                                         | [README](../../../examples/artifacts/inference/parameter-tpe/README.md)                                                                                                      |
| `policy.operator-search`                                       | 结合正确性检查与性能反馈，优化 Triton-Ascend 和 Ascend C 算子。                                                              | [Triton-Ascend](../../../examples/artifacts/kernel/transpose-copy-triton/README.zh-CN.md) / [Ascend C](../../../examples/artifacts/kernel/bias-gelu-ascendc/README.zh-CN.md) |
| `policy.gym-rsi`                                               | 满足约束且验证分数持平的候选可以晋级。Gym 在保密集上要求候选相对原版的提升严格大于 `minDelta`。                              | [README](../../../examples/harness/dsh-gym-gaia/README.md)                                                                                                                   |

GEPA 会为每次提案保存父候选的测量引用。重试时会复用已交付的测量。交付前中断的采样可以再次执行，所有尝试的开销都会计入预算。

Agent、Grid 和 Optuna 都会在搜索前评测初始配置一次。请提供能正常启动的配置，并为基线预留一次 evaluation run。基线评测失败时，实验停止。

`policy.parameter-agent` 按顺序直接调用 `evaluator.inferencebench` 评测每个候选。已确认且完成清理的启动失败记为失败 Measurement，并拒绝该候选；SDK 评测失败、取消、收集不完整或清理状态不明会停止实验。失败基线不能启动搜索。默认的 `selector.inference` 允许 Policy 在全部性能目标达成前保留有改善的候选。输出始终保留当前最优版本的 `candidateRef` 和 `measurementRef`，由 `candidateFeasible` 表示其是否满足配置的约束；即使 `status` 为 `no-feasible-configuration`，这些引用也会保留。

## Loop 组件

| 角色        | 内置组件                                                | 用途                                                                  | 常用场景                                                                                                                                 |
| ----------- | ------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Application | [`application.harness`](#application)                   | 管理 Harness 的文件版本和运行实例。                                   | 优化提示词、Skill 和 Agent 代码。                                                                                                        |
| Application | [`application.inference`](#application)                 | 管理推理服务的配置版本和运行实例。                                    | 调整批处理、并发等服务参数。                                                                                                             |
| Application | [`application.kernel`](#application)                    | 管理 Triton-Ascend 和 Ascend C 算子源码版本与评测工作目录。           | 优化 NPU 算子代码。                                                                                                                      |
| Proposer    | `proposer.agent`                                        | 根据优化目标和执行证据调用模型修改文件。                              | 改进提示词、Skill 或代码。                                                                                                               |
| Team | `team.roster` | 返回当前专家 ID、分工、模型档位和名单摘要值。 | Reflection 调整分工，Policy 负责调度。 |
| Board | `board.shared` | 在同一次实验中发布和读取短消息。 | 专家独立探索时分享假设、提问或回复。 |
| Proposer    | `proposer.operator`                                     | 根据源码分析、评测或性能分析结果生成和修复算子候选。                  | 迭代改进算子实现。                                                                                                                       |
| Proposer    | `proposer.grid`                                         | 按预设取值逐一生成参数组合。                                          | 取值有限、组合较少的参数搜索。                                                                                                           |
| Proposer    | `proposer.optuna`                                       | 通过 Optuna 提出参数组合并接收评测反馈。                              | 在有限预算内逐步调优。                                                                                                                   |
| Proposer    | `proposer.pareto-evolution`                             | 通过反馈提案、Pareto 采样和基于血缘的交叉演化提示词模块。             | 根据训练与验证任务的反馈优化提示词。                                                                                                     |
| Evaluator   | `evaluator.agentbench`                                  | 运行 Agent 基准任务并保存得分与执行证据。                             | 检验提示词、Skill 或代码修改的效果。                                                                                                     |
| Evaluator   | `evaluator.inferencebench`                              | 对推理服务执行基准测试，测量吞吐量、延迟等指标。                      | 比较不同服务配置的性能。                                                                                                                 |
| Evaluator   | `evaluator.operatorbench`                               | 通过 Evaluator SDK 检查算子正确性、测量耗时，并按需采集性能分析数据。 | 判断算子修改是否正确、是否更快。                                                                                                         |
| Evaluator   | `evaluator.gym`（`mode: evaluate`）                     | 向 Gym 发送候选目录、摘要和类型，并记录测量结果。                     | 在 Gym 管理的训练或验证 split 上测量 Harness 候选。                                                                                      |
| Evaluator   | `evaluator.gym`（`mode: promote`）                      | 在 Gym 锁定 holdout 上比较冻结候选与 incumbent。                      | 在搜索结束后执行严格提升的发布门禁。                                                                                                     |
| Selector    | `selector.metric`                                       | 按指定指标及约束比较候选。                                            | 依据成功率、吞吐量或延迟等数值选择更优版本。                                                                                             |
| Selector    | `selector.inference`                                    | 先改善约束违反程度，再在目标范围内优化主指标。                        | 优化推理性能，并保留逐步接近延迟目标的有效进展。                                                                                         |
| Selector    | `selector.artifact`                                     | 让模型按评审标准比较匿名展示的报告等交付内容。                        | 用 `select` 提交胜出标签，在最终回复中说明理由。存储的交付物归档超过 64 MiB 时，预览提取前就会报错并中止比较，即使报告本身符合预览预算。 |
| Agent 后端  | [`agent.pi`](configuration_zh.md#pi-后端)               | 通过 Pi 执行提案生成、内容评审和经验总结等任务。                      | 使用自选模型服务驱动优化流程。                                                                                                           |
| Agent 后端  | [`agent.codex`](configuration_zh.md#原生-cli-后端)      | 通过本机 Codex 执行提案生成、内容评审和经验总结等任务。               | 配置 [ARSI 的 Codex 会话目录](configuration_zh.md#codex-会话目录)。                                                                      |
| Agent 后端  | [`agent.claudecode`](configuration_zh.md#原生-cli-后端) | 通过本机 Claude Code CLI 执行 Agent 任务。                            | 用原生 Skills 和子 Agent 执行编辑任务。                                                                                                  |
| Agent 后端  | [`agent.dsh`](configuration_zh.md#原生-cli-后端)        | 通过官方 DSH headless CLI 执行优化 Agent 任务。                       | 复用 DSH 原生配置和工具。                                                                                                                |
| Agent 后端  | [`agent.opencode`](configuration_zh.md#原生-cli-后端)   | 通过本机 OpenCode V2 CLI 执行 Agent 任务。                            | 用原生模型配置和工具编辑候选文件。                                                                                                       |
| Agent 后端  | [`agent.trae`](configuration_zh.md#原生-cli-后端)       | 通过本机 TRAE CLI 执行 Agent 任务。                                   | 复用 TRAE 的模型配置和原生工具。                                                                                                         |

`proposer.agent` 默认使用 `evidenceView: execution`。设置 `evidenceView: training` 后，可从 `context/runs/` 读取脱敏轨迹，从 `context/measurements.json` 读取反馈及轨迹路径，从 `context/metrics.json` 读取指标值和单位。`training-summary` 保留反馈和指标，并提供有界执行预览。Memory 和 Reflection 默认使用 `training`，Harness² 显式选择 `execution` 以保持对评判结果盲测。详见 [Evidence](../concepts/architecture_zh.md#evidence)。

文件编辑型 Proposer 收到被截断的 JSON 训练摘要时，提供只读工具 `training_detail`。先查看 `itemSummaries` 的覆盖范围，再用原有的 `measurementRef` 和 `itemId` 查询单题明细。查询沿用训练授权和字节上限，不能提交提案。

[多专家调参示例](../../../examples/artifacts/inference/parameter-experts/README.md) 分别使用 `contract.team` 和 `contract.board`。在 `team.roster` 的 `members` 下用专家 ID 作键，至少保留一名专家。每名专家有分工 `focus` 和模型档位 `model`，默认用 `standard`，也可选 `reasoning`。示例为每个档位绑定 Proposer 和 Agent。Policy 在启动时和新版 Strategy 生效后读取名单并派工。`maxConcurrentExperts` 默认取当前专家数。Reflection 默认关闭，启用后可以修改整个 Strategy。

示例 Recipe 设两个并发名额。两位领域专家分别从执行与缓存、调度与组批入手。名额空出后，全局专家可以结合已有结果验证组合方案。`maxTrials` 统计已完成的候选比较，`maxAttempts` 限制 Proposer 调用总数。过期或重复提案消耗一次调用，释放预留的评测名额。短实验配置和复盘时机见[搜索与复盘](../../../examples/artifacts/inference/parameter-experts/README.md#search-and-review)。

使用 `proposer.agent` 默认编辑模式时，将 `boardRef` 指向已声明的看板绑定。支持工具调用的后端可以同时使用 `post_board({ content })`、`read_board({ limit })` 和已启用的 Memory 工具。每条留言最多 1,000 字符。默认返回最近 10 条，最多 20 条，限定在同一实验、看板绑定和证据视图内。看板调用成功后留言立即可见，即使专家最终没有提交候选也会保留。

`selector.inference` 与 `selector.metric` 使用相同的 `contract.selector-metrics` 接口和配置字段。尚有约束未满足时，只要所有约束的违反程度都不增加，且至少一项减小，就可以接受候选。违反程度完全相同时，主指标必须改善并超过配置的门槛。已满足的约束必须保持满足；全部达标后，在保持达标的前提下优化主指标，不再退回未达标候选。标记 `prerequisite: true` 的约束始终是硬性要求，并在目标值比较前执行。只有完整、可比较且包含所需指标的测量才能用于选择。

两种指标选择器均保留原单次比较接口，也支持传入 `incumbentMeasurementRefs` 和可选的 `candidateMeasurementRefs`。按配对顺序提供当前实验中完整、可比且不重复的测量引用，每组只含一个候选。仅传前者时统计单组表现。组长不等时报告未配对数量并保留原候选。等长时按配置的优化方向和门槛比较算术均值。每次测量都要满足前置条件，逐对检查约束违反程度。缺失或失败的运行不会记为零分。

`statistics` 返回数量、均值、中位数、极值、极差、样本方差和标准差。单次测量的方差和标准差为 null。配对差值为正表示挑战者改善，对照配对均值非正时相对收益为 null。按整批指标比较时可传 `itemMetric`，读取同方向的逐项标量统计。`varianceShare` 为每个对照项的方差占各项方差之和的比例，未计协方差。只有逐项均值能复现每次总分时才计算逐项剔除后的分差。决策记录保留两组输入引用。`selectedMeasurementRefs` 列出选中组的全部引用，`measurementRef` 指向其中首次运行。需要单次测量反馈的优化器仍应使用单次接口。

`summarizer.operator` 通过 `register_insight` 记录去重后的经验，并从最终回复中读取总结。

每轮指标优化的摘要在 `experience` 中记录起始条件、提案改动和实测结果。在下一次提案前，RSI 用 `actionReportRef` 引用的提案和修复报告核对改动描述，用测量和选择决定核对结果。没有测量时，正确性和耗时均为未知。

## Application

Application 根据初始内容创建候选版本，检查并提交修改，并为评测准备和释放运行实例。`application.harness` 管理 Harness，`application.inference` 管理推理服务配置与实例，`application.kernel` 管理算子源码与评测工作目录。

使用 `application.kernel` 时，必须将 `application.config.format` 设为 `triton-ascend` 或 `ascendc`。两种格式都通过基线里的 Python 入口文件 `entryFile` 提供可调用的 `kernel_function`。对于 Ascend C，此适配器按任务的调用约定构建或加载实现并启动设备内核。

实录算子任务的输入支持 `float16`、`bfloat16`、`float32`、`int32` 和 `int64`。每个输入按录制时的 dtype 声明。输出可以是单个张量或有序张量元组，每个输出支持 `float16`、`bfloat16`、`float32` 或 `int8`。精度检查规则见 [OperatorBench 配置](configuration_zh.md)。

`policy.operator-search` 按算子格式从 `prompts-triton/` 或 `prompts-ascendc/` 加载提示词。要覆盖 Proposer 或 Summarizer 的提示词，在 Recipe 中设置 `bindings.proposer.config.promptsDirectory` 或 `bindings.summarizer.config.promptFile`。

如需固定指标搜索轮数，可参照 MMOE 复测示例设置 `policy.config.fixedMetricsRounds: true`。遇到空提案、连续未提升或没有新假设时，策略保留当前最优候选，继续执行至 `maxRounds`。必需的性能采样失败仍会终止搜索。该选项默认为 `false`。

对于 Triton，静态诊断发现任务划分问题后，可以在 Target 授权范围内同步调整启动网格和内核。只有在所有支持的调用中都恰好执行一次的循环才可以直接移除。指标优化从已验证的当前最优候选出发，参考历史失败记录。修复阶段从失败候选出发。

### 修改范围（Target）

这一节配置的是：**优化时允许修改哪些文件、允许哪些操作，以及文件大小和一次提交的上限**。内置 `application.harness`、`application.inference` 和 `application.kernel` 用 Target 文件保存这些规则。

在 Recipe 中通过 `application.config.target.schema` 指定规则文件：

```yaml
# Recipe excerpt
application:
  plugin: application.harness
  config:
    root: resources
    harness: dsh
    target: { schema: ./target.yaml }
    baseline: { directory: ./baseline }
```

这里的 `baseline` 是初始文件目录，`target.yaml` 定义允许的修改。具体定义与准备方式见快速入门中的 [Baseline](../getting-started_zh.md#baseline) 和 [Target](../getting-started_zh.md#target)。

| 要限制什么         | Target 字段                                                  | 填写方式                                                                                  |
| ------------------ | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| 哪些文件可以改     | `entries[].path`、`entries[].kind`、`entries[].include`      | 指定文件或目录，以及目录内的匹配规则，如只匹配 `*/SKILL.md`。                             |
| 允许哪些操作       | `entries[].changes`                                          | 从 `create`、`modify`、`delete` 中选择允许的操作。                                        |
| 哪些文件必须保护   | `protected`                                                  | 列出禁止修改的文件或路径模式，如 `plugins/*/package.json`、`plugins/*/cordis.patch.yml`。 |
| 单个文件可以多大   | `entries[].content.maxBytes`                                 | 按字节设置文件大小上限。                                                                  |
| 一次提交可以改多少 | `constraints.maxChangedFiles`、`constraints.maxChangedBytes` | 分别限制变更文件数和这些文件的内容总大小（字节）。                                        |

Application 在提交新候选前检查实际文件改动，超出范围、包含未授权操作或超过已配置上限时，会拒绝这次提交。文件大小、变更文件数和总内容大小的上限按需填写，省略时 Target 不设置对应上限。具体规则见[文件修改检查实现](../../../src/plugins/shared/file-application/target.ts)。

## 自进化组件

### Memory

`memory.experience` 默认在正常结束时运行 Dreaming。Agent 可以按需查询 Session 记录和绑定版本的 Global 库。WikiSkill 排除留出集步骤，Harness² 使用执行材料并且不向选择器开放工具。详见 [Memory 指南](memory_zh.md)。

### Reflection

在 Recipe 中设置 `reflection: true` 即可启用 Reflection。Reflection 可以修订 TypeScript Policy 及其使用的业务插件，包括 Evaluator。Operator Search 在每个 Session 正常结束后请求反思，并使用累计证据。见 [Reflection 使用指南](reflection_zh.md)。

### 推理配置候选

远程推理从 `remote.parametersFile`（默认 `tuning.json`）读取一个 JSON 候选。
`policy.parameter-agent` 只编辑 `config.parameterFile`，启动器保持固定。Policy 接收可配置
的 `goal` 与给提案器的 `selection` 说明。启动器可以解释嵌套选项和环境设置，无需
上传引擎源码或构建脚本。

框架保留服务端点参数（`host`、`port`、`served_model_name`、
`data_parallel_rpc_port`），其他引擎选项由启动器与引擎校验。未启用启动校准时，
显存利用率可以调优。质量、精度与上下文长度要求仍写在提示词中，不自动保证准确率。

指标约束支持 `exclusiveMax: true` 表示严格上界。`selector.inference` 在尚未可行时，
可以接受约束违反量减少、其他违反量不增加的候选；可行后用 `minRelativeImprovement`
判断主指标收益。指标名称、阈值与优化方向由 Recipe 配置，selector 不硬编码目标。
失败候选可直接拒绝，不伪造数值；未知或取消状态仍是错误。

推理 Measurement 另附公开环境摘要。使用这两种训练视图的提案器都可以通过
`context/metrics.json` 获取摘要、来源 artifact 引用以及完整指标值和单位。
摘要包含已报告的引擎软件、设备标识、验证状态、SDK/运行时身份和标量负载配置；
不包含凭据、主机名、端点或私有原生配置。缺失信息仍为未知；版本信息不证明候选
选项已生效，仍需运行证据确认。没有该扩展的旧 Measurement 仍可读取，只是不提供环境摘要。
