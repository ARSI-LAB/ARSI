# 选择适合的 Solver

[English](solver-matrix.md) | 简体中文 · [配置实验](configuration_zh.md) · [成果交付](harness-delivery_zh.md)

## 程序接入

托管运行时可选最新版或用 `runtime.version` 固定版本。已适配的本地安装可用 `runtime.source: local`，自备程序或工程用 `runtime.path`。源码工程须符合对应 Solver 协议。依赖本地环境可能影响跨机器复现。

| Solver | 运行时与工程要求 |
| --- | --- |
| `codex` | 发行版、兼容的 CLI 或 Cargo 工程。读取 Skill 时保留 Shell 权限。 |
| `claudecode`, `codebuddy`, `kimicode`, `minimaxcode` | 发行版或兼容 CLI 包，部分工具开关需要对应版本的补丁。 |
| `qwencode`, `opencode`, `zcode` | 发行版或兼容工程。Qwen Code 需要打包产物，OpenCode 使用 Bun，ZCode 识别 pnpm 工程。 |
| `trae` | 发行版或兼容产物需保留配套文件。 |
| `pi`, `simpleagent` | 使用 Pi SDK 发行版、已构建的 SDK 或受支持的 Pi 工作区。 |
| `dsh` | 发行版或 CLI 工程。使用本地插件时确保运行阶段可用 pnpm。 |
| `hermes`, `deepagents` | 发行版或兼容的 Python 工程，保留包结构与依赖。 |
| `jiuwenswarm` | 默认选择 PyPI 上最新的 `workswarm` 正式版。可用 `runtime.version` 固定版本（最低 `0.2.11`），用 `runtime.path` 指向源码目录，或用 `runtime.source: local` 显式选择本地运行时。 |
| `custom` | 用 `runtime.path` 提供程序或工程，由宿主读取资源。 |
| `dify`, `choice-logprobs` | 分别对应远程工作流和模型选项评分，不涉及本地 Harness 安装。 |

Evaluator 根据所选 Solver 检查程序。`runtime.source: local` 发现的程序保持固定。编辑工程时请显式选择工程并在 Recipe 中授权源码范围。JiuwenSwarm 的本地安装需要保留启动器及配套 Python 环境。续跑时 Evaluator 校验启动器和解释器摘要、发行版本。回放 YAML 会在回放机上重新查找本地安装，可用 `JIUWENSWARM_BIN` 指向匹配的 `jiuwenswarm-process`。Docker 请使用发行版或源码工程。

显式提供 Application 基线时，ARSI 先合并 Policy 默认值和 Recipe 覆盖项，再交给 Evaluator 检查运行时。省略版本时继承 Policy 的选择，Recipe 显式版本优先。应用提供源码时，可只声明 `runtime.entry` 和 `runtime.build`，无需重复填写工程路径。ARSI 传入候选后，Evaluator 再检查入口文件。

JiuwenSwarm 本地源码模式下，将 `JIUWENSWARM_CHECKOUT` 指向已准备好环境的原工程，或用 `JIUWENSWARM_BIN` 指定配套启动器。源码快照不含 `.venv`，请保留环境供续跑，回放机按导出说明准备依赖。TRAE 和 ZCode 的导出配置如有 `runtime.releaseLock`，请原样保留。

本分支的 Harness RSI 需要导出 `inspectHarnessRuntime`、`lockHarnessRuntime` 和 `exportHarnessRuntime` 的 Evaluator。当前锁定的 0.0.9 尚未提供这些接口。跨仓库联调时先构建 Evaluator，在 ARSI 测试工作区链接本地包后再构建 ARSI。正式版本发布前保留原有依赖声明和锁文件。

## 评测时可加载的资源

下表依据 Evaluator 0.0.9 的 `solverCapabilities(name)` 声明。MCP 列列出 `mcpServers` 的传输方式。横线表示当前适配器未提供该项，上游客户端的能力以实际版本为准。加载资源不会自动授予编辑或写回权限。

| Solver | Evaluator 资源字段 | MCP |
| --- | --- | --- |
| `codex` | nativeConfig, plugins, skills, subagents | http, stdio |
| `claudecode` | instructions, nativeConfig, plugins, skills, subagents | http, sse, stdio |
| `codebuddy`, `kimicode`, `minimaxcode`, `opencode`, `trae`, `zcode` | instructions, plugins, skills, subagents | http |
| `qwencode` | extensions, instructions, plugins, skills, subagents | http |
| `custom` | nativeConfig, plugins, skills, subagents | http, sse, stdio |
| `simpleagent`, `pi` | extensions, instructions, nativeConfig, packages, plugins, skills | http, sse |
| `dsh` | nativeConfig, plugins, skills | http |
| `hermes` | plugins, skills | http |
| `jiuwenswarm` | agentGroups, agentTemplates, nativeConfig, packages, plugins, skills | http |
| `deepagents` | middleware, skills, subagents, tools | http |
| `dify` | nativeConfig, plugins | — |
| `choice-logprobs` | — | — |

