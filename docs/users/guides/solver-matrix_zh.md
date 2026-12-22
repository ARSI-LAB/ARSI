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
| `jiuwenswarm` | 本地安装或带无头入口的工程，未适配托管版本选择。 |
| `custom` | 用 `runtime.path` 提供程序或工程，由宿主读取资源。 |
| `dify`, `choice-logprobs` | 分别对应远程工作流和模型选项评分，不涉及本地 Harness 安装。 |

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
