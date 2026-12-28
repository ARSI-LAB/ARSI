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
| `jiuwenswarm` | Defaults to the latest stable `workswarm` release on PyPI. Pin a release with `runtime.version` (minimum `0.2.11`), select a checkout with `runtime.path` or request local discovery with `runtime.source: local`. |
| `custom` | Point `runtime.path` at an executable or a project. For a project, set `runtime.entry` to the launch command. The program must load any supplied resources. |
| `dify`, `choice-logprobs` | Remote workflow or model scoring respectively. No local Harness to install. |

Evaluator checks the program for the selected Solver. With `runtime.source: local` a discovered package remains fixed. To edit a project, select the project explicitly and grant source permissions in the Recipe. For JiuwenSwarm, keep the installed launcher and its Python environment together. Evaluator checks the launcher and interpreter digests and the distribution version on retry. A local replay requests discovery on the receiving host. Point `JIUWENSWARM_BIN` at the matching `jiuwenswarm-process`. Use a release or a checkout for Docker.

With an explicit Application baseline, ARSI merges Policy defaults and Recipe overrides before asking Evaluator to inspect the runtime. An omitted version inherits the Policy selection. An explicit Recipe version takes precedence. When the Application owns source files, you can declare `runtime.entry` and `runtime.build` without repeating a project path. Evaluator checks the entry when ARSI supplies the candidate.

For a local JiuwenSwarm checkout, set `JIUWENSWARM_CHECKOUT` to the prepared original checkout or `JIUWENSWARM_BIN` to its matching launcher. The source snapshot excludes `.venv`. Keep the environment for retries and follow the exported requirements on the replay host. Preserve any generated `runtime.releaseLock` in TRAE and ZCode exports.

## Resources loaded for evaluation

The table lists the resource keys and `mcpServers` transports declared by the installed Evaluator SDK's `solverCapabilities(name)`. A dash means the adapter exposes no such option. Loading a resource does not grant permission to edit or install it.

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

* Most Solvers support `tools`, `webSearch`, `webFetch`, `subagent`, `mcp` and `skills` under `capabilities`. Codex also supports `shell`. Hermes supports only `webSearch` and `webFetch`. Custom, Dify and choice-logprobs expose no capability switches. A switch only affects features the runtime provides.
* `tools: none` leaves separately declared MCP services available. Disable MCP explicitly if required. Network and filesystem isolation depend on the environment.

* Qwen's `extensions` select plugins. Pi and SimpleAgent map `plugins` and `packages` to extensions. JiuwenSwarm maps plugin, agent template and agent group aliases to packages. An editable server needs a matching file in the snapshot. For Pi and SimpleAgent, this applies to captured `mcp/<name>.json` files. DSH uses supported Cordis fields under `nativeConfig`. Other server declarations stay fixed in the Evaluator configuration. Changing a service description leaves the server implementation intact.

## Discovery, write-back and rollback

All listed profiles support creating, modifying and deleting a named Skill. Directory adapters also support enabling and disabling individual Skills. For Codex, ARSI supports these switches only for registered plugins and MCP servers. For other groups, select only IDs reported by `arsi doctor` and grant the required operations. File switches move resources outside the loader path. Dify workspace deployment and choice scoring have no installation adapter.

| Solver | Eligible groups in a supported installation | Plugin or equivalent switch |
| --- | --- | --- |
| `codex` | skills, plugins, subagents, nativeConfig, mcpServers | TOML registration |
| `claudecode` | skills, plugins, instructions, subagents, nativeConfig, mcpServers | enabledPlugins key |
| `codebuddy`, `zcode` | skills, plugins, instructions, subagents, mcpServers | enabledPlugins key |
| `qwencode` | skills, plugins, instructions, subagents, mcpServers | extensions CLI |
| `kimicode` | skills, plugins, instructions, subagents, mcpServers | installed index |
| `minimaxcode` | skills, plugins, instructions, subagents, mcpServers | local plugin CLI |
| `opencode` | skills, plugins, instructions, subagents, mcpServers | JS/TS file |
| `trae` | skills, plugins, instructions, subagents, mcpServers | TOML |
| `pi`, `simpleagent` | skills, extensions, instructions, nativeConfig, mcpServers | extension files |
| `dsh` | skills, plugins, nativeConfig | profile bundle list |
| `hermes` | skills, plugins | user CLI |
| `jiuwenswarm` | skills, packages | built-in package index |
| `deepagents` | skills, tools, middleware, subagents | factory files |
| `custom` | skills, plugins, subagents, nativeConfig, mcpServers | host files |

* Native MCP booleans are mapped for [OpenCode](https://opencode.ai/docs/mcp-servers/), Kimi, TRAE and the selected Pi and SimpleAgent installations. Other supported HTTP adapters can park public registrations that can be reconstructed exactly. Authenticated entries, unknown fields and custom processes are outside this delivery path. These are adapter limits. Upstream support may be broader. Disabled MCP lists in Claude and CodeBuddy, arbitrary Hermes configuration lists, merged JiuwenSwarm settings and remote DSH packages still require separate adapters.
* The DSH profile switch changes the ordered `dsh.profile.bundles` list only for a matching installed `link:` dependency under `plugins/<name>`. The manifest and the dependency link must resolve to that package. JiuwenSwarm uses `plugins[].installed` in the built-in package index. The Skill manager's `enabled` flag is a different control. Only unique built-in entries without a local override are eligible. Start a new session. Hermes uses its native plugin manager in a user installation. Only unambiguous standalone plugins that need no new grants are eligible. These are adapter limits on native controls.
* Pi and SimpleAgent use the installed SDK extensions. DeepAgents injects tools, middleware and subagents through its factory. The Custom host owns discovery. Neither defines a universal marketplace or boolean for arbitrary projects. SimpleAgent has no delegation tool in its default set. User code may differ.

Codex hooks are inventory only. OpenCode handles top-level JS/TS modules discovered by directory, excluding explicit imports. Claude Code and CodeBuddy need a unique marketplace registration. Verify actual calls in the target client after applying and after rollback.