* 除 Hermes、Custom、Dify 和 choice-logprobs 外，各适配器声明 `tools`、`webSearch`、`webFetch`、`subagent`、`mcp`、`skills`。运行时实际提供相应工具时，开关才有控制对象。`tools: none` 仍保留单独声明的 MCP 服务，如需关闭须另行禁用 MCP。网络和文件系统隔离由执行环境负责。

* Qwen 的 `extensions` 指向插件。Pi 和 SimpleAgent 将 `plugins`、`packages` 映射为扩展。JiuwenSwarm 把插件、Agent 模板和 Agent 组的别名映射为包。可编辑的服务需要在快照中有对应文件。Pi 和 SimpleAgent 可选择捕获的 `mcp/<name>.json`，DSH 通过 `nativeConfig` 选择已适配的 Cordis 字段。其他声明在评测配置中保持固定。修改服务描述不会改变服务端实现。

## 原生发现、写回与回滚

下列适配均支持具名 Skill 的新增、修改和删除。目录型适配器还支持单独启用和禁用 Skill。对于 Codex，ARSI 仅支持切换已注册插件和 MCP 服务的启用状态。其他资源只选择 `arsi doctor` 返回的 ID，并逐项授权。文件开关通过将资源移出加载路径来禁用资源。Dify 工作区部署与选项评分没有本地写回适配。

| Solver | 适配安装中可处理的资源组 | 插件或同类扩展的启停方式 |
| --- | --- | --- |
| `codex` | skills, plugins, subagents, nativeConfig, mcpServers | TOML 注册项 |
| `claudecode` | skills, plugins, instructions, subagents, nativeConfig, mcpServers | enabledPlugins 键 |
| `codebuddy`, `zcode` | skills, plugins, instructions, subagents, mcpServers | enabledPlugins 键 |
| `qwencode` | skills, plugins, instructions, subagents, mcpServers | extensions 命令 |
| `kimicode` | skills, plugins, instructions, subagents, mcpServers | 安装索引 |
| `minimaxcode` | skills, plugins, instructions, subagents, mcpServers | 本地插件命令 |
| `opencode` | skills, plugins, instructions, subagents, mcpServers | JS/TS 文件 |
| `trae` | skills, plugins, instructions, subagents, mcpServers | TOML |
| `pi`, `simpleagent` | skills, extensions, instructions, nativeConfig, mcpServers | 扩展文件 |
| `dsh` | skills, plugins, nativeConfig | Profile 的 Bundle 列表 |
| `hermes` | skills, plugins | 用户级原生命令 |
| `jiuwenswarm` | skills, packages | 内置包索引 |
| `deepagents` | skills, tools, middleware, subagents | 工厂文件 |
| `custom` | skills, plugins, subagents, nativeConfig, mcpServers | 宿主文件 |

* MCP 的原生布尔开关已适配 [OpenCode](https://opencode.ai/docs/mcp-servers/)、Kimi、TRAE 及指定 Pi、SimpleAgent 安装。其他已适配公开 HTTP 注册的目录可以暂存可完整重建的无认证条目。带密钥、未知字段或自定义进程的注册不能按该方式交付。此限制属于适配范围，不能据此推断上游不支持。Claude 和 CodeBuddy 的 MCP 禁用列表、任意 Hermes 配置列表、JiuwenSwarm 多层设置合并与 DSH 远程依赖仍需另行适配。
* DSH 仅为已安装的本地 `link:` 依赖切换 `dsh.profile.bundles` 有序列表。依赖链接与清单必须指向同一个 `plugins/<name>` 包。JiuwenSwarm 的内置包索引使用 `plugins[].installed`。Skill 管理器的 `enabled` 是另一项控制。仅接受唯一且没有本地同名覆盖的内置登记项，在新会话中生效。Hermes 通过原生插件管理器切换用户安装中身份明确、无需新增授权的独立插件。这些限制来自本次适配范围。
* Pi 和 SimpleAgent 使用已有 SDK 的扩展。DeepAgents 通过工厂注入工具、中间件及子 Agent，Custom 的加载约定由用户程序决定。两者没有可通用于任意工程的插件市场或布尔开关。SimpleAgent 默认工具集没有委派工具。对宿主自定义行为不做推断。

Codex 的钩子仅供查看。OpenCode 支持按目录发现的顶层 JS/TS 模块，显式导入的模块不能通过移出目录禁用。Claude Code 和 CodeBuddy 要求唯一的市场注册项。写回及回滚后均需在目标客户端检查实际调用。
