# 使用 doctor 诊断实验

[English](doctor.md) | 简体中文 · [入门指南](../getting-started_zh.md)

## 1. 简介

`arsi doctor` 用于在启动实验前，检查实验配置、输入和已支持的运行前提是否就绪。准备 Recipe、更换组件、模型或凭据，或迁移实验环境后都可以运行。

```sh
arsi doctor my-experiment/recipe.yaml
```

- 在源码仓库中，完成 `pnpm build` 后使用 `pnpm arsi doctor my-experiment/recipe.yaml`，运行前设置所选组件需要的环境变量。
- 使用 `baseline.artifactRef` 时，先将基线复制到目标实验（用 `readJson` 读取，`putJson` 写入），再为 `arsi doctor` 和 `arsi run` 指定相同的 `--id`。也可用 `baseline.directory` 指向导出的快照目录。
- `doctor` 将 Recipe 校验与组件专用检查结合起来，可以发现提示词或基线缺失、绑定不兼容、提案侧模型连接失败，以及 SDK 报告的评测配置、运行前提或下载路线问题。

### 编写 Recipe 前发现 Agent

```sh
arsi doctor agents
arsi doctor agent codex --model
arsi doctor agent codex --model <id> --json
```

`doctor agents` 列出已注册的 Agent 插件，并在当前 PATH 中查找默认可执行文件。`found` 表示已找到，`missing` 表示未找到。Pi 使用 SDK，标记为 `sdk`。其他没有默认命令的插件标记为 `unchecked`。部分命令缺失不影响清单查询成功退出。

可以使用 `codex` 或 `agent.codex` 等短名或完整 ID。检查单个 Agent 时可通过 `--executable <path>` 指定可信的 CLI。仅 Codex 支持 `--model`，从 `codex debug models` 读取可见模型 ID。可追加 ID 检查是否精确匹配。指定的可执行文件缺失、指定 ID 未列出或模型目录查询失败时，退出码非零。两条命令都支持 `--json`，均不验证登录状态、额度或推理权限。检查具体配置时，请在执行环境中对 Recipe 运行 doctor。

