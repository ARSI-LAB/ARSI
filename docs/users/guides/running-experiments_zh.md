# 运行与检查实验

[English](running-experiments.md) | 简体中文 · [快速入门](../getting-started_zh.md)

通过 CLI 校验、运行、取消和续跑实验。使用 CLI 或工作台查看结果。

从应当拥有实验 `.rsi/` 目录的工作区运行命令。Recipe 资源路径按声明文件解析，默认数据存储位置则取决于进程工作目录。分别启动的 CLI 和工作台从同一工作区运行时会读取同一存储。

## CLI 命令

使用 `arsi --help` 查看命令列表，使用 `arsi <command> --help` 查看某个命令的语法。在源码仓库中未全局安装时，可以使用 `pnpm arsi`。

| 命令                                                                                 | 用途                                                                                       |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `arsi catalog`                                                                       | 列出已注册插件和 Policy ID。                                                               |
| `arsi list plugins`                                                                  | 查看插件描述、契约、Schema 和兼容的 Policy 绑定。                                          |
| `arsi list policies`                                                                 | 列出已注册的 Policy ID，查看内置策略的描述、Schema、依赖和兼容插件。                       |
| `arsi list recipes`                                                                  | 列出随包 Recipe 模板及其 Policy ID 和输入、输出 Schema。                                   |
| `arsi policy check <directory> --trust-strategy`                                     | 仅在信任整个目录时使用。检查类型、绑定、配置和本地资源。                                   |
| `arsi policy check <directory> --recipe <recipe.yaml> [--cases <file>]`              | 检查 Recipe 指定的同一目录，按需使用脚本化输入测试分支。                                   |
| `arsi doctor <recipe.yaml>`                                                          | 检查生效配置、本地资源和运行前提，不运行实验。                                             |
| `arsi run <recipe.yaml>`                                                             | 启动或续跑实验并保存记录。                                                                 |
| `arsi export-harness <id> <directory>`                                               | 导出指定的 Harness 候选。                                                                  |
| `arsi apply-harness <id>`                                                            | 预览写回安装目录的改动。                                                                   |
| `arsi rollback-harness <receipt>`                                                    | 按回执预览回滚。                                                                           |
| `arsi list`                                                                          | 列出已保存的实验。                                                                         |
| `arsi show <experiment-id>`                                                          | 输出已保存的实验状态、结果和错误信息。                                                     |
| `arsi cancel <experiment-id>`                                                        | 向指定实验发送取消请求。                                                                   |
| `arsi cleanup [experiment-id]`                                                       | [预览或清理实验资源](#清理实验资源)。                                                      |
| `arsi dashboard`                                                                     | 在本机提供网页版的实验观察界面。                                                           |
| `arsi memory backfill <experiment-id> [--dry-run] [--config <file>] [--call <id>]`   | 预览或补录选定的来源记录。可重复指定 `--call`。详见 [Memory](memory_zh.md)。               |
| `arsi memory export <file> [--library <name>]`                                       | 将单个经验库和被引用的依据导出为 JSON。                                                    |
| `arsi memory import <file> [--library <name>] [--replace]`                           | 导入经验和依据。只有从未绑定 Git 仓库的库允许替换。                                        |
| `arsi reflection list [experiment-id]`                                               | 列出已封存的 Strategy 修订和历史插件快照，可按实验筛选。                                   |
| `arsi reflection show <revisionID> [--to <directory>]`                               | 预览历史插件快照及所选目标的文件变更。                                                     |
| `arsi reflection apply <revisionID> [--to <directory>]`                              | 在记录的路径应用历史插件快照，或导出到专用目录。参见 [Reflection 指南](reflection_zh.md)。 |
| `arsi reflection evidence <experiment-id>`                                           | 查看激活决策、每个 Strategy 修订下的业务调用和正式评测成绩。                               |
| `arsi reflection export <experiment-id> --to <directory> [--revision <revision-id>]` | 将已封存的 Strategy 修订导出到新目录。                                                     |
| `arsi help [command]`                                                                | 显示命令列表或指定命令的帮助。                                                             |

`arsi list policies` 和 `arsi list recipes` 读取构建时从内置策略和随包模板生成的元数据。列出清单时不会执行 Policy 模块。外部策略只显示注册 ID。用 `arsi recipe inspect <recipe.yaml>` 查看实际绑定。加载本地目录前，先检查所有源码和依赖，再在 Recipe 中设置 `policyExecution: { trust: strategy }`。检查、诊断和运行都可能执行模块初始化代码，参见[信任与依赖配置](configuration_zh.md)。

`arsi reflection export review --to ./review-strategy` 默认导出当前生效版本。要导出初始版本、待激活提案等其他版本，用 `--revision` 指定 `arsi reflection list review` 中的 Strategy `revisionID`。导出不会改变生效版本。检查并修改导出的源码，在新 Recipe 中设置 `policy: { path: ./review-strategy }` 并显式授权。目标和凭据由新实验单独提供。

用 `--trust-strategy` 检查可独立使用的目录。如果存在 `config.json`，检查时严格使用其中的配置。没有该文件时，仅在内存中应用初始默认值。如果所需的绑定、配置或资源由 Recipe 提供，请使用 `--recipe`。

共享源码的导出目录包含 `strategy.layout.json`。向 `arsi policy check` 和 `policy.path` 传入顶层目录，以便加载器解析相对导入。导入的 Schema 模块须包含在选中的源码中。Recipe 只写凭据引用，实际值通过环境变量提供。默认安装器要求锁定依赖图，本地依赖也要包含在快照内。使用工作区级包管理器配置需显式授予 `unrestricted` 权限。

可将使用 Node 测试框架的用例放在 `policy.ts` 同级的 `tests/**/*.test.ts`。通过 `checkStrategy` 后，Reflection 可以显式请求 `testStrategy`，在临时目录按已锁定的依赖运行同一份草稿的测试。整套测试限时 30 秒，工具会报告缺失用例或首个失败文件，跳过包脚本，测试原始输出不会转给 Agent。临时目录不能隔离宿主访问，请仅授权可信代码。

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

交互式终端默认每秒刷新一次进度行。调用会显示最内层的 Step 名称（如有）。并发训练按编号显示各次运行的进度，单题结果逐行输出。摘要按 Session 首次出现的顺序分组展示选版结果。评测完成时显示可用的 `meanReward`。Agent 的轮次和工具调用详情保留在调试日志中。

工作台以及 `debug`、`trace` 级别会显示详细日志和错误堆栈。可重复指定 `--log-level`，用 `cli.runtime=trace` 这样的点分隔类别覆盖模块级别。`ARSI_LOG_LEVEL` 设置全局级别，`ARSI_LOG_LEVELS` 设置以逗号分隔的类别覆盖。相同设置以 CLI 参数为准。

实验日志默认写入 `.rsi/logs/<experiment-id>.log`。其他命令在已有 `.rsi/` 的工作区内追加写入 `.rsi/logs/cli.log`。文件默认记录阶段切换和其他调试信息，并对错误堆栈中的密钥脱敏。用 `--log-file <path>` 指定日志文件，或用 `--no-log-file` 关闭文件日志。用 `-q` 或 `--quiet` 时，终端会显示错误，并在失败时提示已保存的日志路径。

### 命令专属选项

| 命令        | 选项                   | 说明                                                |
| ----------- | ---------------------- | --------------------------------------------------- |
| `run`       | `--id <experiment-id>` | 指定实验 ID；新实验省略时自动生成，续跑时必须提供。 |
| `run`       | `--resume`             | 从实验快照恢复，必须提供 `--id`。                   |
| `dashboard` | `--port <port>`        | 指定监听端口，默认 `4317`，取值范围为 `1`–`65535`。 |
| `dashboard` | `--public-read-only`   | 以公开只读模式监听全部 IPv4 接口。                  |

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

工作台展示最近保存的 `ctx.reportProgress` 值。写入期间收到多次更新时，Runtime 只保留最新一条待写入的进度。安全点无需等待进度写入。用于恢复的状态应通过检查点保存。

## 读取结果与证据

交互式 `arsi run` 默认以实验摘要结束。要获取完整 JSON，可使用 `arsi show <experiment-id>` 或重定向 `arsi run` 的标准输出。使用 `output` 前，先检查 JSON 顶层字段 `status`。`succeeded` 和 `degraded` 的退出码都可以是 0。清理成功时，首次运行和恢复运行的终端 `Finished` 行都会显示实验状态。降级实验已完成可独立执行的工作，但缺少必需的最终输出。`outputUnavailableReason` 记录原因，`partialOutput` 提供已保存的部分结果（如有）。

启用[独立验收](configuration_zh.md#独立验收)后，`official.status` 表示最终验收的结果（`not-run`、`failed` 或 `succeeded`）。`official.candidateRef` 标明提交的候选，`official.reports` 记录各次验收的证据或失败原因。只有证据完整的验证和测试才有 `official.score` 和 `official.testScore`。验收保留 Policy 的选择。Recipe 的 `delivery` 仍单独通过 `finalMeasurement` 显示 `verified` 或 `unmet`。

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

继续失败、取消或中断的实验时，沿用工作区、实验 ID 和所需扩展。保存实验定义后，恢复时无需原 Recipe、Strategy 目录或业务资源源文件。如需调整预算，可传入 Recipe，Runtime 会校验固定设置并保留已记录用量。若初始化在保存实验定义前失败，仍需提供 Recipe 重试。

```sh
arsi run --id terminal-skills-01 --resume
```

恢复实验要求 Strategy 已封存完整配置，且定义锁版本为 `rsi.definition-lock/v4`。早期实验仍可查询。迁移 Strategy 后请使用新实验 ID 运行。

Runtime 加载已保存的 Strategy 修订和最近一次已发布的检查点，然后[再次调用 `run(ctx)`](writing-policies_zh.md#保存与恢复)。Policy 可以根据保存的状态选择下一步，也可以在新的尝试中继续保存的 Session。采样结果、分支选择和调用顺序都可能变化。先前的调用仍计入用量，新的调用可能重复产生外部影响。

- 保留原来的信任设置、系统插件及其依赖的 Agent。恢复时需要提供当前生效版本使用的已注册业务插件。仅旧版本使用的扩展可以省略。Memory 使用实验绑定的经验库版本和授权历史。
- 普通恢复会忽略本地 Strategy 文件的改动。要替换未完成实验的活动修订，先导出并审查源码，再执行 `arsi run --id terminal-skills-01 --resume --replace-strategy ./reviewed-strategy`。此操作要求显式信任 Strategy。Runtime 会在切换前检查新版本能否使用已保存的状态。
- 恢复时可以复用匹配的已封存 Agent 交付结果和原有用量。若 Agent 执行结果未知，需先核实原操作的结果，才能再次请求模型。
- 重试保留已记录的用量和原始开始时间。若实验耗尽预算，可以增加 Recipe 中的预算。
- 清理完成后，恢复 `succeeded` 或 `degraded` 实验会返回已保存的记录和原有用量。需要继续执行新工作的，请新建实验。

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

每个选中的用例需为 full-call 回放预留两次评测。常规评测或性能分析每启动一个用例也会消耗一次评测预算。例如，选择 10 个用例时，仅常规基线评测和两次完整调用回放就需要 30 次评测，另需为搜索尝试和性能分析分配预算。`policy.operator-search` 在常规基线评测后立即回放冻结的基线。若精度检查失败，实验在搜索开始前终止，保留失败测量，不再将基线列为部分结果中的最佳候选。续跑会复用该判定，因此修复基线或回放适配器后，请使用新的实验 ID。搜索期间，部分结果指向基线及其已通过精度检查的回放测量。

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
- `metricsRounds` 逐轮统计顶层 Policy 调用总数、有计时记录的调用数及其耗时之和。脚本从指标阶段的调用中读取 `input.round`。未标记轮次的调用只在所属 Session 对应唯一轮次时计入该轮。在其他 Session 中重试同一轮的调用也会合并统计。脚本根据已保存的输出或检查点判断每轮是否已提交。耗时或提交状态为 null 表示缺少相应的记录。

耗时排除续跑之间的等待时间。各阶段可能重叠，演进调用单独统计。脚本使用每个逻辑调用当前保存的回执，排除已被替换的重试记录和 Agent 未记录的内部模型请求。

## 工作台

```sh
arsi dashboard --port <端口号>
```

运行 `arsi dashboard --public-read-only --port 4317` 可公开展示一个工作区。能访问此端口的人无需登录即可读取实验记录、产物、提示词、Agent 轨迹和[项目经验库](memory_zh.md#浏览和编辑项目经验库)的内容，请选用内容可公开的工作区。服务端仅接受 GET 和 HEAD 请求，省略项目经验库中的本机依据引用，并停用本地文件变更预览。

从已有 `.rsi/` 的实验工作区运行。浏览已保存的记录无需安装原实验的插件或配置模型密钥。工作台展示实验、概览、候选、差异、测量、调用、Agent 轨迹、结果和图表。打开 Agent 轨迹的 **Inputs** 可查看任务、委派记录和工作区指令。在 **Call history** 中选择 **Attempt** 可查看历次尝试。

在 **Strategy execution** 查看生效版本、待激活版本、激活决定和算法进度。可在 Calls 和 Measurements 按 Session 筛选相关记录。选择一次 Session 尝试，查看已记录的 Step，点击业务调用可进入详情。展开 Reflection 记录可查看变更文件或失败原因。在 **Evolution** 选择策略提案可查看激活状态。与 `arsi reflection evidence` 一样，业务调用按修订内容分组，同一版本多次激活的调用会一起展示。交付记录表示插件已收到调用，可检查输出确认某项变更是否实际生效。工作台只读取已保存的事实，历史实验缺少执行信息时会明确提示。

Runtime 按操作 ID 追踪每个已提交的提案。提交后即使 Agent 的最终答复失败，提案仍保持待激活状态。后续决定会记录已激活（`activated`）、已拒绝（`rejected`），或因手动替换或回滚而失效（`superseded`）。即使多个提案的文件内容相同，工作台也只将确认激活的提案计入生效次数。

运行 `arsi dashboard --tracer` 可在本机端口 `8787` 启动或复用 Evaluator Tracer。在工作台侧栏点击 **Open Tracer**，再用 Tracer 的 **Open Directory** 导入包含已保存轨迹的 Evaluator 评测目录。Collector 在后台运行，导入数据保存在 `.rsi/tracer/` 下。

测量详情展示每个已记录条目的完整标识、对象类型、状态、覆盖范围和指标。失败、取消或状态未知的条目显示没有有效成绩，不展示数值结果；缺失条目证据会明确提示，成功评估的零分仍保留为零。
多个指标使用相同展示名称时，会补充原始指标名，便于区分各自的数值。

- 当前界面只读，启动、重试和取消通过 CLI 进行。
- Harness 结果增加 Delivered 列，链接到保存的选择结果所返回的测量，并显示对应阶段、状态与覆盖范围。交付均分仅使用已记录交付的可用分数，不以未选中的更高分替代；缺少选择记录时显示“Not recorded”。
- 默认将 `/api` 代理到 4317 端口。
- 运行中可在 Results 查看已记录的评估。完成后，专用报告也保留 Policy 输出及其引用的候选和测量链接。点击 Candidates 中的分数可查看对应测量。最终候选的分数取自 Policy 返回的测量，后续评估不会覆盖它。
- Results 同时展示实验记录中的执行错误。实验已经结束且没有最终输出时，页面明确显示未记录最终结果，并继续保留已有评估。

![rsi-studio-wikiskill-compact](../assets/rsi-studio-wikiskill-compact.gif)

## 排障

| 现象                                   | 检查事项                                                                                                                                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 未知插件、Policy 或未声明绑定          | 检查当前 catalog，在此进程加载扩展，并匹配 Policy 的 `require`。注意只有文件时并不构成注册。                                                                                                                                                          |
| 预算耗尽或请求超时                     | 检查操作调用次数、评测次数、墙钟时长、单次请求时长、整个 Agent 执行时长和基准时长。参见 [限制](configuration_zh.md#限制与预算)。                                                                                                                      |
| 工作台提示缺少 `.rsi` 或展示了其他实验 | 从原实验工作区启动，使用同一存储；                                                                                                                                                                                                                    |
| Memory 或 Reflection 更新被拒绝        | 检查记录的原因、预算和证据权限。失败的整理不推进成功快照。Reflection 继续使用先前修订。剩余操作额度不足以启动新一轮整理或演化时，Runtime 会跳过该轮。过程中触及操作上限也会保留已完成的 Policy 工作。后续业务调用仍受上限约束，取消实验仍会停止执行。 |
