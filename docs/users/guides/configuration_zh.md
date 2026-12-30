# 配置实验

[English](configuration.md) | 简体中文 · [快速入门](../getting-started_zh.md)

## 官方发布版和源码优化

可以从 [Codex Skill 示例](../../../examples/harness/codex-greedy/runtime/recipe.yaml) 开始。在 `evaluator.yaml` 中指定任务、模型、Solver、`runtime`、`capabilities` 和 `resources`。在 `recipe.yaml` 中引用它，选择算法、优化用的 Agent、迭代次数和编辑权限。选择资源格式前，先查阅 [Solver 能力表](solver-matrix_zh.md)。

省略 `environment` 时，Evaluator 在检查、锁定和执行时都使用评测 Profile 的默认环境。例如 GPQA 和 TerminalBench 默认使用 Docker。使用只能在本机运行的安装时，请选择支持本机执行的题库并明确填写 `environment: local`。

使用托管发行版时，可省略 `evaluation.solver.config.runtime` 或设置 `runtime.version: latest`。Evaluator 在 ARSI 首次锁定实验时解析版本，后续各轮和续跑均沿用该版本。需要指定发行版时，直接填写 `runtime.version`。若版本查询失败，可用原实验 ID 加 `--resume` 重试。

- 已适配的本地安装使用 `runtime.source: local`，自备可执行文件或工程使用 `runtime.path`。程序依赖配套文件时，请提供完整工程。
- ARSI 自动从当前用户的原生目录捕获支持的资源，包括未授权修改的评测输入。只在可信环境运行，插件可能执行代码。指定版本与已识别的本地版本不一致时跳过发现。没有安装资源时从空基线或内置资源开始。
- 用 `optimization.discovery: false` 关闭简写 Recipe 的本机发现。显式基线、Artifact 或 Evaluator 的 `resources` 优先。指定源码工程时，只使用指定的工程和资源，源码编辑还要求授权并指定 `source.include`。恢复实验沿用锁定的自动捕获快照。
- 需要指定其他安装时，为 Doctor 和 Run 传相同的 `--home`、`--scope` 和 `--executable`。DSH 默认选择 headless 配置，其他配置可直接指定其目录。Custom 没有约定目录，可指定资源路径或显式提供安装目录。

官方发行版沿用原有运行方式，不主动拉取源码。用户提供工程时指定 `runtime.path`，保留对应原生协议就继续使用原生 Solver。Evaluator 识别已支持的标准工程。显式指定的 `runtime.build` 优先。CLI 适配器支持用 `runtime.entry` 指定不同的入口，Python 和 SDK 适配器要求保留原生工程结构。全新 Agent 协议使用 `custom`。

[自研程序示例](../../../examples/harness/custom-greedy/source/recipe.yaml) 使用 `name: custom` 和 `runtime.path`，不需要编写 Evaluator 插件。目录使用 `runtime.entry` 指定入口，必要时用 `runtime.build` 构建。默认从标准输入接收提示并向标准输出写答案。`invocation.args: ["--task", "{task}"]` 将题目作为一个参数传入。程序可读取 `ARSI_SKILLS_DIR` 目录内的技能。

简写配置统一使用 `algorithm: greedy`。对应的 `policy.greedy` 在相同任务上比较新候选和当前最优候选，默认按 `successRate` 选优，平分保留原候选。用 `optimization.editable` 指定优化对象。

Greedy 简写与完整 Recipe 使用相同的顶层 `memory` 设置。支持工具的 Worker 默认启用 [Memory](memory_zh.md)，纯文本 Pi 默认关闭。设置 `memory: false` 可关闭记录、查询和结束时的 Dreaming。

| 可编辑范围        | 允许的改动                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `[skill]`         | 创建或修改 Skill 的 Markdown 文件。即使提供源码，工程也保持只读。                                                                |
| `[source]`        | 仅修改所提供工程内匹配 `optimization.source.include` 的文件。                                                                    |
| `[source, skill]` | 在同一个候选中同时优化源码与 Skill，配置见下方。                                                                                 |
| 具名资源          | 指定具体文件、字段和操作。增加 `source: true` 和源码范围即可[联合优化](../../../examples/harness/dsh-greedy/joint/recipe.yaml)。 |

```yaml
algorithm: greedy
evaluation: ./evaluator.yaml
iterations: 1
worker: agent.codex
optimization:
  editable: [source, skill]
  source:
    include: ['src/**/*.ts']
    protected: ['src/auth/**']
    changes: [modify]
```

允许修改源码时，Portable 产物摘要随候选变化。构建配方和目标平台仍是固定比较条件。只优化资源时，运行产物也必须保持一致。

[计算器示例](../../../examples/harness/custom-greedy/joint/recipe.yaml)同时修改 `project/` 下的源码模块和 `resources/` 下的 Skill。只授权目标模块，保护测试、依赖锁和访问控制。捕获前移除凭证和私有文件。

完整 Recipe 也能用 [WikiSkill](../../../examples/harness/dsh-wikiskill/recipe.yaml) 等现有策略。使用标准 Evaluator 时可省略 `application.config.harness` 和默认的 `root: resources`。Gym 仍需指定 Harness 名称。纯源码目录使用 `root: source`，同时提供源码和独立资源目录时使用 `root: project`。`plugins/` 是原生资源目录下的子目录。通过 Target 限定可编辑路径，除非需要修改插件清单，否则应保护该文件。

使用完整 Recipe 时，Target 决定项目是否允许修改源码。如果 Evaluator 已通过 `runtime.path` 指定源码目录，可以省略 `application.config.baseline`。使用 `root: project` 时，仍可通过 `application.config.resources` 单独指定资源目录。合并时，空目录不提供额外文件。对于资源或项目基线，ARSI 在捕获初始候选前合并基线资源和 Evaluator Binding 明确指定的资源。两个来源出现相同的资源 ID 时，即使文件内容不同，也会报错，请只在一处声明。加载额外资源不会扩大 Target 的编辑权限。纯源码基线中，Binding 提供的资源保持固定。Greedy 的预检和实际评测使用相同的显式 `unitIds`。

[Gym](../../../examples/harness/dsh-gym-gaia/README.md) 自行管理运行时，仅接受 DSH 插件。临时传输清单不进入导出结果。