Codex 模型目录查询、工作区检查和原生诊断都使用[新实验的 Codex 会话目录](configuration_zh.md#codex-会话目录)。如果桌面端已登录但 Doctor 报错，请检查该目录下的配置和登录状态。

`edit-workspace` 适用于通过 Codex 交付文件的 `proposer.agent` 和使用 `agentRef` 显式指定该 Agent 的其他 `proposer.*` 绑定。Doctor 打开审批策略为 `never` 的临时 `workspace-write` 会话，通过 app-server 的 `command/exec` 使用当前权限配置或会话返回的沙盒策略。Shell 在临时项目内把随机内容从一个文件复制到另一个文件。命令退出码为零、输出与落盘内容均匹配才算通过。命令接口不受支持、未返回结果或沙盒初始化失败都会使检查失败。Windows 错误 `1223` 表示沙盒安装助手被取消，请检查该 Agent 的 Codex 会话目录所用的沙盒选项和初始化状态。

### Node.js SDK

```js
import { doctor } from 'arsi';

const { checks } = await doctor('my-experiment/recipe.yaml');
const failures = checks.filter((check) => check.status === 'failed');
```

可选的第二个参数用于指定扩展目录（`pluginDirectories`）、扩展主目录（`homeDirectory`）、项目根目录（`rootDirectory`）、运行数据目录（`directory`）、基线制品所在的实验（`experimentId`），或传入取消信号（`signal`）。

取消时，`doctor()` 会等待 Runtime 释放，随后抛出原始的 `signal.reason`。如果清理也失败，异常的 `interruption` 保存取消原因，`cause` 保存清理错误（多个错误用 `AggregateError` 汇总）。对于有时限的探测，取消后最多再等 15 秒。如果探测忽略取消，即使调用已返回异常，探测仍可能在运行。

## 2. doctor 的机制简介

### 加载与分发

正常完成时的检查流程如下：

```mermaid
flowchart TD
    A["运行 arsi doctor"] --> B["加载 Runtime 并注册内置组件和扩展"]
    B --> C{"注册成功？"}
    C -- 否 --> D["记录 runtime.registration 失败"]
    C -- 是 --> E["加载并校验 Recipe<br/>合并生效配置"]
    E --> F{"校验成功？"}
    F -- 否 --> G["记录 recipe.validate 失败"]
    F -- 是 --> H["准备隔离临时 Runtime<br/>遍历 Application、绑定和运行时演进模块"]
    H --> I["检查已声明的路径和绑定引用"]
    I --> J{"声明的路径和绑定引用均有效？"}
    J -- 是 --> K["创建绑定实例，调用其可选的 rsi/doctor"]
    K --> Q["汇总结果、未订阅或初始化失败"]
    J -- 否 --> L["报告首个失败<br/>停止该绑定的后续检查"]
    Q --> M["补充绑定信息并汇集结果"]
    L --> M
    M --> N{"还有组件？"}
    N -- 是 --> I
    N -- 否 --> O["清理已创建的资源<br/>汇总并脱敏"]
    D --> O
    G --> O
    O --> P["输出摘要或 JSON 报告<br/>有 failed：退出码 1；否则：退出码 0"]
```

1. **加载注册。** CLI 沿用正常 Runtime 注册流程，加载内置组件、`~/.arsi/plugins/<name>/index.mjs` 中的用户扩展，以及 `--plugin-dir` 指定的扩展。
2. **加载生效 Recipe。** `Recipe.load` 校验 Schema、绑定、契约兼容性、Policy 编译、预算和已启用的 Memory 和 Reflection 资源。
   - 本地 Strategy 与策略演化要求显式授权 `policyExecution.trust: strategy`。检查会加载受信任的 TypeScript 模块。
   - 探测使用合并 Policy 默认配置与 Recipe 覆盖后的配置。
   - 将 Strategy 放在基线等 Application 资源目录之外。如果基线目录包含 Strategy，Doctor 仍可报告 Application 的路径错误，并继续检查其他绑定。正式运行会在封存 Strategy 前拒绝这种目录重叠。
   - 加载失败时输出失败诊断，不再执行组件探测。
3. **检查已声明的前提。** 对 Application、每个生效绑定及每个已启用的运行时演进模块，检查 Schema 中用 `x-rsi-path` 标记的本地文件或目录是否存在、类型是否正确、是否可读，并检查用 `x-rsi-binding` 标记的字段是否指向实现了指定契约的 Recipe 绑定。
4. **执行组件检查。** 若声明的路径或绑定引用检查失败，doctor 报告该失败，然后继续检查下一个绑定。上述前提通过时，doctor 会创建临时实例，等待其可选的 `rsi/doctor` 回调和 `dispose()`。初始化失败会记录该绑定的错误，其他绑定继续检查。实例未订阅时，该绑定的 `plugin` 检查记为 `unchecked`。
5. **清理并输出。** RSI 检查使用隔离临时存储，传递取消信号，释放自己创建的实例与进程，并删除临时文件。原有 artifacts 可作为输入读取，RSI 产生的捕获与写入留在临时 Runtime 内。

### 阅读摘要和 JSON 报告

每个绑定在首次失败后停止后续检查，后续项记为 `unchecked`；此前结果保留，其他绑定继续检查。数量按全部输出项统计。声明前提失败时不会创建插件实例，组件诊断记为 `unchecked`。

`doctor` 默认向 stdout 输出可读摘要，包含检查数量、失败项、未检查项和可用的修复建议。

脚本或需要完整探测证据时，可以请求 JSON 报告。

```sh
arsi doctor my-experiment/recipe.yaml --json
```

报告包含以下字段，配置加载或注册失败时也会输出。

| 字段       | 含义                                                    |
| ---------- | ------------------------------------------------------- |
| `recipeId` | 已加载的 Recipe ID。未能成功加载时为 `null`。           |
| `checks`   | 每项结果包含 `id` 和 `status`，也可附上检查范围和证据。 |

从 `checks` 筛选失败项或按状态计数。可选字段包括 `binding`、`pluginId`、`reason` 和 `details`。通过 `reason` 查看失败原因、未检查的原因和可用的修复建议。

组件检查 ID 以绑定名开头。名为 `agent` 的 Pi 绑定依次输出 `agent.model-config`、`agent.model-access`；模型配置失败时，第二项记为 `unchecked`。更换绑定名后，前缀也随之变化。

| 状态        | 如何理解                                                                           |
| ----------- | ---------------------------------------------------------------------------------- |
| `passed`    | 该项检查已证实其 ID 和说明所描述的事实。                                           |
| `failed`    | 发现错误，或必须执行的探测未能完成，例如密钥被拒绝或请求超时。应先阅读原因再重试。 |
| `unchecked` | 无法建立结论，例如原生工具不支持该项诊断，或端点只有执行时才会创建。               |

即使退出码为零，也需要阅读未检查项。两种输出格式使用相同的退出码。中断和命令用法错误时可能没有完整摘要或报告。

- `1` 表示至少有一项失败；
- `0` 表示没有失败项，**其中可以包含未检查项**。
- 中断返回 `130`。如果中断发生在 Runtime 清理期间，且清理失败，stderr 会同时显示中断原因和清理错误。
- 省略 Recipe 参数等命令用法错误返回 `2`。

## 3. doctor 针对内置组件都检查什么

以下内置实现都提供 `rsi/doctor` 处理器。doctor 检查生效 Recipe 中选中的组件。

### Application 与 Agent

| 实现                    | 实际检查                                                                                                                                                                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `application.harness`   | 1. 检查目标定义、基线和必需文件是否可读。<br>2. 初始化应用并校验 Harness 内容。<br>3. 获取临时实例，读取内容，释放实例并确认清理完成。                                                                                                                         |
| `application.kernel`    | 1. 检查目标定义、基线和内核源文件。<br>2. 初始化应用并校验内核源码结构。<br>3. 获取临时实例，读取源码，释放实例并确认清理完成。                                                                                                                                |
| `application.inference` | 1. 检查目标定义和基线输入。<br>2. 检查本地启动命令、工作目录和资源，或远程控制脚本的解释器、脚本及参数文件。<br>3. 检查凭据所需的环境变量和启动配置是否合法。                                                                                                  |
| `agent.pi`              | 1. 校验模型、服务地址、密钥和 token 限制的配置。<br>2. 仅查询模型列表，不发送推理请求。网关可能支持别名或动态路由，合法列表未列出所选模型时标记为 `unchecked`。服务不可达、认证被拒或列表格式异常仍判定失败。                                                  |
| `agent.codex`           | 1. 检查 Codex 命令是否可用、是否支持 JSON 诊断。<br>2. 校验 CLI 参数。对于编辑文件的提案器，`edit-workspace` 会在临时工作区验证实际生效的沙盒、审批策略和 Shell 文件读写，不提交模型任务。<br>3. 支持时，使用 `-c` / `--config` 覆盖在隔离项目中运行原生诊断。 |
| `agent.claudecode`      | 检查 CLI 参数和原生 JSON 认证状态。安装诊断仅有文本输出，标为 `unchecked`，可自行运行 `claude doctor`；不验证模型访问。                                                                                                                                        |
| `agent.dsh`             | 检查 CLI 参数，并展开 headless 配置以发现配置组合错误。可能刷新原生缓存；不验证动态模型路由、存储凭据或模型访问。                                                                                                                                              |
| `agent.opencode`        | 检查 V2 CLI 版本、必要参数，以及原生配置能否与 RSI 只读 Agent 组合。使用独立实例，可能刷新原生缓存。                                                                                                                                                           |
| `agent.trae`            | 检查 `app-server` 和 `options`，运行 `traecli doctor --json --no-network` 检查本地配置和凭据。无法确认的凭据、模型访问和外部工具权限标为 `unchecked`。                                                                                                         |

对于 `application.inference`，加载 Recipe 时会检查 `healthcheck.path` 和 `endpoint.basePath` 是否以单个 `/` 开头。远程模式要求路径省略查询字符串和片段。`doctor` 和 `run` 都在启动服务前检查这些规则。

### Proposer、Memory、Reflection 与 Selector

Doctor 检查已启用的运行时演进模块配置、所选本机经验库和选用的 Agent。当 `memory.experience` 或 `reflection.agent` 省略 `implementation.config.agentRef` 时，Doctor 会检查 Policy 声明的唯一 `contract.agent` 绑定。如果 Policy 没有声明或声明了多个这类绑定，Doctor 会检查该模块使用的内部绑定 `_evolutionAgent`（`agent.pi`）。配置 `dreaming: false` 时，Doctor 检查经验库，跳过 Dreaming 插件和仅供手动补录的内部 Agent。显式声明的 Agent 和 Reflection 需要的内部 Agent 仍接受正常检查。禁用模块跳过资源加载。

| 实现                        | 实际检查                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `proposer.agent`            | 1. 检查所选 Agent 的绑定和兼容性。<br>2. 读取提示词、Skill 和角色提示词。<br>3. 准备隔离编辑项目，确认这些输入可以正确装配。                            |
| `proposer.operator`         | 1. 检查所选 Agent 的绑定和兼容性。<br>2. 读取算子任务及用例，核对任务与用例标识。<br>3. 读取阶段提示词、外部知识、检索所需资源及可选硬件说明。          |
| `proposer.grid`             | 1. 检查参数路径、搜索轴名称和网格规模。<br>2. 读取 Application 基线中 `config.path` 指向的文件，确认内容为 JSON 对象。                                  |
| `proposer.optuna`           | 1. 校验采样器、搜索空间和约束处理配置。<br>2. 读取 Application 基线中 `config.path` 指向的文件，确认内容为 JSON 对象。<br>3. 检查 Python 依赖及其版本。 |
| `proposer.pareto-evolution` | 1. 检查提示词模块定义是否合法。<br>2. 检查各模块文件是否存在于本地基线或文件树制品中。                                                                  |
| `summarizer.operator`       | 检查 `promptFile` 是否可读且包含非空白文本。                                                                                                            |
| `memory.experience`         | 检查已有经验库文件。启用自动整理后，另行校验选定的 Agent、Dreaming Policy 和角色提示词。此检查不进行 Git 同步，也不运行 Dreaming。                      |
| `reflection.agent`          | 1. 检查所选 Agent 的绑定和兼容性。<br>2. 读取提示词、Skill 和内置评审角色提示词。<br>3. 在隔离项目中装配编辑环境。                                      |
| `selector.metric`           | 1. 校验指标选择配置。<br>2. 检查候选资格条件和约束上下界，并确认组件可以创建和释放。                                                                    |
| `selector.artifact`         | 1. 检查所选 Agent 的绑定和兼容性。<br>2. 读取选择提示词、Skill 和角色提示词。<br>3. 准备隔离的选择项目。                                                |
| `selector.inference`        | 1. 校验推理选择配置。<br>2. 检查约束上下界，并确认组件可以创建和释放。                                                                                  |

### Evaluator

三个 Evaluator 都通过各自的配置适配器调用已安装的 Evaluator SDK doctor。配置与输出路径位于隔离的临时目录。

通过 `sdk-doctor.details` 查看原生检查与网络证据。`sdk.coverage` 和 `sdk.network` 分别报告前提覆盖范围和网络就绪情况。

网络检查不完整时，请查看 `sdk-doctor.details.network.probes`。Docker 复用缓存层时，探针可能无法验证镜像下载。ARSI 会省略依赖临时配置的 SDK 重试命令。请使用原 Recipe 和插件目录重新运行 `arsi doctor`。

| 实现                       | 实际检查                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `evaluator.agentbench`     | 1. 核对 Application 兼容性，准备 Harness 路径和选中的任务。<br>2. 将评测配置交给 SDK 检查。 |
| `evaluator.inferencebench` | 1. 核对 Application 兼容性，用占位推理端点准备评测配置。<br>2. 将评测配置交给 SDK 检查。    |
| `evaluator.operatorbench`  | 1. 读取算子任务，使用首个用例准备评测配置。<br>2. 将评测配置交给 SDK 检查。                 |

- SDK 根据配置检查 Docker、Python、声明的本地输入及 Ray 连接前提。**网络诊断会实际下载临时资源，Docker 路径还会测试镜像获取和 `FROM`、`RUN` 构建。** SDK 负责清理探测资源，已下载的基础镜像可能留在缓存中。
- 原生前提出现 `not-checked` 时，`sdk.coverage` 记为 `unchecked`；网络汇总为 `incomplete` 时，`sdk.network` 记为 `unchecked`。SDK 可以因覆盖不完整而返回退出码 `1`。收到有效报告后，RSI 根据检查结果决定自己的退出码。

## 4. 自定义组件如何接入 doctor

在组件的 `create(config, ctx)` 中订阅 `rsi/doctor`。参见[编写插件](writing-plugins_zh.md)。

### 编写诊断事件处理器

从 `arsi/contracts` 或 `arsi` 导入 `OperationDoctor<C>`、`DoctorContext<C>` 和 `DoctorRule`。

- 处理器由临时插件实例持有。`doctor` 命令为每个绑定传入其生效配置。
- 组件未订阅 `rsi/doctor` 时，框架仍执行通用检查，并将组件专用的 `plugin` 项标为 `unchecked`。

| 类型                 | 用途                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OperationDoctor<C>` | 返回 `DoctorRule[]` 或 `Promise<DoctorRule[]>`。                                                                                                                          |
| `DoctorContext<C>`   | 生效配置、隔离 Runtime、临时目录及命令取消信号。                                                                                                                          |
| `DoctorRule`         | 包含 `id`、惰性检查 `check(signal)` 和说明 `reason`。检查返回布尔值，证据不足时可返回 `'unchecked'` 并继续后续检查。不支持的诊断省略 `check`，可通过 `details` 保存证据。 |

- `C` 是组件配置类型。本例在 `schema.ts` 中导出 `type CustomConfig = { inputFile: string }`，那么 `context.binding.config.inputFile` 就会被推导为 `string`。

示例在已有 `configSchema` 中将字符串 `inputFile` 声明为必填字段，并用 `'x-rsi-path': 'file'` 标记本地文件。通用检查负责验证路径，下面的 `doctor.ts` 检查文件内容。

```ts file=schema.ts
export type CustomConfig = { inputFile: string };
```

```ts file=doctor.ts
import { readFile } from 'node:fs/promises';
import type { DoctorContext, DoctorRule } from 'arsi/contracts';
import type { CustomConfig } from './schema.js';

export function doctor(context: DoctorContext<CustomConfig>): DoctorRule[] {
  async function isInputReady(signal: AbortSignal): Promise<boolean> {
    const text = await readFile(context.binding.config.inputFile, {
      encoding: 'utf8',
      signal,
    });
    return Boolean(text.trim());
  }

  return [
    {
      id: 'input-content',
      check: isInputReady,
      reason:
        'inputFile is empty or unreadable; restore its contents or correct inputFile.',
    },
    {
      id: 'remote-service',
      reason: 'This component does not diagnose the remote service.',
    },
  ];
}
```

I/O 应使用每项检查收到的信号，失败或取消后仍须释放资源。返回 false 时使用定义的 `reason`，异常或超时会附上诊断信息。可选 `timeoutMs` 覆盖默认单项时限，`null` 表示由原生流程管理时限。

在 `service.ts` 中导入 `doctor`，从 `arsi/contracts` 导入 `RuntimeContext` 类型，将工厂参数标注为 `ctx: RuntimeContext<CustomConfig>`，再在工厂内订阅。扩展入口照常调用 `registry.registerOperation(customDefinition)`。

```ts
import type { RuntimeContext } from 'arsi/contracts';
import type { CustomConfig } from './schema.js';
import { doctor } from './doctor.js';

export function registerDoctor(ctx: RuntimeContext<CustomConfig>): void {
  ctx.event.on('rsi/doctor', doctor);
}
```

构建扩展后，通过 CLI 加载它的 `index.mjs`。

```sh
arsi doctor my-experiment/recipe.yaml --plugin-dir ./my-extension
```

## 5. doctor 的时间限制

doctor 按顺序检查各个绑定。命令总耗时取决于各项检查与清理。RSI 检查和 Evaluator SDK 探针各自计时。

| 操作或检查 ID                                             | 时限                                               | 计时范围                                                                             |
| --------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 框架检查执行                                              | 默认每项 60 秒                                     | 本地路径、SDK 配置准备、Application 验证与获取各自计时，同一项内的多个操作共用时限。 |
| `agent.codex` 的 `executable`、`edit-workspace`、`doctor` | 各 60 秒                                           | CLI 帮助与原生 doctor 帮助共用 `executable` 时限，原生 JSON 诊断另算一项。           |
| `agent.claudecode` / `agent.dsh` / `agent.opencode`       | 每项 60 秒                                         | CLI 兼容性、Claude 认证及 DSH/OpenCode 配置。                                        |
| `agent.trae`                                              | 每项 60 秒                                         | CLI 兼容性、参数、本地配置和凭据状态。                                               |
| Pi 的 `model-access` HTTP 请求                            | 每次请求 10 秒                                     | 包含 HTTP 请求和完整响应正文读取，位于外层 60 秒检查内。                             |
| Optuna 的 `python-dependencies`                           | 外层 60 秒，同时受已配置的 `python.timeoutMs` 约束 | 更短的 worker 时限可提前结束，更长的值不能延长外层 RSI 检查。                        |
| Evaluator SDK 的连通性与下载探针                          | 按 SDK 单项计时                                    | 当前固定 SDK 给可执行程序检查与 Ray TCP/TLS 检查 5 秒，每项下载网络探针 180 秒。     |
| Evaluator SDK 的 Ray 下载诊断                             | 节点进程 3000 秒，协调端等待 3100 秒               | 节点进程的计时覆盖该节点的探测，协调端计时覆盖结果收集。                             |

嵌套时限以先到期者为准。Pi 请求自己的 10 秒包含在外层 60 秒中，不能额外相加。CLI 没有 doctor 专用的超时参数，这些时限也不取自 Recipe 的实验预算。Pi/Codex/Claude Code/DSH/OpenCode/TRAE CLI 的 `config.timeoutMs` 用于真实 Agent 执行，参见[配置 Recipe、Target 与组件](configuration_zh.md)。

RSI 检查超时会记为 `failed`，表示探测未完成。取消探测后，执行器最多再等待 **15 秒**使其结束。若检查超时且等待结束时探测仍未完成，同一检查项的原因会说明清理无法确认。最后清理 Runtime 和临时目录还需要额外时间。

Evaluator 取消时，RSI 请求 SDK 结束探测并清理资源。SDK 最长有 60 秒响应。超时或取消消息无法送达时，RSI 开始强制终止进程树，此时 Docker daemon 所有资源的清理状态仍为未知。当前固定 SDK 给删除探测镜像的操作 30 秒。下载的基础镜像可能留在缓存中。
