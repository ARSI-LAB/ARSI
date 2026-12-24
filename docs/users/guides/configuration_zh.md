# 配置实验

[English](configuration.md) | 简体中文 · [快速入门](../getting-started_zh.md)

本指南介绍实验的配置方式，包括 Recipe 字段、Agent 后端与环境变量、指标选择，以及各层限制和预算的生效规则。

## Recipe 字段与绑定覆盖

Recipe 包含以下顶层字段，完整 Recipe 示例见[快速入门](../getting-started_zh.md#2-编写-recipe-并选择内置-policy)：

| 字段            | 必填 | 职责                                     | 填写方式                                                                                                                                                                     |
| --------------- | ---- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | 是   | 指定 Recipe 的格式版本。                 | 填写 Recipe 所使用的协议版本标识，如 `rsi.recipe/v1`（当前仅支持此版本）。                                                                                                   |
| `id`            | 是   | 为这份实验配置命名。                     | 如 `my-terminal-skills`；某次运行的实验 ID 可通过 CLI 的 `--id` 指定。                                                                                                       |
| `description`   | 否   | 说明这份配置的用途。                     | 填写一段说明文字。                                                                                                                                                           |
| `application`   | 是   | 指定优化对象及其管理方式。               | `plugin` 填 Application ID，如 `application.agentbundle`；`config` 填该实现需要的参数，如 `target`、`baseline`。 详见 [Application](built-in-components_zh.md#application)。 |
| `policy`        | 是   | 选择实验流程，并提供流程参数和初始数据。 | `id` 填 Policy ID，如 `policy.wikiskill`；`config` 填Policy规定需要的参数值，如轮数、数据集等；`input` 填Policy规定需要的输入数据，如初始候选等。                            注册 ID 可搭配已提交的 `revision`。独立策略包 `package` 可提供 ID，见 [Reflection](reflection_zh.md)。 |
| `bindings`      | 否   | 指定流程中各动作使用的插件与配置。       | 键名与所选 Policy 的 `require` 一致。Policy 按这些名称使用插件，Recipe 通过对应条目的 `plugin` 和 `config` 指定具体实现与参数。                                              |
| `delivery` | 否 | 要求最终候选经过测量。 | 使用 `{ candidateRef: /candidateRef, measurementRef: /measurementRef }`，以 JSON Pointer 指向最终输出的字段。Runtime 核对同一实验内的候选、成功且完整的 Measurement 及其调用。修订与续跑均保留此约束。实验记录以 `finalMeasurement` 标记 `verified` 或 `unmet`，部分交付也会标记。 |
| `budget`        | 否   | 设置实验的调用次数、运行时长等上限。     | 如 `evaluationRuns: 20`、`elapsedWallMs: 21600000`；详细字段见[限制与预算](#限制与预算)。                                                                                    |
| `memory` | 否 | 按边界更新经验。 | 使用布尔值或 `{ configFile: ./memory.yaml }`。见 [Memory](memory_zh.md)。 |
| `watchdog` | 否 | 实验出错时自动处理。 | 默认 `basic`。设为 `false` 可关闭，设为 `{ mode: repair }` 可允许 Agent 调整本次实验的设置。见 [Watchdog 使用指南](watchdog_zh.md)。 |
| `reflection` | 否 | 修订获授权的插件配置和资源。 | 省略或设为 `false` 时关闭。设为 `true` 可修改插件可调配置，或用 `{ configFile: ./reflection.yaml }` 指定完整配置并显式授权资源。见 [Reflection](reflection_zh.md)。 |

- Recipe 中的 `config` 用来配置所选的 Application、Policy 或插件，具体字段和填写要求由各自的配置 Schema 定义。
  - 填写时可以沿用 Schema 默认值，插件绑定还可继承 Policy 的默认配置；
  - 在此基础上补齐仍缺少的必填参数，并按需调整其他设置。

- `application.plugin`、`policy.id` 和 `bindings.<name>.plugin` 均填写已注册的 ID。
  - 例如，Policy 的评测步骤使用 `use: evaluator`，Recipe 就通过 `bindings.evaluator` 指定该步骤使用的 Evaluator 插件与配置。
- Recipe 绑定覆盖 Policy 的 `defaults.bindings`：
  - Policy 已提供默认输入时，可省略对应字段。省略 `plugin` 时继承默认实现。
  - Recipe 和 Policy沿用同一实现时，普通对象递归合并；数组、标量和 null 替换原值。
  - Policy 未提供默认绑定的动作，Recipe 需要在 `bindings` 中补齐。

## Agent 与环境变量

分别配置优化流程使用的 Agent 和被测系统使用的 Evaluator。Agent 可选 Pi（在 Recipe 中配置模型服务）或本机已安装的 Codex、Claude Code、DSH、OpenCode 或 TRAE CLI。

Watchdog 默认使用 Policy 中唯一的 Agent。如果有多个或一个都没有，默认使用 `agent.pi`。要自行选择，请把 `watchdog.agentRef` 设为 Policy 中的 Agent 绑定名。

### 环境变量

RSI 不会自动加载 `.env` 文件，需要在启动 CLI 的进程中导出变量。原生 Agent CLI 仍可能按自身规则加载配置或环境文件。

- **模型环境变量由具体组件及其配置决定，框架没有一组统一必填的模型环境变量。**

### Evaluator

Evaluator 插件使用已安装的 Evaluator SDK 的配置类型和解析器。RSI 绑定候选实例、选定任务和本次调用的输出目录，将 SDK 解析后的配置写入文件，再扣除评测预算。凭据使用环境变量引用。SDK 在评测启动时应用默认值并校验 benchmark 专属参数，此时出错会消耗一次 `evaluationRuns` 预算。

`evaluator.agentbench` 的 `services` 配置被测 Agent 在基准任务中使用的模型服务，与优化流程中的 `agent` 绑定分别配置。下面以 TerminalBench 4.0 为例：

```yaml
# Recipe excerpt
bindings:
  evaluator:
    plugin: evaluator.agentbench
    config:
      services:
        default:
          model: ${EVALUATOR_MODEL_NAME}
          base_url: ${MODEL_ENDPOINT}
          api_key: ${MODEL_API_KEY}
      benchmark:
        name: terminalbench
        version: '4.0'
```

`services.default` 中的 `model`、`base_url` 和 `api_key` 分别指定模型名称、服务地址和凭据环境变量引用。

AgentBench 将候选 Bundle 绑定到 `agentbundle` solver，并用 Policy 指定的任务 ID 替换采样、偏移及任务数量限制。

如果优化器需要任务的公开提示词，可在 Evaluator 配置中设置 `run.includeTaskAnswer: true`，使 SDK 保存任务数据。RSI 将其中的公开提示词作为 `task-input` 执行证据提供给后续插件，参考答案仍保留在私有原生记录中。

InferenceBench 通过 `benchmark.workload` 接收推理负载，通过 `benchmark.concurrency` 接收并发点，通过 `target.load` 接收压测机设置。ARSI 从当前 Application 实例取得模型、端点和凭据引用，填入 `target.service`。AISBench 通过 SSH 连接压测机。其他服务选项写在 `target.service` 中，凭据引用在 `application.config.credentials.apiKeyEnv` 中配置。[网格搜索 Recipe](../../../examples/artifacts/inference/parameter-grid/recipe.yaml) 展示了并发数为 4 的 AgentX 回放配置。

OperatorBench 使用 SDK 的 `kernel` benchmark 和 RSI 的 `task.directory`。内置算子搜索会为该评测器设置 `task.requireReplay: true`。Doctor 和评测器初始化都会在首次评测前检查 `task.json` 中的回放声明并读取适配器。独立的常规评测可以省略该设置和回放适配器。选定 case 后，RSI 会在获取候选实例前生成并校验本次评测的完整 SDK 配置。kernel replay 使用 operator 模式。Recipe 必须省略整个 `services` 字段，填写空对象也会报错。`repeat`、`python`、`profiling` 等算子参数直接写在 `benchmark.config` 下。OperatorBench 在 SDK 任务清单、`evaluate` 响应和已完成评测的测量条件中显式记录算子格式（`triton-ascend` 或 `ascendc`）。RSI 用候选源码和参考实现生成清单，绑定选定的 case 和 seed，并在调用目录内保存索引和结果。执行 `profile` 时会开启采集并禁用缓存。参见[算子 Recipe](../../../examples/artifacts/kernel/transpose-copy-triton/recipe.search.yaml)。

### 选择并配置 Agent 后端

只需配置下面后端中的一种。Pi 直接使用 Recipe 中的模型配置。Codex、Claude Code、DSH、OpenCode 和 TRAE CLI 调用运行 ARSI 的机器上已安装的 CLI。

以下 YAML 都是**已有 Recipe 的局部配置**：替换 `bindings.agent`，保留 Application、Policy 和其他绑定。自定义 Policy 如果使用其他 Agent 绑定名，请使用对应名称。Agent 配置不会替你配置 Evaluator 的模型。

### Pi 后端

示例中的 `your-model`、服务地址和密钥都要换成你自己的值。环境变量须在**启动 RSI 的同一个终端**设置；RSI 不会自动读取 `.env`。下方 `export NAME='value'` 是 Bash/Zsh 写法，Windows PowerShell 改写为 `$env:NAME = 'value'`。

无需单独安装 Pi CLI。准备支持 OpenAI Chat Completions 的模型服务，在终端设置：

```sh
export MODEL_NAME='your-model'
export MODEL_ENDPOINT='https://api.example.com/v1'
export MODEL_API_KEY='your-api-key'
```

Windows PowerShell：

```powershell
$env:MODEL_NAME = 'your-model'
$env:MODEL_ENDPOINT = 'https://api.example.com/v1'
$env:MODEL_API_KEY = 'your-api-key'
```

在 Recipe 中填写：

```yaml
bindings:
  agent:
    plugin: agent.pi
    config:
      model: ${MODEL_NAME}
      base_url: ${MODEL_ENDPOINT}
      api_key: ${MODEL_API_KEY}
```

[Pi Schema](../../../src/plugins/agent-pi/schema.ts) 的默认值为 `thinkingLevel: low`、`contextWindow: 262144`、`retries: 0`。通过 `maxTokens` 设置单次请求的输出上限，取值须适配 `contextWindow` 和端点能力。

- `api_key` 必须是环境变量引用，不能直接填写密钥。

- `timeoutMs` 限制每次模型请求，省略 `timeoutMs` 时底层 HTTP 客户端使用十分钟请求超时。两个字段都接受 1 到 2,147,483,647 的整数毫秒。
- `retries` 控制 Pi 对临时模型请求错误的重试次数，例如 HTTP 408 和 429。
- `executionTimeoutMs` 限制整个 Agent 调用，包括模型请求、工具、补交、上下文压缩、重试等待和等待中的子 Agent，不会在每次请求后重置。

在 `bindings.agent.config` 下设置 `settings.compaction.keepRecentTokens`，可调整 Pi 压缩上下文时保留的近期内容的近似 token 数。该设置接受非负安全整数，省略时使用 SDK 的默认值 20,000。

```yaml
settings:
  compaction:
    keepRecentTokens: 12000
```

### 原生 CLI 后端

- **用户负责准备环境**：安装或更新所选 CLI，并在 Recipe 中选择对应的 Agent 后端。使用启动 RSI 的同一系统用户完成 CLI 登录或模型服务配置，再通过 CLI 确认模型可用。已有配置可直接沿用，无需在 Recipe 中重复填写 API 地址和密钥。
- **RSI** 准备工作区、提示词和会话，运行 CLI，校验结果，并清理临时文件和进程。

| 后端 | 安装与配置说明 | 登录或验证 | Recipe 的 `plugin` |
| --- | --- | --- | --- |
| Codex | [官方文档](https://developers.openai.com/codex/cli/) | `codex login` 登录，`codex login status` 检查；运行 `codex` 验证模型 | `agent.codex` |
| Claude Code 2.1.248 或更高版本 | [官方文档](https://code.claude.com/docs/en/setup) | `claude auth login` 登录，`claude auth status` 检查；运行 `claude` 验证模型 | `agent.claudecode` |
| DSH | [官方文档](https://github.com/deepseek-ai/deepseek-harness/tree/master/apps/cli) | 配置 headless profile 后，运行 `dsh --profile headless "Reply with OK."` 验证模型 | `agent.dsh` |
| OpenCode V2 | [官方文档](https://opencode.ai/docs/cli/)；`npm install -g @opencode/cli` | 运行 `opencode` 配置并验证模型 | `agent.opencode` |
| TRAE CLI | [官方文档](https://docs.trae.cn/cli_get-started-with-trae-cli-2?lang=zh) | 沿用 CLI 的 API 配置，或用 `traecli login status` 检查账号登录状态 | `agent.trae` |

使用自定义模型服务时，按所选 CLI 的官方说明配置，不必使用账号登录。登录状态检查不等于模型调用成功；请确认 CLI 能正常回答问题。DSH 需要验证 **headless** profile，只配置 Web 界面不够。

然后修改 Recipe 中的 Agent 绑定，`plugin` 换成表中所选后端：

```yaml
bindings:
  agent:
    plugin: agent.codex
    config: {}
```

`config: {}` 使用原生默认模型。五个 CLI 后端都支持 `executable` 指定 CLI 路径、`timeoutMs` 设置单次 Agent 任务的毫秒期限，以及 `options` 传入额外的原生 CLI 参数。`options` 的每一项都是一个字符串参数，包含空格的参数值也写在同一项里。RSI 在每次 Agent 调用开始时展开 `${NAME}` 环境变量引用，并将 `$${NAME}` 转为字面文本 `${NAME}`。展开时遇到未定义的变量，调用会在 CLI 启动前报错。RSI 按原顺序将参数直接传给 CLI，shell 不参与展开。CLI 以 Agent 工作目录为基准解析参数中的相对路径。

Codex 和 TRAE CLI 的原生参数分别见 `codex app-server --help` 和 `traecli app-server --help`。RSI 将 Claude Code 参数用于打印模式，将 DSH 参数放在读取标准输入的任务标记 `-` 前，并将 OpenCode 参数传给独立实例的 `run` 命令。

| 后端 | 模型与推理配置写法 |
| --- | --- |
| Codex | `options: ["-c", 'model="your-model"', "-c", 'model_reasoning_effort="high"']` |
| Claude Code | `options: ["--model", "sonnet", "--effort", "low"]` |
| DSH | 在 headless profile 中设置模型。启用会话持久化后，`options: ["--session-id", "existing-session-id"]` 可续接同一数据目录中此前未要求文件交付的 RSI 会话。 |
| OpenCode V2 | `options: ["--model", "provider/model#variant"]`，其中 `#variant` 后缀可省略。 |
| TRAE CLI | `options: ["-c", 'model="your-model"']` |

交付文件时，Agent 在准备好的工作区启动新会话。请省略续接会话或切换工作区的原生参数，例如 DSH 的 `--session-id`、OpenCode 的 `--session` 和 Claude Code 的 `--worktree`。

RSI 保留共有的 `-`、`--`、`-h`、`--help`、`-V` 和 `--version`。下列后端专用参数也由 RSI 管理。无论参数和值分开填写，还是写成 `--flag=value`，Recipe 校验都会拒绝直接填写的保留参数。如果展开后的参数命中保留规则，调用会在 CLI 启动前报错。Claude Code 的保留短参数也不能通过 `-cv` 等组合写法传入。

| 后端 | 保留的协议参数 |
| --- | --- |
| Codex | `--listen`、`--stdio`、`--print-startup-config`、`--startup-sign-out`，以及 `daemon`、`proxy`、`generate-ts`、`generate-json-schema`、`generate-internal-json-schema` 和 `help` 子命令。配置覆盖中保留 `approval_policy`、`project_root_markers`、`sandbox_workspace_write.network_access`、`features.multi_agent`、`agents.max_depth` 和 `agents.<role>.config_file`，也保留对 `sandbox_workspace_write`、`features` 和 `agents` 整张表的赋值。`--enable` 和 `--disable` 也保留 `multi_agent`。 |
| Claude Code | `-p` / `--print`、`--input-format`、`--output-format`、`--verbose`、`--no-session-persistence`、`--forward-subagent-text`、`--json-schema`、`-v`。 |
| DSH | `--profile`、`--from-default-profile`、`--patch`、`--json`、`--dump-config`、`--dump-config-schema`、`--dump-default-config`。 |
| OpenCode V2 | `--standalone` / `--no-standalone`、`--server`、`--format`、`--archived` / `--no-archived`、`--wizard`、`--completions`、`-v`。帮助和版本选项也不能通过短参数组合传入。 |
| TRAE CLI | `-v`、`-w` / `--worktree`、`--stdio`、`--listen`、`--ws-*`、`--session-source`、`--code-mode-host` 以及 `daemon`、`proxy`、`generate-ts`、`generate-json-schema` 和 `help` 子命令。配置覆盖中保留 `approval_policy`、`sandbox_mode`、`sandbox_workspace_write`、`project_root_markers`、`agents` 及其子项。 |

ARSI 以非交互方式运行 `traecli app-server --stdio`。文件交付和 Watchdog 修复请求 `workspace-write`，其他任务请求 `read-only`。

Claude Code 使用原生 Hooks 和 MCP 配置。RSI 通过需要认证的本机 MCP 服务提供任务声明的业务工具。

所有原生 Agent 后端使用同一份业务工具 JSON Schema。Codex 直接将该 Schema 注册为动态工具；RSI 仍按插件的原始契约校验每次提交。

RSI 使用 `approval_policy = "never"` 启动 Codex。沙箱拒绝命令时，Codex 会将失败结果返回给 Agent，无需交互式审批。

在 Windows 上，如果 Codex 的生效配置显式将 `windows.sandbox` 设置为 `"elevated"` 或 `"unelevated"`，RSI 会使用 `workspace-write` 模式并开启网络。未显式配置原生沙箱的 Windows，以及 Linux，使用 `danger-full-access`。命令可以访问运行 RSI 的账户可用的文件和资源。其他平台使用只读工作区权限。

Codex 在 Watchdog 的 `repair` 模式下默认使用 `workspace-write`。如果你为 Codex 指定了沙箱权限，则沿用你的设置。

在 Windows 上，RSI 会从独立 Codex 子进程的环境中移除桌面应用专用变量 `CODEX_WINDOWS_REGISTERED_CORE`，让工作区命令通过独立 CLI 的沙箱执行。

### 检查并启动

完成所选后端的配置后，将下面的路径换成你的完整 Recipe 文件路径，在同一个终端运行：

```sh
arsi doctor path/to/recipe.yaml
arsi run path/to/recipe.yaml
```

先处理 Doctor 的失败项，再运行实验。`model-access: unchecked` 不代表模型连接成功，实际调用仍可能因权限、模型名称或接口兼容性失败。检查范围见 [Doctor](doctor_zh.md)。

使用源码仓库时，将 `arsi` 换为 `pnpm arsi`。如果找不到原生 CLI，重新打开终端，或在绑定的 `config` 中用 `executable` 指定 CLI 完整路径。

原生 CLI 后端可加 `timeoutMs: 180000`，将每次 Agent 任务限制为 3 分钟；省略则不设此期限。项目指令、任务正文模板（`messageTemplates`）和 Skills 在 Proposer 等调用组件中配置。

## 推理优化

推理优化可用 `evaluator.inferencebench` 的 `benchmark.name: aisbench` 和内置 SSH Solver，也可选择 `agentx` 及其回放 Solver。基线和候选使用相同的评测负载。Runtime 统一执行 Recipe 的 `budget` 所定义的实验级上限。

对于 `policy.parameter-agent`，`policy.config.candidatesPerRound` 默认为 4，可设为 1 至 6。调优 Proposer 基于同一个当前最优版本生成候选，按优先级排序，每批最多返回该数量。Policy 按顺序直接调用 `evaluator.inferencebench`，再用更新后的当前最优版本生成下一批。`maxTrials` 限制所有批次的候选尝试总数。已确认且完成清理的启动失败记为失败 Measurement，并拒绝该候选；SDK 评测失败、取消、收集不完整或清理状态不明会停止实验。失败基线不能启动搜索。

`policy.config.maxTrials` 必须为正整数（默认 8），同时限制提案轮数，避免反复空提案
形成无限循环。无修改提案的原因会通过 `observations.previousNoChangeReason` 传入
下一轮，在上限允许时继续基于当前最优候选提案。空提案消耗一轮提案机会，不消耗
候选次数，也不重启基线。Runtime 的时间、操作次数和评测次数
预算，以及取消、错误和清理状态不明，仍可独立停止执行。Policy 的 `stopReason`
在达到候选上限时为 `max-trials`，先达到提案轮数上限时为 `max-proposal-rounds`，
其他情况为 `null`。预算耗尽原因记录在实验顶层，并通过 `partialOutput` 保留最后
已提交的当前最优结果。

Parameter Agent 的 Proposer 默认用 `training-summary` 读取实测吞吐量和延迟。Memory 默认在每轮搜索结束后运行。Recipe 开启 Reflection 并使用默认触发规则时，Reflection 也在此时运行。两者复用声明的 `agent` 绑定，默认使用 `training`，可读取执行文件及已授权的评分反馈。若某一模块需要对评判结果盲测，请像 Harness² 一样在该模块配置文件中显式设置 `evidence: { view: execution }`。只需要评分和精简执行预览时，选择 `training-summary`。Recipe 可用 `memory: false` 或 `reflection: false` 单独禁用。可通过外部配置文件指定目标、提示词、授权范围及预算。见 [Memory](memory_zh.md) 和 [Reflection](reflection_zh.md)。

这是可复用的单文件配置搜索编排；目标、研究方法和专家角色由 Recipe 及其资源提供。
Evaluator 绑定仍要求 `contract.inferencebench`，selector 要求
`contract.selector-metrics`；其他评测契约需使用兼容适配器或另一个 Policy。

默认的 `selector.inference` 用 `metric` 和 `direction` 定义主优化指标，用 `constraints` 定义性能目标，并通过 `prerequisite: true` 标记在目标值比较前执行的硬性要求。它允许在全部达标前接受约束违反程度减小的候选，同时防止已满足的约束退步。选择规则见[内置组件](built-in-components_zh.md#loop-组件)。Policy 保留当前最优版本，并用 `candidateFeasible` 单独报告是否达标，不将其等同于候选是否被接受。

设置 `application.inference.config.remote.discoverParameters: true` 后，启动器会在初始化时报告当前安装版本的参数目录。Agent 可在 `context/input.json` 的 `target.parameterCatalog` 中读取。vLLM Ascend 示例已启用此功能，并将目录限制为明确列出的性能参数；精度、量化、投机解码和结构化配置均不开放。

## Proposer 文件编辑

`proposer.agent` 在 `candidate/` 中编辑父候选的副本。Agent 可以在最终回复中说明修改理由。Application 根据 Target 和 `editConstraints` 校验捕获的文件。

批量提案按优先级编辑 `candidates/01/`、`candidates/02/` 等目录，可将各候选的理由写入 `notes/01.md`、`notes/02.md` 等对应文件。所有副本均无变化时，Proposer 返回 `no-change`。

## Agent 交付与补交

文件校验失败或缺少必需的交付内容时，Runtime 最多要求补交三次，共用本次调用的预算和截止时间。已通过校验的文件和工具调用会保留。批量 Proposer 按优先级提交合格的改动。若有副本被拒绝，且没有任何改动通过校验，则提案失败。缺少必需的工具提交也会导致交付失败。

## 限制与预算

如果还有下一轮指标搜索，策略会为每个通过正确性校验、未达到采纳阈值且耗时不超过当前最优 1.05 倍的不同候选采集一次性能数据。每次采集都计入已配置的实验评测预算。

对以耗时为目标的 Ascend C 搜索，如果还有下一轮指标搜索，策略也会为每个通过正确性校验、比当前最优慢超过 5% 的不同候选采集一次性能数据。第一轮指标提案可以参考一个符合该条件的静态候选。指标轮中这类候选采样成功后，策略可以将无提升早停推迟一轮。下一轮提案仍从当前最优版本出发，并可参考该候选的源码和采样结果。用 `maxRounds` 限制指标轮数，用 `budget.evaluationRuns` 限制整个实验的评测调用次数。常规选版阈值和最终完整调用验收继续生效。

实验预算耗尽时，Runtime 会记录 `stopReason: budget-exhausted`，并用 `budgetMetric` 标明触及的上限。Runtime 在 `usage.operations` 中记录操作调用次数。设置 `budget.operations` 可限制整个实验的操作调用次数。省略时仍统计次数，不设上限。使用 `arsi show <experiment-id>` 查看记录。如果能用最近一次已保存的检查点计算并验证 Policy 输出，记录还会包含 `partialOutput`。对于 `policy.parameter-agent`，部分结果会保留已有的当前最优候选和测量，即使 `candidateFeasible` 为 false。实际停止原因以实验记录顶层的 `stopReason` 为准。

声明 `partial_output` 的策略在运行错误或取消得到处理时也会保存部分结果。算子搜索返回的 `bestCandidateRef` 和 `bestMeasurementRef` 指向已确认的最佳候选及其测量。`finalMeasurementRef` 或 `finalDecisionRef` 为 null 表示对应的最终步骤尚无已提交结果。如果进程退出前未能保存终态，使用 `arsi show <experiment-id> --checkpoint` 可以只读查询已提交的检查点，实验状态和执行进度保持不变。

Recipe 中省略的绑定配置会先继承 Policy 默认值。下表的“缺省时”指对应配置最终仍未设置该项的情况；其他层的限制仍可能生效。

| 位置                                  | 配置项                                             | 含义                                                                                                    | 缺省时                                                                            |
| ------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Recipe                                | `budget.operations`                                | Runtime 操作调用总数上限，包含嵌套调用。                                                                | 无实验级次数上限。                                                                |
| Recipe                                | `budget.evaluationRuns`                            | 评测调用总数上限；一次调用可包含多个任务，OperatorBench 的评测和性能分析调用均计入。                    | 无实验级评测次数上限。                                                            |
| Recipe                                | `budget.evaluationTasks`                           | 启用正式评测协议时，每次调用 AgentBench 训练评测或正式评测前按任务 ID 数量计费。失败的调用也可能消耗额度。 | 无实验级任务次数上限。 |
| Recipe                                | `budget.elapsedWallMs`                             | 整个实验的经过时间上限，单位毫秒；恢复时包含中断期间，不会重新计时。                                    | 无实验级运行时长上限。                                                            |
| Recipe                                | `budget.cleanupReserveMs`                          | 释放实例、关闭插件等清理工作的时长上限，单位毫秒，单独计时。                                            | 无 Runtime 清理期限。                                                             |
| Pi                                    | `maxTokens`                                        | 单次模型请求的最大输出 Token 数。                                                                       | 不发送输出 Token 上限，由模型服务决定。                                           |
| Pi                                    | `contextWindow`                                    | Pi 用于上下文管理的窗口大小，单位 Token，应与模型能力匹配。                                             | 262144 Token。                                                                    |
| Pi                                    | `timeoutMs`                                        | 单次模型请求的时长上限，单位毫秒。                                                                      | 底层 HTTP 客户端使用 600000 毫秒（10 分钟）。                                     |
| Pi                                    | `executionTimeoutMs`                               | 完整 Agent 调用的时长上限，单位毫秒，包含请求、工具、压缩、重试等待和子 Agent。                         | 无整次调用的独立时长上限。                                                        |
| Codex / Claude Code / DSH / OpenCode / TRAE CLI | `timeoutMs`                                        | 完整 Agent 调用的时长上限，单位毫秒。                                                                   | RSI 不为该调用设置独立超时。                                                      |
| Watchdog | `watchdog.timeoutMs` | Agent 每次排查故障最多可用多少毫秒。 | 默认 30 分钟。如果 Agent 的任务时限更长，则沿用该时限。 |
| Operator Proposer                     | `modelRequestTimeoutMs`                            | 一个完整模型阶段的共享时长上限，单位毫秒，包含工具续调与子 Agent。                                      | 120000 毫秒（2 分钟）。                                                           |
| AgentBench Evaluator                  | `services.<service>.maxTokens`                     | 被测 Agent 所用模型服务的每轮输出 Token 上限。                                                          | 由 Solver 或模型服务的默认设置决定。                                              |
| AgentBench / InferenceBench Evaluator | `run.timeoutSeconds`                               | 单个基准任务一次执行的时长上限，单位秒。                                                                | 使用 SDK 基准 profile 的值；profile 未指定时为 7200 秒（2 小时）。                |
| OperatorBench Evaluator               | `benchmark.config.timeoutSeconds`                  | 单次算子评测或性能分析的时长上限，单位秒。                                                              | 默认 300 秒。启用性能分析时为 `maxAttempts × attemptTimeoutSeconds + 300` 秒。    |
| OperatorBench Evaluator               | `benchmark.config.profiling.attemptTimeoutSeconds` | 一次性能分析尝试的时长上限，单位秒。                                                                    | SDK 默认 300 秒（5 分钟）。                                                       |
| Inference Application                 | `remote.timeoutMs`                                 | 一次远端脚本调用的时长上限，单位毫秒。                                                                  | 无远端调用的独立时长上限。                                                        |
| Inference Application                 | `healthcheck.timeoutMs`                            | 等待推理服务就绪的时长上限，单位毫秒。                                                                  | 远端模式继承 `remote.timeoutMs`；该值也未设置或使用本地模式时，不设就绪等待上限。 |
| Pareto 演化提案器                     | `maxRounds`                                        | 逻辑尝试轮数上限，包含无修改和被拒绝的尝试。                                                            | 必填，无默认值。                                                                  |
| Pareto 演化提案器                     | `maxRollouts`                                      | 初始评分、父候选与提案比较、种群选择消耗的任务 rollout 总额度，与评测调用次数预算分别计算。             | 必填，无默认值。                                                                  |
| Optuna Proposer                       | `python.timeoutMs`                                 | 单次 Python worker 调用的时长上限，单位毫秒。                                                           | 无单次 worker 调用的独立时长上限。                                                |
| Optuna Proposer                       | `maxSamplingAttempts`                              | 整个搜索的采样尝试次数上限，包含不进入评测的重复参数组合；评测次数另由 `policy.config.maxTrials` 限制。 | 不额外限制采样尝试次数。                                                          |
| Memory 或 Reflection | `budget.timeoutSeconds` | 单次 Memory 或 Reflection 调用的墙钟时间上限，单位秒。 | 无额外的时长上限。 |
| Memory 或 Reflection | `budget.evidenceBytes` | 单次证据投影的字节上限。 | 无额外的模块级字节上限。 |
| Target                                | `entries[].content.maxBytes`                       | Target 条目内单个文件的内容大小上限，单位字节。                                                         | Target 不设置单文件大小上限。                                                     |
| Target                                | `constraints.maxChangedFiles`                      | 一次候选提交最多允许修改的文件数。                                                                      | Target 不限制变更文件数。                                                         |
| Target                                | `constraints.maxChangedBytes`                      | 一次候选提交中，变更文件的内容总大小上限，单位字节。                                                    | Target 不限制变更文件的内容总大小。                                               |
| Policy 调用步骤                       | `steps[].with.editConstraints.maxChangedFiles`     | 契约支持时，限制这次编辑最多修改多少个文件。                                                            | 不增加这次编辑的文件数上限；Target 等已有约束仍生效。                             |
| Policy 调用步骤                       | `steps[].with.editConstraints.maxChangedBytes`     | 契约支持时，限制这次编辑的变更文件内容总大小，单位字节。                                                | 不增加这次编辑的字节数上限；Target 等已有约束仍生效。                             |
| Policy 调用步骤                       | `steps[].with.editConstraints.maxChangedSubtrees`  | 候选编辑最多涉及多少个 Target 条目对应的文件或目录范围。                                                | 不限制这次编辑涉及的 Target 条目数量。                                            |

搜索行为沿用 Codex 原生配置。含专家角色的调用保留父 rollout，供完整上下文的原生委派使用；无角色调用仍使用临时线程。已确认且清理完成的起服失败可被拒绝后继续；SDK 评测失败、取消或清理不明会停止实验。

## 自适应实验权限

Recipe 可用 `evolutionScope.plugins` 限制编辑、`pluginRuntime` 限制执行、`evaluationProtocol` 保留宿主评测权。三个字段独立，省略时保持原有行为。运行协作式插件时，将 `pluginRuntime.execution.trust` 设为 `cooperative`，`minimumIsolation` 设为 `[separateProcess]`。提供非负的 `maxAddedBindings` 和正整数 `workerTimeoutSeconds`。新增绑定默认无特权，只有 `added.services` 和 `added.invoke` 明确授权才开放。已有别名使用同节的 `bindings`。重试时定义锁拒绝权限变化。

在 `invoke` 中列出获准的目标别名。开发时可暂时引用尚未创建的依赖，激活前每条依赖都要与声明的契约匹配。冻结绑定也会冻结它声明的依赖。替换业务 Agent 后，Reflection 仍使用原来的 Agent。

新增或指定绑定的授权项中可用 `maxInFlight` 降低实现的并发上限，插件未声明时默认串行。此队列独立于实验并发。每次调用都有独立取消信号，排队期间也可取消。

### 选择源码与依赖

用相对 Recipe 的 `pluginRuntime.sourceDirectories` 额外提供 `<plugin-id>.json` 快照。每份快照包含 `pluginId`、`implementationDigest`、`entry`、相对路径到 UTF-8 文本的 `files` 映射、`resources`、`readonly` 路径和文件映射的规范摘要 `sourceDigest`。内置和外部快照中应恰有一份匹配。缺少快照时拒绝修改，替换需独立授权。

用 `pluginRuntime.npm` 批准已安装的精确版本，例如 `{"yaml":"2.9.1"}`。编译器仅向临时目录映射获准的包，记录发行包锁文件摘要，不运行安装器或包脚本。依赖缺失时请单独更新受信安装环境。

### 导入插件

将 `bindings.<alias>.package` 设为相对 Recipe 的导出目录，提供本地 `config` 并省略该绑定的 `plugin`。通过 `pluginRuntime.bindings.<alias>` 显式授权运行服务。单插件包必须满足现有 Policy 的要求。整套策略使用 `policy.package` 或 `policy.revision`，两者共用准入检查。新增绑定在没有单独授权时使用目标实验的 `added` 授权。框架核对已安装的执行器、契约、声明依赖和生效关系。后续编辑需另行指定 Reflection 目标。
