# 运行与检查实验

[English](running-experiments.md) | 简体中文 · [快速入门](../getting-started_zh.md)

通过 CLI 校验、运行、取消和续跑实验。使用 CLI 或工作台查看结果。

从应当拥有实验 `.rsi/` 目录的工作区运行命令。Recipe 资源路径按声明文件解析，默认数据存储位置则取决于进程工作目录。分别启动的 CLI 和工作台从同一工作区运行时会读取同一存储。

## CLI 命令

使用 `arsi --help` 查看命令列表，使用 `arsi <command> --help` 查看某个命令的语法。在源码仓库中未全局安装时，可以使用 `pnpm arsi`。

| 命令                                   | 用途                                                                                          |
| -------------------------------------- | --------------------------------------------------------------------------------------------- |
| `arsi catalog`                         | 列出已注册插件和 Policy ID。                                                                  |
| `arsi list plugins`                    | 查看插件描述、契约、Schema 和兼容的 Policy 绑定。                                             |
| `arsi list policies`                   | 查看 Policy 描述、Schema、依赖和兼容插件。                                                    |
| `arsi doctor <recipe.yaml>`            | 检查生效配置、本地资源和运行前提，不运行实验。                                                |
| `arsi run <recipe.yaml>`               | 启动或续跑实验并保存记录。                                                                    |
| `arsi export-harness <id> <directory>` | 导出指定的 Harness 候选。 |
| `arsi apply-harness <id>` | 预览写回安装目录的改动。 |
| `arsi rollback-harness <receipt>` | 按回执预览回滚。 |
| `arsi list`                            | 列出已保存的实验。                                                                            |
| `arsi show <experiment-id>`            | 输出已保存的实验状态、结果和错误信息。                                                        |
| `arsi cancel <experiment-id>`          | 向指定实验发送取消请求。                                                                      |
| `arsi cleanup [experiment-id]`         | [预览或清理实验资源](#清理实验资源)。                                                         |
| `arsi dashboard`                       | 在本机提供网页版的实验观察界面。                                                              |
| `arsi memory backfill <experiment-id> [--dry-run] [--config <file>] [--call <id>]` | 预览或补录待整理的业务调用。可重复指定 `--call`。详见 [Memory](memory_zh.md)。 |
| `arsi memory export <file> [--library <name>]` | 将单个经验库和被引用的依据导出为 JSON。 |
| `arsi memory import <file> [--library <name>] [--replace]` | 导入经验和依据。只有从未绑定 Git 仓库的库允许替换。 |
| `arsi reflection list [experiment-id]` | 列出持久化版本，可按实验筛选。                                                                |
| `arsi reflection show <revisionID> [--to <directory>]` | 预览修订内容及所选目标的文件变更。 |
| `arsi reflection apply <revisionID> [--to <directory>]` | 在记录的路径应用修订，或导出到专用目录。参见 [Reflection 指南](reflection_zh.md#将版本应用到后续实验)。 |
| `arsi help [command]`                  | 显示命令列表或指定命令的帮助。                                                                |

写回 Reflection 修订前，先用 `arsi reflection show <revisionID>` 检查目标路径。使用 `proposer: '*'` 的 Agent Policy 可修订你配置的 `prompt`、`skills` 和 `subagents` 资源。如果变更的资源都属于用户，可以原地应用。对内置提示词的修改可用 `arsi reflection apply <revisionID> --to ./exported-resources` 导出。

### 交互式 CLI

在交互终端运行 `arsi` 或 `arsi shell` 打开命令菜单。选择命令后输入参数，也可以选择 **Run custom CLI command** 输入完整命令。用单引号或双引号包住含空格的参数。自定义命令输入框也支持 `help`、`log-level`、`clear` 和 `exit`。

CI 或重定向输入输出时使用标准 CLI 输出。JSON 结果写到 stdout，日志写到 stderr。

## CLI 参数

基本语法如下，命令所需的位置参数见上表：

```text
arsi [通用选项] <命令> [位置参数] [命令选项]
```

### 通用选项

以下选项适用于各个命令：

| 选项                       | 说明                                                                                                                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-h, --help`               | 显示帮助并退出。`arsi --help` 显示命令列表，`arsi <command> --help` 显示该命令的参数。                                                                                                    |
| `--plugin-dir <directory>` | 从指定目录加载自定义插件和 Policy，可重复指定以加载多个扩展目录；详见[插件注册](writing-plugins_zh.md#第二步注册插件)和 [Policy 注册与 Recipe 配置](writing-policies_zh.md#注册-policy)。 |

交互式终端默认每秒刷新一次进度行。并发训练按编号显示各次运行的进度，单题结果逐行输出。评测完成时显示可用的 `meanReward`。Agent 的轮次和工具调用详情保留在调试日志中。

工作台以及 `debug`、`trace` 级别会显示详细日志和错误堆栈。可重复指定 `--log-level`，用 `cli.runtime=trace` 这样的点分隔类别覆盖模块级别。`ARSI_LOG_LEVEL` 设置全局级别，`ARSI_LOG_LEVELS` 设置以逗号分隔的类别覆盖。相同设置以 CLI 参数为准。

实验日志默认写入 `.rsi/logs/<experiment-id>.log`。其他命令在已有 `.rsi/` 的工作区内追加写入 `.rsi/logs/cli.log`。文件默认记录阶段切换和其他调试信息，并对错误堆栈中的密钥脱敏。用 `--log-file <path>` 指定日志文件，或用 `--no-log-file` 关闭文件日志。用 `-q` 或 `--quiet` 时，终端会显示错误，并在失败时提示已保存的日志路径。

### 命令专属选项

| 命令        | 选项                   | 说明                                                |
| ----------- | ---------------------- | --------------------------------------------------- |
| `run`       | `--id <experiment-id>` | 指定实验 ID；新实验省略时自动生成，续跑时必须提供。 |
| `run`       | `--resume`             | 用传入的 Recipe 继续已有实验，必须同时提供 `--id`。 |
| `dashboard` | `--port <port>`        | 指定监听端口，默认 `4317`，取值范围为 `1`–`65535`。 |
| `dashboard` | `--public-read-only` | 以公开只读模式监听全部 IPv4 接口。 |

## 校验与启动

例如，可以通过下面的命令来校验 + 启动：

```sh
arsi doctor my-experiment/recipe.yaml
arsi run my-experiment/recipe.yaml --id terminal-skills-01
```

- `doctor` 检查 Recipe、插件配置、契约兼容性、Policy 编译以及已启用的 Memory 和 Reflection 资源，再为本地路径和绑定引用均检查通过的绑定创建临时实例并调用其可选的 `rsi/doctor`。默认输出可读摘要，加 `--json` 可获取包含 `recipeId` 和 `checks` 的报告。
  - 状态为 `passed`（通过）、`failed`（失败）或 `unchecked`（未检查）。
  - 检查流程、报告解读、内置检查和自定义组件接入方式，参见 [doctor 指南](doctor_zh.md)。

在同一工作区的另一终端中查看进度：

```sh
arsi list
arsi show terminal-skills-01
```

## 读取结果与证据

交互式 `arsi run` 默认以实验摘要结束。要获取完整 JSON，可使用 `arsi show <experiment-id>` 或重定向 `arsi run` 的标准输出。使用 `output` 前，先检查 JSON 顶层字段 `status`。`succeeded` 和 `degraded` 的退出码都可以是 0。清理成功时，首次运行和恢复运行的终端 `Finished` 行都会显示实验状态。降级实验已完成可独立执行的工作，但缺少必需的最终输出。`outputUnavailableReason` 记录原因，`partialOutput` 提供已保存的部分结果（如有）。

实验记录和制品保存在 `.rsi/experiments/<experiment-id>/`，请备份整个目录。旧格式实验可用原版本续跑，或换用新 ID 重新运行。

- 用 `arsi history <experiment-id>` 查看已提交的事件。将返回的 `through` 值传给 `--after` 可继续读取。
- 用 `arsi attempts <experiment-id> <call-id>` 查看历次尝试，追加 `--attempt <attempt-id>` 预览输入和输出。
- 重试时需保留存储，并提供有效的 Recipe 及其引用的资源。

## 独立复测 Harness 候选

1. 普通评测时省略 `evaluation.solver.config.resources`，运行 `arsi-evaluator run evaluator.yaml`。[自研程序示例](../../../examples/harness/custom-greedy/source/evaluator.yaml)无需技能或模型。
2. 按需加载资源时，在 `resources` 中列出要加载的内容，也可用 `resources.path` 指向完整资源目录。[计算器示例](../../../examples/harness/custom-greedy/joint/evaluator.yaml)使用本地源码工程和一个明确指定的技能。运行同一条命令，每个 Solver 自行校验所选能力并加载原生资源。
3. 开展优化时，用 [recipe.yaml](../../../examples/harness/custom-greedy/joint/recipe.yaml) 引用评测配置。按[示例说明](../../../examples/harness/README.zh-CN.md)准备优化 Worker 的环境变量，在示例目录中依次运行以下命令。

```sh
arsi run recipe.yaml --id review
arsi show review
arsi history review
arsi export-harness review selected
arsi-evaluator run selected/evaluator.yaml
```

在 `.rsi/experiments/review/result/` 查看选中成果。Harness² 用 `deliveries.json` 列出各个入选候选的交付目录。`show` 显示路径和改动，`history` 追溯候选来源。导出会生成另一份独立副本。可加 `--candidate <ref>` 选择其他已登记的候选，例如策略返回的 `output.lastCandidateRef`。Gym 只导出原生文件和回执。

### 单独复测某次调用

以实验 `review` 为例，打开 `.rsi/experiments/review/traces/<call-id>/`，核对 `candidate.json` 与测量记录中的调用和候选。回执记录了候选文件树、有资源时的资源摘要，以及本次 YAML 的 SHA-256。两个候选可能使用相同的相对路径，仅看 YAML 摘要无法区分文件内容。

将 `evaluator.yaml` 和它引用的输入复制到新目录。计算器示例需要复制 `source/`、`resources/` 和 `dataset.csv`。准备好运行时和构建工具，在新目录运行 `arsi-evaluator run evaluator.yaml`。复测无需回执，结果写入 `runs/`。原调用中的 `evaluator.json` 用于 SDK 执行和资源清理，请留在原位置。调用目录的 YAML 保留本次实际任务切片。导出候选时请核对实际任务 ID。GEPA 使用选优集，WikiSkill 使用验证集。未选定切片时沿用模板中的任务范围。

对照任务 ID、程序和资源摘要、工具调用及得分。通过环境变量提供凭证，准备外部服务、数据集和构建工具。分享前检查私有输入。按 [Harness 成果交付](harness-delivery_zh.md)在新的原生会话中检查实际行为。

## 取消与恢复

实验出错时，Watchdog 默认会尝试恢复。需要允许它修改设置或关闭自动恢复时，见 [Watchdog 使用指南](watchdog_zh.md)。

```sh
arsi cancel terminal-skills-01
arsi show terminal-skills-01
```

取消只是请求，并不可以让所有工作立即停止。当发送请求时，Runtime 会传递取消信号并清理自身资源，需要检查最终状态和清理记录。

- 在运行 CLI 的终端按一次 Ctrl+C 会请求取消，并让 CLI 继续清理。如果 CLI 仍在运行，再按一次 Ctrl+C 可强制退出。

继续失败、取消或中断的实验时，沿用工作区、实验 ID 和所需扩展，并提供当前的 Recipe。

```sh
arsi run my-experiment/recipe.yaml --id terminal-skills-01 --resume
```

Runtime 恢复预算用量、兼容的 Reflection 修订、调用回执和检查点，校验传入的 Policy 结构后执行未完成的步骤。重试中断的 Agent 调用时，如果实际获准执行的请求、Agent 绑定和推荐设置都没变，就保留原先交付的发现。主动查询读取当前经验库。

恢复实验要求保存的定义锁版本为 `rsi.definition-lock/v3`。使用 v1 或 v2 定义锁的实验需要用新的实验 ID 重新运行。

如果 `--resume` 提示定义锁中的运行时演化实现已变更，请使用启动实验时的 RSI 和插件版本，沿用原工作区和实验 ID。

- 清理完成后，使用 `--resume` 恢复 `succeeded` 或 `degraded` 实验，会返回已保存的记录和原有用量。降级实验会保留原因和已有的部分结果。要重新尝试缺失的工作，请用新 ID 启动实验。
- Policy 步骤的顺序、ID、类型、嵌套结构和所需的插件 contract ID 需要一致。新的调用按当前注册的输入和输出 schema 校验。
- Runtime 复用已完成的 Policy 步骤和已提交的结果，用传入的绑定、配置和代码执行未完成的步骤。对于已进入的条件分支、循环迭代和 foreach，会沿用之前选中的分支、迭代或条目。重试的插件调用使用新的尝试目录，并重新获取实例。
- 若 Policy 直接调用 Agent 的步骤已保存调用回执，但尚未保存步骤检查点，恢复时会重新执行准入。获准的请求和 Agent 绑定都匹配时，复用回执和原有用量。请求或绑定发生变化时，重新执行一次调用。
- 重试保留已记录的用量和原始开始时间。如果实验耗尽预算，可以修改 Recipe 中的预算。
- 实验锁释放或过期后，Runtime 会归档上次的调用收据和未确认的清理记录，再重试未完成的调用。恢复时会复用匹配的已封存 Agent 交付结果，沿用原调用的操作用量。若 Agent 执行结果仍然未知，同一业务步骤不能再次调用模型。其他外部操作在重试时可能重复执行。

## 清理实验资源

每次运行结束后，RSI 都会保留可复用的资源。手动请求清理时，RSI 从当前和已归档的 Recipe 收集绑定，按 `(bindingId, pluginId)` 去重，用该组合最近保存的配置创建临时实例并调用其清理回调。配置过但从未启动的绑定也会参与。AgentBench 和 OperatorBench 可以释放 SDK 确认可回收的资源。

- `arsi cleanup` 或 `arsi cleanup --dry-run` 预览当前 `.rsi` 工作区可释放的资源。
- `arsi cleanup terminal-skills-01 --dry-run` 预览单个实验，执行 `arsi cleanup terminal-skills-01` 即可清理。
- `arsi cleanup --all` 批量清理当前工作区，跳过正在运行或恢复的实验。

自定义插件请传入运行实验时使用的 `--plugin-dir`。插件缺失或初始化失败时，该绑定会标为 `pending`，其他绑定仍会继续处理。Evaluator 清理使用 `EVALUATOR_NETWORK_CONFIG` 指定的文件，默认路径为 `~/.arsi-evaluator/network.yaml`。文件缺失时，该条记录保持 `pending`，恢复配置后可重试。

清理会保留检查点、结果、日志，以及其他实验仍在使用的资源。之后用 `--resume` 续跑或启动同类实验时，如果需要重新拉取或构建镜像，启动时间可能会变长。

## 算子交付

`ascendc` 和 `triton-ascend` 任务都需要在评测器的 `task.directory/task.json` 中添加 `"replay": "replay.py"`。将适配器放在 `problem.py` 同目录下，按录制顺序准备调用、恢复调用方缓冲区并检查每次写回结果。参见 [bias-GELU 回放适配器](../../../examples/artifacts/kernel/bias-gelu-ascendc/replay.py) 和 [Triton-Ascend 回放适配器](../../../examples/artifacts/kernel/transpose-copy-triton/task/replay.py)。

即使评测器省略 `format`，策略也按已校验的 Application 格式选择生成方式。使用 `application.kernel` 时必须显式设置 `application.config.format`。自定义 Application 未提供格式时，评测器须在基线评测中返回格式。格式无法确定或评测返回的格式有冲突时，搜索会停止。实验产生检查点后如需切换算子格式，请使用新的实验 ID。

为 full-call 回放预留两次评测。`policy.operator-search` 在常规基线评测后立即回放冻结的基线。若精度检查失败，实验在搜索开始前终止，保留失败测量，不再将基线列为部分结果中的最佳候选。续跑会复用该判定，因此修复基线或回放适配器后，请使用新的实验 ID。搜索期间，部分结果指向基线及其已通过精度检查的回放测量。

按设备核耗时对候选排名后，策略回放排名第一的候选，与已保存的基线回放结果比较。交付选择器在候选通过精度检查、完整调用耗时均值（`fullCallMeanMs`）不高于基线时采纳候选。需要更大降幅时，设置 `bindings.deliverySelector.config.minRelativeImprovement`。这是交付阶段唯一可调的设置。Recipe 不能更换交付选择器，也不能修改目标指标、优化方向、精度检查或平局规则。候选较慢或精度不符时回退到基线。基础设施故障会使实验失败。

输出中的 `delivery` 记录排名第一的候选、两次回放的测量和交付决定。`bestCandidateRef` 和 `bestMeasurementRef` 指向交付的候选及其测量。`finalMeasurementRef` 和 `finalValidity` 描述排名第一的候选的回放结果。回退时，Dashboard 只将基线列为交付结果，并单独提供排名第一的候选的回放链接。

OperatorBench 的常规评测、性能采样和完整调用回放均计入已配置的评测预算。操作调用次数在 `usage.operations` 中累计。Recipe 设置了 `budget.operations` 时，Dashboard 会显示该上限。

## 查看算子搜索用量

在实验工作目录中运行[分析脚本](../../../src/entries/operator-search-usage.ts)。将 `ARSI_CHECKOUT` 设为已执行 `pnpm build` 的仓库绝对路径，并将 `operator-01` 替换为实验 ID。第一条命令查看实验结果。第二条命令读取本地 `.rsi/` 记录，单独输出包含 `id` 和 `operatorSearchUsage` 的 JSON 报告，无需指定插件目录。

```sh
arsi show operator-01 --checkpoint
node "$ARSI_CHECKOUT/dist/src/entries/operator-search-usage.js" operator-01
```

- `proposals` 和 `repairs` 分别统计逻辑提案、修复次数以及其中实际创建候选的次数。
- `agentCalls` 按生成、修复、诊断、总结、Memory 和 Reflection 分组。每个阶段列出调用次数、后端返回的不同会话 ID 数、未返回会话 ID 的调用次数及已知耗时之和。
- `profiles` 记录设备采样的调用次数和耗时。
- `metricsRounds` 逐轮统计顶层 Policy 调用总数、有计时记录的调用数及其耗时之和。脚本根据已保存的输出或检查点判断每轮是否已提交。耗时或提交状态为 null 表示缺少相应的记录。

耗时排除续跑之间的等待时间。各阶段可能重叠，演进调用单独统计。脚本使用每个逻辑调用当前保存的回执，排除已被替换的重试记录和 Agent 未记录的内部模型请求。

## 工作台

```sh
arsi dashboard --port <端口号>
```

运行 `arsi dashboard --public-read-only --port 4317` 可公开展示一个工作区。能访问此端口的人无需登录即可读取实验记录、产物、提示词、Agent 轨迹和[项目经验库](memory_zh.md#浏览和编辑项目经验库)的内容，请选用内容可公开的工作区。服务端仅接受 GET 和 HEAD 请求，省略项目经验库中的本机依据引用，并停用本地文件变更预览。

从已有 `.rsi/` 的实验工作区运行。工作台以web的形式展示实验、概览、候选、差异、测量、调用、Agent 轨迹、结果和图表。打开 Agent 轨迹的 **Inputs** 可查看任务、委派记录和工作区指令。在 **Call history** 中选择 **Attempt** 可查看历次尝试。

运行 `arsi dashboard --tracer` 可在本机端口 `8787` 启动或复用 Evaluator Tracer。在工作台侧栏点击 **Open Tracer**，再用 Tracer 的 **Open Directory** 导入包含已保存轨迹的 Evaluator 评测目录。Collector 在后台运行，导入数据保存在 `.rsi/tracer/` 下。

测量详情展示每个已记录条目的完整标识、对象类型、状态、覆盖范围和指标。失败、取消或状态未知的条目显示没有有效成绩，不展示数值结果；缺失条目证据会明确提示，成功评估的零分仍保留为零。
多个指标使用相同展示名称时，会补充原始指标名，便于区分各自的数值。

- 当前界面只读，启动、重试和取消通过 CLI 进行。
- Harness 结果增加 Delivered 列，链接到保存的选择结果所返回的测量，并显示对应阶段、状态与覆盖范围。交付均分仅使用已记录交付的可用分数，不以未选中的更高分替代；缺少选择记录时显示“Not recorded”。
- 默认将 `/api` 代理到 4317 端口。
- 没有专用报告的 Policy 在 Results 中也会展示最终输出产生前的已记录评估，并在完成后保留评估历史；最终候选仍只由保存的输出引用确定。评估列表同时显示状态与覆盖情况，失败或中断的测量不会提供最终分数。
- Results 同时展示实验记录中的执行错误。实验已经结束且没有最终输出时，页面明确显示未记录最终结果，并继续保留已有评估。

![rsi-studio-wikiskill-compact](../assets/rsi-studio-wikiskill-compact.gif)

## 排障

| 现象                                   | 检查事项                                                                                                                     |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 未知插件、Policy 或未声明绑定          | 检查当前 catalog，在此进程加载扩展，并匹配 Policy 的 `require`。注意只有文件时并不构成注册。                                 |
| 预算耗尽或请求超时                     | 检查操作调用次数、评测次数、墙钟时长、单次请求时长、整个 Agent 执行时长和基准时长。参见 [限制](configuration_zh.md#限制与预算)。 |
| 工作台提示缺少 `.rsi` 或展示了其他实验 | 从原实验工作区启动，使用同一存储；                                                                                           |
| Memory 或 Reflection 更新被拒绝 | 查看保存的原因。Memory 保留已提交的修改，未完成的调用仍待整理。Reflection 继续使用先前修订。取消或耗尽实验级预算仍会终止实验。 |

### 正式评测

声明 `evaluationProtocol` 后，Manager 将每个已提交候选分配到完整的验证集。为正式评测器使用独立注册身份，接收 `candidateRef` 和 `taskIds` 并返回已记录的 Measurement 引用。每次重复独立调用。宿主核验逐项身份、分数、覆盖范围、调用和内容，重算均分，平分保留原候选。冻结后再派发测试。反馈列表为空时延迟到搜索结束才排名。预算用尽会保留未完成的评测义务。

### G3 Office 验收

在实验所有者确认模型和 DSH 版本、任务 ID、并发、用量、期限、演化范围和信任等级后，才能使用专门的集成入口。协作式 Node 子进程无法隔离恶意代码。将清单、Recipe、目标、训练适配器和原始证据放在 `.rsi/` 下。凭据保存在环境变量中。按获准的部署设置 `MODEL_ENDPOINT`、`MODEL_API_KEY`、`GEPA_WORKBUDDY_SOURCE` 和 `GEPA_WORKBUDDY_CACHE`。

本地 `arsi.g3/v1` 清单固定 `model`、`dshVersion`、`concurrency`、`protocol`、`pluginRuntime`、`evolutionScope` 和 `extension`。用 `bundleDigest`、`targetDigest`、`memoryDigest`、`reflectionDigest` 和 `extensionDigest` 分别锁定原始 Office Bundle、目标、Memory、Reflection 和训练适配器。`directed` 和 `autonomous` 各自声明新的 `id`、相对路径 `recipe`、`recipeDigest`、`goalDigest`、`rounds`、`hours` 和 `tasks`。对解析后的 YAML、捕获的 Bundle 文件以及目标和适配器的 UTF-8 原文计算规范 JSON 摘要。详见[清单检查](../../../tests/helpers/adaptive-office-report.ts)。

先运行一次 `pnpm build`。将 `G3_MANIFEST` 设为已确认的清单路径，执行 `G3_PHASE=directed node --import tsx --test tests/integration/adaptive-office.test.ts`。入口依次调用已构建 CLI 的 `doctor` 和 `run`，每阶段只启动一次。在 `.rsi/reports/g3/<id>/` 查看私有日志和 `report.json`。先定位故障并核对已提交的检查点，再按需设置 `G3_RESUME=1`。恢复保留既有用量和已用时间。

指定任务阶段要求新增插件、下游提案实际使用和独立验证的证据齐全。通过后才以 `G3_PHASE=autonomous` 执行自主阶段，从原始 Bundle 和全新历史开始，允许自主选择不改。分别查看工程结果、已核实的使用和分数。缺失成绩视为未验证。单组 G3 结果无法证明提升的原因。

恢复时，宿主会核对已提交与已发布的候选集合，再根据已核实的回执按顺序复算采纳结果，无需重新派发评测。提交缺失、前任候选错位、平分处理不符或提前出现留出成绩都会阻止恢复。请保留实验目录以便排查。

在清单的 `datasetDigest` 中记录本地 WorkBuddy 源目录的文件树摘要。每次运行保留 `manifest.digest`。恢复和第二阶段都要求清单与批准版本一致。恢复时保留原始预算上限。即使交付指针指向嵌套字段，也必须遵循正式采纳结果。定向验收核对训练读取、同轮 Agent 消息对结果的使用、提案提交、正式回执和任务扣费。