[SWE-bench Pro 示例](../../../examples/harness/README.zh-CN.md#swe-bench-pro)在 Docker 中使用 Codex 发行版和 Pi 优化 Agent 运行一道 Ansible 任务。

## 选择允许优化的资源

按快照中的实际名称授权。[插件示例](../../../examples/harness/codex-greedy/runtime/plugin/recipe.yaml)只选择指定插件内的一个 Skill。未选路径保持只读。

下面的片段适用于已捕获对应资源并显式声明 `enabled` 的 Codex。允许修改插件内指定文件、禁用该插件、启用指定 MCP 服务及调整一个参数。该授权不能改 MCP 地址，也不能重新启用插件。

```yaml
optimization:
  editable:
    plugins:
      - name: arithmetic
        include: [skills/check-product/SKILL.md]
        operations: [modify, disable]
    mcpServers:
      - name: proof
        operations: [enable]
    nativeConfig:
      fields:
        /agents/max_threads: { type: integer, min: 1, max: 3 }
```

- `create`、`modify`、`delete` 分别控制文件新增、修改和删除。使用 `include` 指定插件内部的相对路径。授权整个插件目录时也涵盖 Solver 声明的隐藏清单文件。`protected` 优先。每轮同时检查相对父候选及最初基线的变化，无法通过先删除再重建绕过修改权限。
- `enable` 和 `disable` 分别限定一个变更方向。Codex 在已捕获的 TOML 中操作唯一的插件或 MCP 注册。其他 Harness 选择命名资源并通过 `activation.json` 表示候选状态。每轮校验发生变化的 ID 及方向，单独授权开关不会放开内容。显式操作与 `nativeConfig.fields` 配合使用，不允许放开整个配置文件。

`plugins: [arithmetic]` 授权整个包。`include` 指定包内已经存在的相对路径，默认情况下单文件只允许修改，目录允许修改和新建内部文件。未选中的插件清单、Hooks 和代码保持原样。禁止使用通配符、链接和上级路径，重复和重叠选择会报错。授权整个插件时，优化可能改变拥有求解程序权限的执行代码。

删除整个资源时，指定 `operations: [delete]` 并省略 `include`，删除最后一个文件时一起移除对应注册项。新增资源需按名称授权 `create`。

从空基线创建本地 Skill 和插件时，选择 `worker: agent.pi`，在 `optimization` 中按名称授权。

```yaml
optimization:
  discovery: false
  editable:
    skills: [{ name: verification, operations: [create, modify] }]
    plugins: [{ name: engineering, operations: [create, modify] }]
```

若只允许停用 [Qwen Code 的 verify Skill](../../../examples/harness/qwencode-greedy/runtime/recipe.yaml)，将目标改为停用该技能，将 `optimization.editable.skills` 替换为 `[{ name: verify, operations: [disable] }]`。去掉文件级 `include`，保留原文件内容。

多文件预设每步默认最多修改 8 个文件、256 KiB，单技能预设默认 1 个文件、64 KiB。预算必须是正整数。源码默认仅允许修改。可用命名资源的 `changes` 或 `optimization.source.changes` 限定操作。删除需明确授权 `delete`。自动检查通过后仍要审查差异。

在评测文件中用 `resources.activation` 声明初始值，或从带有 `activation.json` 的目录开始，二者只选一个。未指定时默认启用。候选状态示例为 `{"skills/verify":false,"plugins/inspection":true}`。使用规范 ID，例如 Pi 的 `extensions/review`。关闭整个插件会同时排除内部资源。`include` 只约束内容改动。评测、重放和独立导出仅包含生效文件。停用全部资源时，导出可以没有可运行资源文件。可在 `candidate.json` 查看操作。

### 限定可修改的配置字段

TOML、JSON 或 YAML 中已有的标量字段用斜杠分段，名称中的点保持原义。支持 `boolean`、`integer`、`number` 和 `string`。可用 `values` 限制取值集合，数值可设 `min` 和 `max`。命名的 `mcpServers` 条目也能用 `fields` 限定 JSON 文件。其余字段的解析结果必须保持一致。Solver 仍会校验最终配置。只有允许修改全部设置时才授权整份文件。

在插件或子 Agent 等命名目录中，`fields` 必须配合 `include` 精确选中一个已有配置文件，只允许修改该文件。对于已有字符串列表，`type: array` 必须枚举允许的完整组合。下例允许修改审核角色指令并在两组 MCP 工具之间选择。未列出的组合和空列表均不在本例授权范围内。

```yaml
optimization:
  editable:
    subagents:
      - name: reviewer
        include: [agent.toml]
        fields:
          /developer_instructions: { type: string }
    nativeConfig:
      fields:
        /mcp_servers/proof/enabled_tools:
          type: array
          values: [[verify_receipt], [verify_receipt, optional_audit]]
```

通过 `mcp/<name>.json` 修改指定 MCP 服务的描述文件，其他服务保持固定。DSH 使用 `nativeConfig.fields` 选择 `cordis.patch.yml` 中受支持的字段。

### 创作来源与联网检索

初始 Evaluator YAML 可以声明本地文件或明确指定的 HTTPS Git 资源。例如把 `resources.skills` 设为 `[{ git: https://github.com/your-org/your-repo.git, ref: v1.0, path: skills/product }]`。Evaluator SDK 下载该资源，ARSI 捕获文件并记录实际提交号。需要在多次启动时复现同一版本，请填写提交号。候选编辑只作用于捕获的文件，不能给 Evaluator 模板添加 Git 来源。新建 Skill 或插件时由优化器在本地编写内容。

显式操作、测试源码策略和可选检索复用 `policy.greedy` 并使用只返回文本的 `agent.pi`。目标 Solver 可以不同。Worker 接收限量的可编辑文本、目标和反馈摘要，不开放 Shell、文件系统工具或子 Agent。Application 校验每份完整文件和预算，再与初始基线比对。这个流程中新写的文件标记为 `arsi-authored`，修改或删除原有文件标记为 `user-provided`，无法确认创作方式的编辑器新增文件标记为 `candidate-created`。在导出的 `candidate.json` 中查看 `resourceChanges`。预览另列实际安装变更。

默认关闭联网检索。需要参考公开方案时，在 `optimization` 下添加 `research: { endpoint: "https://search.example.org/find", query: "inspection checklist design" }`，将示例地址换成可信 HTTPS 服务。只通过 `q` 发送明确指定的公开查询。服务返回 JSON 的 `results[].snippet`。拒绝跳转、附件和超过 64 KiB 的响应。最多使用五段文字，每段至多 600 个字符。不会跟随结果链接下载插件。运行前仍需检查生成的代码。Worker 限制不能替代针对 Harness、上游依赖安装、自定义构建命令和自定义实验的环境隔离。

## Recipe 字段与绑定覆盖

Recipe 包含以下顶层字段，完整 Recipe 示例见[快速入门](../getting-started_zh.md#2-编写-recipe-并选择内置-policy)：

| 字段                 | 必填                             | 职责                                                                  | 填写方式                                                                                                                                                                                                                                                                                                                   |
| -------------------- | -------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`      | 是                               | 指定 Recipe 的格式版本。                                              | 填写 Recipe 所使用的协议版本标识，如 `rsi.recipe/v1`（当前仅支持此版本）。                                                                                                                                                                                                                                                 |
| `id`                 | 是                               | 为这份实验配置命名。                                                  | 如 `my-terminal-skills`；某次运行的实验 ID 可通过 CLI 的 `--id` 指定。                                                                                                                                                                                                                                                     |
| `description`        | 否                               | 说明这份配置的用途。                                                  | 填写一段说明文字。                                                                                                                                                                                                                                                                                                         |
| `application`        | 是                               | 指定优化对象及其管理方式。                                            | `plugin` 填 Application ID，如 `application.harness`；`config` 填该实现需要的参数，如 `target`、`baseline`。 详见 [Application](built-in-components_zh.md#application)。                                                                                                                                                   |
| `policy`             | 是                               | 选择策略并提供参数。                                                  | 用已注册的 `id` 或相对于 Recipe 的目录 `path`。按需指定 `config` 和 `input`。                                                                                                                                                                                                                                              |
| `policyExecution`    | 本地目录或启用 Reflection 时必填 | 授权在 Runtime 进程中加载并运行 [TS Policy](writing-policies_zh.md)。 | 仅对可信的整个 Strategy 和未来修订填写 `{ trust: strategy }`。                                                                                                                                                                                                                                                             |
| `permissions`        | 否                               | 限制受管依赖安装。                                                    | `dependencies` 默认为 `locked`，可显式允许 `registry` 或 `unrestricted`。                                                                                                                                                                                                                                                  |
| `bindings`           | 否                               | 调整业务插件。                                                        | 用绑定名选择已有操作。每项可指定 `plugin` 和 `config`。                                                                                                                                                                                                                                                                    |
| `delivery`           | 否                               | 要求最终候选有对应的测量结果。                                        | 用 JSON 指针指定输出中的候选及其测量结果，如 `{ candidateRef: /candidateRef, measurementRef: /measurementRef }`。可加 `baselineMeasurementRef`，要求初始候选的测量完整、成功，且两次测量的 `comparisonKey` 相同、非空。使用标准指针或省略 `delivery` 时，若 TypeScript Policy 返回的三个顶层引用均非空，也会自动校验基线。 |
| `budget`             | 否                               | 设置实验的调用次数、运行时长等上限。                                  | 如 `evaluationRuns: 20`、`elapsedWallMs: 21600000`；详细字段见[限制与预算](#限制与预算)。                                                                                                                                                                                                                                  |
| `memory`             | 否                               | 控制 Session 记录、查询和 Dreaming。                                  | 省略时沿用 Policy 设置。用 `false` 关闭，`true` 开启，或用 `{ configFile: ./memory.yaml }` 整体替换设置。见 [Memory](memory_zh.md)。                                                                                                                                                                                       |
| `watchdog`           | 否                               | 实验出错时自动处理。                                                  | 默认 `basic`。设为 `false` 可关闭，设为 `{ mode: repair }` 可允许 Agent 调整本次实验的设置。见 [Watchdog 使用指南](watchdog_zh.md)。                                                                                                                                                                                       |
| `reflection`         | 否                               | 允许 [Reflection](reflection_zh.md) 改进 Strategy。                   | 默认为关闭。填写 `true` 或 `{ configFile: ./reflection.yaml }`，同时显式授权执行。                                                                                                                                                                                                                                         |
| `evaluationProtocol` | 否                               | 配置独立验收。                                                        | 指定锁定的评估器、任务划分、评分和覆盖要求，可选配验收计划与反馈。                                                                                                                                                                                                                                                         |

下面的 Recipe 片段选择一个本地目录。先检查整个目录及其依赖。授权涵盖模块顶层代码、检查、测试、运行和迁移。启用 Reflection 时也涵盖生成的修订。旧版的 `reflection: true` 本身不足以授权。

```yaml
policy:
  path: ./search
  include: [../shared-search]
  exclude: [scratch]
policyExecution: { trust: strategy }
permissions: { dependencies: locked }
```

目录只需提供 `policy.ts`。在 `definePolicy` 中声明元数据、Schema 和默认值。可用 `bindings.ts` 声明业务插件。`include` 加入共享文件或目录，`exclude` 支持路径模式。Runtime 不读取 `.gitignore` 来选择文件，自动跳过版本控制、安装目录、构建产物和常见凭据文件。不要放入实验数据或密钥，使用环境变量引用。禁止符号链接。

Recipe 覆盖在创建初始版本时合并一次。对象逐字段合并，数组、标量和 `null` 整体替换，更换插件会清空旧配置。资源路径相对于声明它的文件。共享目录存在时，`strategy.layout.json` 指向入口。

Runtime 将完整生效配置写入 `policy.ts` 旁的 `config.json`。`policy` 保存策略配置，`bindings` 下的每个绑定包含 `plugin` 和 `config`。本地插件使用 `local.<id>`，已注册插件使用注册 ID。修改导出的 Strategy 或 Reflection 草稿时，直接编辑 `config.json`。TypeScript 和 Schema 默认值仅用于初始化，删除的配置项不会自动补回。更换实现时同步调整绑定和配置。本地资源必须位于导出的目录树内。

在 Strategy 自己的 `package.json` 内声明 npm 依赖。Node.js 内置模块和 `arsi/policy` 无需声明。默认的 `locked` 模式按冻结的 `pnpm-lock.yaml` 安装。后续修订可以调整 `package.json` 的格式，修改描述、许可证等元数据。依赖声明、来源、解析设置、脚本和锁文件必须保持不变。使用 `registry` 允许从已配置的仓库更新依赖，使用 `unrestricted` 进一步允许其他来源及生命周期脚本。每个版本独立安装。安装权限不限制 Node.js 的原生文件、网络和子进程访问。

### 独立验收

省略 `evaluationProtocol` 即关闭验收。配置后，Runtime 默认在实验结束时验收 Policy 选中的候选。下例假设宿主已注册 `grader.reference`。任务划分必须互不重叠，业务评估使用公开任务，不得请求验收的验证或测试任务。

```yaml
evaluationProtocol:
  evaluator: { plugin: grader.reference, config: {} }
  dataset: { id: review, version: '1' }
  splits:
    train: [public-1]
    validation: [held-out-1, held-out-2]
    test: [final-1]
  scoring: { rule: mean, metric: score, range: [0, 1] }
  coverage: { repeats: 1, missing: block }
  schedule: { every: 5 }
  feedback: [score]
```

`schedule: final` 表示仅在实验结束时验收。上例还会每发布 5 个不同候选执行一次验证，初始候选计入数量。最终验收复用同一候选已核实的验证结果，测试集仅在结束时使用。Runtime 锁定评估器、配置与评分资源，分别核实每次调用和每个任务的分数。对于评估器通过 Schema 或 `evaluationResources` 声明的本地文件和目录，Runtime 将独立副本存入实验，并在每次验收调用前后校验副本。恢复时可从归档补齐缺失的副本，无需读取原始文件。已被修改的副本会导致恢复失败。验收协议的摘要保持不变。缺分或证据不一致时将验收标为失败，保留原有业务选择和测量引用。

默认不向 Strategy 提供验收反馈。`feedback` 可授权读取 `score`、`candidateRef` 或两者。通过 `await ctx.facts.list('acceptance')` 获取已授权的成功验证结果。该接口不提供测试分数、隐藏任务或原始验收制品。

## Agent 与环境变量

分别配置优化流程使用的 Agent 和被测系统使用的 Evaluator。Agent 可选 Pi（在 Recipe 中配置模型服务）或本机已安装的 Codex、Claude Code、DSH、OpenCode 或 TRAE CLI。

Watchdog 默认使用 Policy 中唯一的 Agent。如果有多个或一个都没有，默认使用 `agent.pi`。要自行选择，请把 `watchdog.agentRef` 设为 Policy 中的 Agent 绑定名。

### 环境变量

RSI 不会自动加载 `.env` 文件，需要在启动 CLI 的进程中导出变量。原生 Agent CLI 仍可能按自身规则加载配置或环境文件。

- **模型环境变量由具体组件及其配置决定，框架没有一组统一必填的模型环境变量。**

### Evaluator

从源码安装 ARSI 时，请先检查 `pnpm store path`。如果路径位于 `node_modules` 内，请将 `PNPM_CONFIG_STORE_DIR` 设为 `node_modules` 之外的目录，再运行 `pnpm install --frozen-lockfile`。否则，Evaluator SDK 生成的类型声明可能会引用临时源码，导致 ARSI 构建失败。

Evaluator 插件使用已安装的 Evaluator SDK 的配置类型和解析器。RSI 绑定候选实例、选定任务和本次调用的输出目录，将 SDK 解析后的配置写入文件，再扣除评测预算。凭据使用环境变量引用。SDK 在评测启动时应用默认值并校验 benchmark 专属参数，此时出错会消耗一次 `evaluationRuns` 预算。

当 `application.harness` 使用 `evaluator.agentbench` 时，ARSI 会在保存恢复设置或导出回放配置前检查 Evaluator 配置。API Key 请写成 `${MODEL_API_KEY}`，也可以按 Solver 的支持情况使用原生登录。Watchdog 恢复时不能覆盖这些凭证变量。Policy、优化用的 Agent 和其他插件按各自的规则校验配置。

`evaluator.agentbench` 的 `services` 配置被测 Agent 在基准任务中使用的模型服务，与优化流程中的 `agent` 绑定分别配置。下面以 TerminalBench 4.0 为例：

```yaml
# Recipe excerpt
bindings:
  evaluator:
    plugin: evaluator.agentbench
    config:
      protocol: harness
      services:
        default:
          model: ${EVALUATOR_MODEL_NAME}
          base_url: ${MODEL_ENDPOINT}
          api_key: ${MODEL_API_KEY}
      evaluation:
        solver:
          name: dsh
          config: { runtime: { version: 0.2.2-rc.1 } }
      benchmark:
        name: terminalbench
        version: '4.0'
```

`services.default` 中的 `model`、`base_url` 和 `api_key` 分别指定模型名称、服务地址和凭据环境变量引用。

AgentBench Binding 保持评测条件固定，按需把完整的候选资源目录和源码目录分别绑定到 `evaluation.solver.config.resources.path` 与 `evaluation.solver.config.runtime.path`。每次调用都会按所选任务 ID 生成[可独立复测的配置](running-experiments_zh.md#独立复测-harness-候选)，保留原始模板。

如果优化器需要任务的公开提示词，可在 Evaluator 配置中设置 `evaluation.includeTaskAnswer: true`，使 SDK 保存任务数据。RSI 将其中的公开提示词作为 `task-input` 执行证据提供给后续插件，参考答案仍保留在私有原生记录中。

若要在提案前对照题目、执行轨迹和评分反馈逐题分析，可为 [Harness Verifier](verifier_zh.md) 配置独立 Agent。

InferenceBench 通过 `evaluation.workload` 接收推理负载，通过 `evaluation.concurrency` 接收并发点，通过 `evaluation.target.load` 接收压测机设置。ARSI 从当前 Application 实例取得模型、端点和凭据引用，填入 `evaluation.target.service`。AISBench 通过 SSH 连接压测机。其他服务选项写在 `evaluation.target.service` 中，凭据引用在 `application.config.credentials.apiKeyEnv` 中配置。[网格搜索 Recipe](../../../examples/artifacts/inference/parameter-grid/recipe.yaml) 展示了并发数为 4 的 AgentX 回放配置。

OperatorBench 使用 SDK 的 `kernel` benchmark 和 RSI 的 `task.directory`。内置算子搜索会为该评测器设置 `task.requireReplay: true`。Doctor 和评测器初始化都会在首次评测前检查 `task.json` 中的回放声明并读取适配器。独立的常规评测可以省略该设置和回放适配器。选定 case 后，RSI 会在获取候选实例前生成并校验本次评测的完整 SDK 配置。kernel replay 使用 operator 模式。Recipe 必须省略整个 `services` 字段，填写空对象也会报错。`repeat`、`python`、`profiling` 等算子参数直接写在 `benchmark.config` 下。OperatorBench 在 SDK 任务清单、`evaluate` 响应和已完成评测的测量条件中显式记录算子格式（`triton-ascend` 或 `ascendc`）。RSI 用候选源码和参考实现生成清单，绑定选定的 case 和 seed，并在调用目录内保存索引和结果。执行 `profile` 时会开启采集并禁用缓存。参见[算子 Recipe](../../../examples/artifacts/kernel/transpose-copy-triton/recipe.search.yaml)。

在 `task.json` 中，`contract.output` 可以是单个张量契约，也可以是非空张量契约数组。使用数组时，参考实现和候选都要按声明顺序返回 Python 元组。每个输出均声明 `shape`、`dtype`（`float16`、`bfloat16`、`float32` 或 `int8`）、`contiguous` 和 `independent`。SDK 逐个校验张量，整数值须完全相同。

严格张量检查默认要求数值有限。若某个用例专门测试 NaN 或无穷值，请在该用例的 `contract` 中将 `nonFinite` 设为 `"match-reference"`。输入保护和输出比较会要求 NaN 的位置相同，无穷值的位置和正负号也相同。有限值沿用配置的容差，整数必须精确匹配。`replay.py` 中也要采用相同规则。

在 `policy.config.caseIds` 中按顺序列出 `task.json` 中的用例 ID，不能重复。每个用例使用自己的 `seed` 独立运行。用例可用完整的 `contract` 覆盖任务默认契约，并用 `group` 标注性能分析和耗时反馈的分组。请确保 `problem.py` 能根据每个种子生成对应输入，`replay.py` 支持相应的用例和种子。多用例评测时，提议器可从 `context/task/case-metrics.json` 读取逐例耗时。每轮完成性能评测后，搜索历史会在 `experience.evidence.caseGroups` 中分组保存当前最佳版本与候选的耗时和精度判定，包含未采纳的候选。RSI 在复用历史前会根据原始测量核对这些数据。

所有选中的用例都必须通过精度检查。多用例的 `latencyMeanMs` 取各计分用例 SDK 平均耗时的几何平均值。设置 `validationOnly: true` 可让该用例退出搜索排名，至少保留一个计分用例。若要报告 `speedupVsBenchmark`，请为所有计分用例设置正数 `benchmarkUs`，单位为微秒。该指标先将每个用例的固定参考耗时除以相同单位的实测耗时，再取几何平均。`speedupVsReference` 使用 SDK 的参考实现。交付检查的完整调用耗时取所有选中用例平均耗时的几何平均值，包含验证用例。

使用 NGO 启动器时，若编译器将错误定位到生成的核函数源码，候选检查会失败，修复步骤会收到编译诊断。工具链或设备故障仍会中止评测。一次搜索应使用同一个评测器构建版本。若更换了构建版本，请从冻结基线启动新实验，确保所有测量使用同一版本。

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

- **用户负责准备环境**：安装或更新所选 CLI，并在 Recipe 中选择对应的 Agent 后端。使用启动 RSI 的同一系统用户完成 CLI 登录或模型服务配置，再通过 CLI 确认模型可用。API 地址和密钥由 CLI 配置管理。
- **RSI** 准备工作区、提示词和会话，运行 CLI，校验结果，并清理临时文件和进程。

| 后端                           | 安装与配置说明                                                                   | 登录或验证                                                                        | Recipe 的 `plugin` |
| ------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------ |
| Codex                          | [官方文档](https://developers.openai.com/codex/cli/)                             | [配置 ARSI 的 Codex 会话目录](#codex-会话目录) 并在该目录验证模型可用             | `agent.codex`      |
| Claude Code 2.1.248 或更高版本 | [官方文档](https://code.claude.com/docs/en/setup)                                | `claude auth login` 登录，`claude auth status` 检查；运行 `claude` 验证模型       | `agent.claudecode` |
| DSH                            | [官方文档](https://github.com/deepseek-ai/deepseek-harness/tree/master/apps/cli) | 配置 headless profile 后，运行 `dsh --profile headless "Reply with OK."` 验证模型 | `agent.dsh`        |
| OpenCode V2                    | [官方文档](https://opencode.ai/docs/cli/)；`npm install -g @opencode/cli`        | 运行 `opencode` 配置并验证模型                                                    | `agent.opencode`   |
| TRAE CLI                       | [官方文档](https://docs.trae.cn/cli_get-started-with-trae-cli-2?lang=zh)         | 沿用 CLI 的 API 配置，或用 `traecli login status` 检查账号登录状态                | `agent.trae`       |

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

| 后端        | 模型与推理配置写法                                                                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex       | `options: ["-c", 'model="your-model"', "-c", 'model_reasoning_effort="high"']`                                                                           |
| Claude Code | `options: ["--model", "sonnet", "--effort", "low"]`                                                                                                      |
| DSH         | 在 headless profile 中设置模型。启用会话持久化后，`options: ["--session-id", "existing-session-id"]` 可续接同一数据目录中此前未要求文件交付的 RSI 会话。 |
| OpenCode V2 | `options: ["--model", "provider/model#variant"]`，其中 `#variant` 后缀可省略。                                                                           |
| TRAE CLI    | `options: ["-c", 'model="your-model"']`                                                                                                                  |

交付文件时，Agent 在准备好的工作区启动新会话。请省略续接会话或切换工作区的原生参数，例如 DSH 的 `--session-id`、OpenCode 的 `--session` 和 Claude Code 的 `--worktree`。

Dreaming 整理经验时，Claude Code、DSH 和 OpenCode 分别启动独立会话。它们在解析参数值之前就会忽略绑定中指定的会话，因此无需设置只用于旧会话 ID 的环境变量。同一次调用需要补交结果时，Runtime 仍可续接该调用自己的会话。

启用 Memory 工具后，即使任务只读，Claude Code 和 OpenCode 也需要使用准备好的工作区。请移除 `--worktree`、`--dir` 等切换工作区的参数。接入 Memory 的业务任务还应省略 `--resume`、`--session` 等续接会话的参数，即使旧会话属于同一项目。

RSI 保留共有的 `-`、`--`、`-h`、`--help`、`-V` 和 `--version`。下列后端专用参数也由 RSI 管理。无论参数和值分开填写，还是写成 `--flag=value`，Recipe 校验都会拒绝直接填写的保留参数。如果展开后的参数命中保留规则，调用会在 CLI 启动前报错。Claude Code 的保留短参数也不能通过 `-cv` 等组合写法传入。

| 后端        | 保留的协议参数                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Codex       | `--listen`、`--stdio`、`--print-startup-config`、`--startup-sign-out`，以及 `daemon`、`proxy`、`generate-ts`、`generate-json-schema`、`generate-internal-json-schema` 和 `help` 子命令。配置覆盖中保留 `approval_policy`、`project_root_markers`、`sandbox_workspace_write.network_access`、`features.multi_agent`、`agents.max_depth` 和 `agents.<role>.config_file`，也保留对 `sandbox_workspace_write`、`features` 和 `agents` 整张表的赋值。`--enable` 和 `--disable` 也保留 `multi_agent`。 |
| Claude Code | `-p` / `--print`、`--input-format`、`--output-format`、`--verbose`、`--no-session-persistence`、`--forward-subagent-text`、`--json-schema`、`-v`。                                                                                                                                                                                                                                                                                                                                               |
| DSH         | `--profile`、`--from-default-profile`、`--patch`、`--json`、`--dump-config`、`--dump-config-schema`、`--dump-default-config`。                                                                                                                                                                                                                                                                                                                                                                   |
| OpenCode V2 | `--standalone` / `--no-standalone`、`--server`、`--format`、`--archived` / `--no-archived`、`--wizard`、`--completions`、`-v`。帮助和版本选项也不能通过短参数组合传入。                                                                                                                                                                                                                                                                                                                          |
| TRAE CLI    | `-v`、`-w` / `--worktree`、`--stdio`、`--listen`、`--ws-*`、`--session-source`、`--code-mode-host` 以及 `daemon`、`proxy`、`generate-ts`、`generate-json-schema` 和 `help` 子命令。配置覆盖中保留 `approval_policy`、`sandbox_mode`、`sandbox_workspace_write`、`project_root_markers`、`agents` 及其子项。                                                                                                                                                                                      |

#### Codex 会话目录

新实验中的 `agent.codex` 默认把原生会话保存在 `~/.arsi/codex`。ARSI 只为自己启动的 Codex 子进程设置 `CODEX_HOME` 和 `CODEX_SQLITE_HOME`，包括 Doctor 检查。这样，Memory、Watchdog 等会话不会出现在你平时使用的 Codex 桌面端。已有的桌面会话保留原样。评测端 Solver 单独配置。

**首次运行前**，请用启动 ARSI 的系统用户，在该目录配置模型服务或登录。ARSI 不会从个人 Codex 目录复制凭据、配置或技能。如果使用自定义目录，请替换下面命令里的默认路径。

macOS 或 Linux 用户可以执行以下命令。

```sh
(
  export CODEX_HOME="$HOME/.arsi/codex"
  export CODEX_SQLITE_HOME="$CODEX_HOME"
  umask 077
  mkdir -p "$CODEX_HOME"
  codex login
  codex login status
)
```

PowerShell 用户可以执行以下命令。

```powershell
$previousHome = $env:CODEX_HOME
$previousDb = $env:CODEX_SQLITE_HOME
try {
  $env:CODEX_HOME = Join-Path $HOME '.arsi/codex'
  $env:CODEX_SQLITE_HOME = $env:CODEX_HOME
  New-Item -ItemType Directory -Force -Path $env:CODEX_HOME | Out-Null
  codex login
  codex login status
} finally {
  $env:CODEX_HOME = $previousHome
  $env:CODEX_SQLITE_HOME = $previousDb
}
```

如需更换目录，请在启动 ARSI 的环境中把 `ARSI_CODEX_HOME` 设为绝对路径。要沿用日常 Codex 配置并共享会话列表，请在新实验开始前设置 `ARSI_CODEX_HOME=inherit`。

ARSI 锁定实验时会记录选定的目录或 `inherit`。请保留该目录，供重试和补交使用。升级前已锁定的实验恢复时沿用 `inherit`。使用该模式时，请保留原系统用户的 Codex 环境。

### Agent 权限

对需要交付文件的 Codex 调用，ARSI 在准备好的项目中请求非交互式 `workspace-write` 会话，并在提交任务前检查实际生效的沙盒和审批策略。显式只读配置会阻止交付。原生权限配置文件必须允许写入工作区。在 Windows 上，如果未配置 Windows 沙盒或权限配置文件，ARSI 会为该会话请求非提权沙盒，不修改用户的 Codex 设置。

Watchdog 只能诊断或调整运行设置。ARSI 无法回答交互式权限请求。

Codex 和 TRAE CLI 通过各自的 app-server 接收任务工具。Claude Code、DSH 和 OpenCode 通过需要认证的本机 MCP 服务接收工具。ARSI 注册工具时不追加放行规则，每次调用仍按任务声明的 Schema 校验。

DSH 沿用 `headless` 配置中的凭据设置。模型服务需要使用已保存的登录信息时，请在该配置中启用相应的认证插件。ARSI 不会自动开启已停用的凭据存储。

内置 `agent.pi` 在 ARSI 进程内运行 SDK，本地文件和 Shell 工具继承宿主进程权限。需要限制访问范围时，请在隔离环境中运行该进程。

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

Parameter Agent 的 Proposer 默认用 `training-summary` 读取吞吐量和延迟。默认情况下，Memory 记录每次调用，在正常结束时执行一次 Dreaming，显式启用的 Reflection 每三轮执行一次。两者复用声明的 `agent` 绑定，默认使用 `training`。要限制为纯执行材料，可像 Harness² 一样设置 `evidence: { view: execution }`。Memory 的 `training-summary` 只提供训练反馈汇总。需要隔离经验正文时应分库。Recipe 可用 `memory: false` 或 `reflection: false` 单独禁用。详见 [Memory](memory_zh.md) 和 [Reflection](reflection_zh.md)。

这是可复用的单文件配置搜索编排；目标、研究方法和专家角色由 Recipe 及其资源提供。
Evaluator 绑定仍要求 `contract.inferencebench`，selector 要求
`contract.selector-metrics`；其他评测契约需使用兼容适配器或另一个 Policy。

默认的 `selector.inference` 用 `metric` 和 `direction` 定义主优化指标，用 `constraints` 定义性能目标，并通过 `prerequisite: true` 标记在目标值比较前执行的硬性要求。它允许在全部达标前接受约束违反程度减小的候选，同时防止已满足的约束退步。选择规则见[内置组件](built-in-components_zh.md#loop-组件)。Policy 保留当前最优版本，并用 `candidateFeasible` 单独报告是否达标，不将其等同于候选是否被接受。

设置 `application.inference.config.remote.discoverParameters: true` 后，启动器会在初始化时报告当前安装版本的参数目录。Agent 可在 `context/input.json` 的 `target.parameterCatalog` 中读取。vLLM Ascend 示例已启用此功能，并将目录限制为明确列出的性能参数；精度、量化、投机解码和结构化配置均不开放。

## Proposer 文件编辑

`proposer.agent` 在 `candidate/` 中编辑父候选的副本。Agent 可以在最终回复中说明修改理由。Application 根据 Target 和 `editConstraints` 校验捕获的文件。

批量提案按优先级编辑 `candidates/01/`、`candidates/02/` 等目录，可将各候选的理由写入 `notes/01.md`、`notes/02.md` 等对应文件。所有副本均无变化时，Proposer 返回 `no-change`。

## Agent 交付与补交

文件校验失败、缺少必需的交付内容，或 JSON 提案未通过格式或 Application 校验时，Runtime 最多要求补交三次，共用本次调用的预算和截止时间。已通过校验的文件和工具调用会保留。批量 Proposer 按优先级提交合格的改动。若有副本被拒绝，且没有任何改动通过校验，则提案失败。缺少必需的工具提交也会导致交付失败。

Runtime 封存 Agent 交付结果后，如果清理临时工作目录遇到权限错误（`EPERM` 或 `EACCES`），会记录警告，交付结果仍可用。警告会标明调用编号及 `agent-delivery/` 下可能需要清理的目录。快照发布失败和取消仍按原规则处理。

## 限制与预算

如果还有下一轮指标搜索，策略会为每个通过正确性校验、未达到采纳阈值且耗时不超过当前最优 1.05 倍的不同候选采集一次性能数据。每次采集都计入已配置的实验评测预算。

对以耗时为目标的 Ascend C 搜索，如果还有下一轮指标搜索，策略也会为每个通过正确性校验、比当前最优慢超过 5% 的不同候选采集一次性能数据。第一轮指标提案可以参考一个符合该条件的静态候选。指标轮中这类候选采样成功后，策略可以将无提升早停推迟一轮。下一轮提案仍从当前最优版本出发，并可参考该候选的源码和采样结果。用 `maxRounds` 限制指标轮数，用 `budget.evaluationRuns` 限制整个实验的评测调用次数。常规选版阈值和最终完整调用验收继续生效。

实验预算耗尽时，Runtime 会记录 `stopReason: budget-exhausted`，并用 `budgetMetric` 标明触及的上限。Runtime 在 `usage.operations` 中记录操作调用次数。设置 `budget.operations` 可限制整个实验的操作调用次数。省略时仍统计次数，不设上限。使用 `arsi show <experiment-id>` 查看记录。若 Policy 在检查点中保存了 `ctx.state.partialOutput`，记录会包含对应的 `partialOutput`。对于 `policy.parameter-agent`，部分结果会保留已有的当前最优候选和测量，即使 `candidateFeasible` 为 false。实际停止原因以实验记录顶层的 `stopReason` 为准。

受管实例的获取与必要的释放合计一次操作。释放有独立回执，操作额度耗尽后仍可执行。验收调用或其子调用因额度不足而无法执行时，验收报告会记录失败，并保留 Policy 选中的结果。

处理错误或取消时，Runtime 也会从检查点读取该字段。算子搜索返回的 `bestCandidateRef` 和 `bestMeasurementRef` 指向已确认的最佳候选及其测量。`finalMeasurementRef` 或 `finalDecisionRef` 为 null 表示对应的最终步骤尚无已提交结果。如果进程退出前未能保存终态，使用 `arsi show <experiment-id> --checkpoint` 可以只读查询已提交的检查点，实验状态和执行进度保持不变。

Recipe 中省略的绑定配置会先继承 Policy 默认值。下表的“缺省时”指对应配置最终仍未设置该项的情况；其他层的限制仍可能生效。

| 位置                                            | 配置项                                             | 含义                                                                                                        | 缺省时                                                                            |
| ----------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Recipe                                          | `budget.operations`                                | Runtime 操作调用总数上限，包含嵌套调用。                                                                    | 无实验级次数上限。                                                                |
| Recipe                                          | `budget.evaluationRuns`                            | 评测调用总数上限；一次调用可包含多个任务，OperatorBench 的评测和性能分析调用均计入。                        | 无实验级评测次数上限。                                                            |
| Recipe                                          | `budget.evaluationTasks`                           | 启用 `evaluationProtocol` 后，AgentBench 训练和正式评测在调用前按任务 ID 数量扣减额度，失败的调用也会计入。 | 无上限。                                                                          |
| Recipe                                          | `budget.elapsedWallMs`                             | 整个实验的经过时间上限，单位毫秒；恢复时包含中断期间，不会重新计时。                                        | 无实验级运行时长上限。                                                            |
| Recipe                                          | `budget.cleanupReserveMs`                          | 释放实例、关闭插件等清理工作的时限，单位为毫秒。开启 Watchdog 时也用于每次版本交接。                        | 无 Runtime 清理期限。Watchdog 的版本交接时限为 10 秒。                            |
| Pi                                              | `maxTokens`                                        | 单次模型请求的最大输出 Token 数。                                                                           | 不发送输出 Token 上限，由模型服务决定。                                           |
| Pi                                              | `contextWindow`                                    | Pi 用于上下文管理的窗口大小，单位 Token，应与模型能力匹配。                                                 | 262144 Token。                                                                    |
| Pi                                              | `timeoutMs`                                        | 单次模型请求的时长上限，单位毫秒。                                                                          | 底层 HTTP 客户端使用 600000 毫秒（10 分钟）。                                     |
| Pi                                              | `executionTimeoutMs`                               | 完整 Agent 调用的时长上限，单位毫秒，包含请求、工具、压缩、重试等待和子 Agent。                             | 无整次调用的独立时长上限。                                                        |
| Codex / Claude Code / DSH / OpenCode / TRAE CLI | `timeoutMs`                                        | 完整 Agent 调用的时长上限，单位毫秒。                                                                       | RSI 不为该调用设置独立超时。                                                      |
| Watchdog                                        | `watchdog.timeoutMs`                               | Agent 每次排查故障最多可用多少毫秒。                                                                        | 默认 30 分钟。如果 Agent 的任务时限更长，则沿用该时限。                           |
| Operator Proposer                               | `modelRequestTimeoutMs`                            | 一个完整模型阶段的共享时长上限，单位毫秒，包含工具续调与子 Agent。                                          | 120000 毫秒（2 分钟）。                                                           |
| AgentBench Evaluator                            | `services.<service>.maxTokens`                     | 被测 Agent 所用模型服务的每轮输出 Token 上限。                                                              | 由 Solver 或模型服务的默认设置决定。                                              |
| AgentBench / InferenceBench Evaluator           | `run.timeoutSeconds`                               | 单个基准任务一次执行的时长上限，单位秒。                                                                    | 使用 SDK 基准 profile 的值；profile 未指定时为 7200 秒（2 小时）。                |
| OperatorBench Evaluator                         | `benchmark.config.timeoutSeconds`                  | 单次算子评测或性能分析的时长上限，单位秒。                                                                  | 默认 300 秒。启用性能分析时为 `maxAttempts × attemptTimeoutSeconds + 300` 秒。    |
| OperatorBench Evaluator                         | `benchmark.config.profiling.attemptTimeoutSeconds` | 一次性能分析尝试的时长上限，单位秒。                                                                        | SDK 默认 300 秒（5 分钟）。                                                       |
| Inference Application                           | `remote.timeoutMs`                                 | 一次远端脚本调用的时长上限，单位毫秒。                                                                      | 无远端调用的独立时长上限。                                                        |
| Inference Application                           | `healthcheck.timeoutMs`                            | 等待推理服务就绪的时长上限，单位毫秒。                                                                      | 远端模式继承 `remote.timeoutMs`；该值也未设置或使用本地模式时，不设就绪等待上限。 |
| Pareto 演化提案器                               | `maxRounds`                                        | 逻辑尝试轮数上限，包含无修改和被拒绝的尝试。                                                                | 必填，无默认值。                                                                  |
| Pareto 演化提案器                               | `maxRollouts`                                      | 初始评分、父候选与提案比较、种群选择消耗的任务 rollout 总额度，与评测调用次数预算分别计算。                 | 必填，无默认值。                                                                  |
| Optuna Proposer                                 | `python.timeoutMs`                                 | 单次 Python worker 调用的时长上限，单位毫秒。                                                               | 无单次 worker 调用的独立时长上限。                                                |
| Optuna Proposer                                 | `maxSamplingAttempts`                              | 整个搜索的采样尝试次数上限，包含不进入评测的重复参数组合；评测次数另由 `policy.config.maxTrials` 限制。     | 不额外限制采样尝试次数。                                                          |
| Memory 或 Reflection                            | `budget.timeoutSeconds`                            | 单次 Memory 或 Reflection 调用的墙钟时间上限，单位秒。                                                      | 无额外的时长上限。                                                                |
| Memory                                          | `evidence.maxMaterialBytes`                        | 保存或推送单份新依据时的字节数上限。                                                                        | `262144` 字节。                                                                   |
| Memory                                          | `evidence.candidateSnapshots`                      | 在训练视图中保存候选源码供[按需查看](memory_zh.md#按需共享候选源码)。可选 `changed` 或 `full`。             | 默认省略，关闭采集。                                                              |
| Reflection                                      | `budget.evidenceBytes`                             | 单次证据投影的字节上限。                                                                                    | 无额外的模块级字节上限。                                                          |
| Target                                          | `entries[].content.maxBytes`                       | Target 条目内单个文件的内容大小上限，单位字节。                                                             | Target 不设置单文件大小上限。                                                     |
| Target                                          | `constraints.maxChangedFiles`                      | 一次候选提交最多允许修改的文件数。                                                                          | Target 不限制变更文件数。                                                         |
| Target                                          | `constraints.maxChangedBytes`                      | 一次候选提交中，变更文件的内容总大小上限，单位字节。                                                        | Target 不限制变更文件的内容总大小。                                               |
| Policy 调用输入                                 | `editConstraints.maxChangedFiles`                  | 契约支持时，限制这次编辑最多修改多少个文件。                                                                | 不增加这次编辑的文件数上限；Target 等已有约束仍生效。                             |
| Policy 调用输入                                 | `editConstraints.maxChangedBytes`                  | 契约支持时，限制这次编辑的变更文件内容总大小，单位字节。                                                    | 不增加这次编辑的字节数上限；Target 等已有约束仍生效。                             |
| Policy 调用输入                                 | `editConstraints.maxChangedSubtrees`               | 候选编辑最多涉及多少个 Target 条目对应的文件或目录范围。                                                    | 不限制这次编辑涉及的 Target 条目数量。                                            |

搜索行为沿用 Codex 原生配置。含专家角色的调用会保留父线程，供原生委派使用。需要恢复或可能触发补交的调用也会保留线程。其余调用使用临时线程。已确认且清理完成的起服失败可被拒绝后继续；SDK 评测失败、取消或清理不明会停止实验。
