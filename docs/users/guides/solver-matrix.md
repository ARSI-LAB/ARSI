# Choose a Solver for your Harness

English | [简体中文](solver-matrix_zh.md) · [Configuration](configuration.md) · [Delivery](harness-delivery.md)

## Program selection

For managed runtimes choose the latest release or pin `runtime.version`. Use `runtime.source: local` for supported installations or `runtime.path` for your own files. A source checkout must match the Solver protocol. Local dependencies can limit reproducibility across hosts.

| Solver | Runtime and project requirements |
| --- | --- |
| `codex` | Release, compatible CLI or Cargo workspace. Keep shell access for Skill reads. |
| `claudecode`, `codebuddy`, `kimicode`, `minimaxcode` | Release or compatible CLI package. Some tool switches require a version-specific patch. |
| `qwencode`, `opencode`, `zcode` | Release or compatible project. Qwen Code needs its bundle, OpenCode uses Bun and ZCode recognizes a pnpm workspace. |
| `trae` | Keep the release or compatible artifact together with its companion files. |
| `pi`, `simpleagent` | Use a Pi SDK release, a built SDK or a supported Pi workspace. |
| `dsh` | Release or CLI project. Keep pnpm available at runtime for local plugins. |
| `hermes`, `deepagents` | Release or compatible Python project. Preserve the package layout and dependencies. |
| `jiuwenswarm` | Local installation or project with a headless entry. No managed version selector. |
| `custom` | Supply an executable or project with `runtime.path`. The host must consume the resources. |
| `dify`, `choice-logprobs` | Remote workflow or model scoring respectively. No local Harness to install. |

## Resources loaded for evaluation

These are declarations from `solverCapabilities(name)` in Evaluator 0.0.9. MCP lists transports for `mcpServers`. A dash means this adapter exposes no such option. Upstream support can vary by version. Loading a resource does not grant edit or installation rights.

| Solver | Evaluator resource keys | MCP |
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

* Except for Hermes, Custom, Dify and choice-logprobs, the adapters declare `tools`, `webSearch`, `webFetch`, `subagent`, `mcp` and `skills`. A switch can restrict a facility only when the underlying runtime exposes it. `tools: none` leaves separately declared MCP services available. Disable MCP explicitly if required. Network and filesystem isolation depend on the environment.

* Qwen's `extensions` select plugins. Pi and SimpleAgent map `plugins` and `packages` to extensions. JiuwenSwarm maps plugin, agent template and agent group aliases to packages. An editable server needs a matching file in the snapshot. For Pi and SimpleAgent, this applies to captured `mcp/<name>.json` files. DSH uses supported Cordis fields under `nativeConfig`. Other server declarations stay fixed in the Evaluator configuration. Changing a service description leaves the server implementation intact.
