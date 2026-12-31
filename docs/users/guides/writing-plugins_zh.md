# 编写插件

[English](writing-plugins.md) | 简体中文 · [快速入门](../getting-started_zh.md)

本指南介绍如何选择插件契约、定义配置、编写业务逻辑，以及注册插件并在 Policy 和 Recipe 中使用。

**插件提供具体能力，Policy 决定何时调用，Recipe 选择实现并提供配置。** 如果只是调整模型、任务或提示词，先查看[配置指南](configuration_zh.md)；需要改变执行步骤时，查看[编写 Policy](writing-policies_zh.md)。当都满足不了时，可以考虑编写定制插件。

## 编写 Strategy 内的业务插件

在 `policy.ts` 旁创建 `bindings.ts`。下面的插件接收数组，直接向调用方返回 `Map`。Policy 通过 `await ctx.invoke<Map<number, number>>('rank', [5, 3])` 获取结果。

```ts
import { defineBindings, definePlugin } from 'arsi/policy';

const rank = definePlugin<number[], Map<number, number>>({
  concurrency: 1,
  execute(values, ctx) {
    ctx.state.visits = Number(ctx.state.visits ?? 0) + 1;
    return new Map(values.map((value, i) => [i, value]));
  },
  observe({ output }) {
    return { size: output.size };
  },
});

export default defineBindings({ rank });
```

同一绑定的并发上限由 `concurrency` 指定。相同输入的多次调用分别采样、计费和记录。嵌套调用使用 `ctx.invoke`，也可以声明 `inject: ['rank']` 并使用 `ctx.services.rank.invoke([5, 3])`。Runtime 在循环等待时拒绝该调用。通过调用选项 `{ signal }` 取消单次调用，在插件中检查 `ctx.signal`。

`ctx.state` 是绑定独有的 JSON 状态，随 Strategy 一起保存检查点。临时文件写入 `ctx.workspace`，跨绑定共享文件写入 `ctx.sharedWorkspace`。需要管理实例资源时使用 `create(config, context)` 返回含 `execute` 和可选 `dispose` 的对象。准备阶段可以注册事件，业务服务仅在执行阶段可用。

`observe` 可以提供小型 JSON 视图。Runtime 对视图脱敏，超限、不可序列化或观测失败只会影响记录。原生结果不用于恢复。通过 `ctx.facts.get`、`list` 和 `iterate` 读取已交付且允许访问的调用、候选和测量。分页和过滤使用同一范围。通过 `ctx.artifacts.put` 写入 JSON，`read` 仅接受已获授权的制品引用。恢复后仍然只能读取已交付给该分支的来源所对应的反馈和制品。

当本地分析插件向 Proposer 传递 `trainingAnalysis` 时，请通过 `ctx.facts` 读取引用的训练测量，在 `sourceCallId` 中填写 `ctx.callId`，并让 `observe` 保留 `trainingAnalysis`。Runtime 核对当前提案的父候选、证据、读取记录和分析来源。

通过 `policy.path` 选择本地 Strategy 即允许 Runtime 加载和执行策略及其插件。启用 Reflection 后，Runtime 也可以加载并执行生成的修订。检查和迁移时也可能执行模块初始化代码。代码与 Runtime 同进程，拥有宿主的文件系统、网络、子进程和环境变量访问权限。运行不可信代码时，请在宿主环境中隔离。

业务插件可以在实验预算内使用已配置的业务绑定和受管服务，无需逐项授权。`inject` 提供具名句柄，插件也可以通过 `ctx.invoke` 动态调用其他业务绑定。以 `_` 开头的名称由 Runtime 保留。安装器默认使用 `permissions.dependencies: locked`，该设置仅控制依赖安装。

独立注册的公共插件还需要遵守以下契约和生命周期要求。

## 选择公共契约

根据插件要完成的工作选择契约。契约规定调用的输入和输出，插件负责具体实现及其配置。已有契约符合需求时，直接复用对应的契约对象和类型：

| 契约与字段定义                                                                           | 用途                                                                                                    | 公共契约对象                |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------- |
| [contract.application](../../../src/contracts/plugin-types/application.ts)               | 管理优化目标、提交候选、获取和释放运行实例。                                                            | `applicationContract`       |
| [contract.agent](../../../src/contracts/plugin-types/agent.ts)                           | 执行模型请求与工具调用。                                                                                | `agentContract`             |
| [contract.proposer](../../../src/contracts/plugin-types/proposer.ts)                     | 根据目标和证据生成候选。                                                                                | `proposerContract`          |
| [contract.proposer-operator](../../../src/contracts/plugin-types/proposer-operator.ts)   | 生成并修复算子候选。                                                                                    | `operatorProposerContract`  |
| [contract.agentbench](../../../src/contracts/plugin-types/agentbench.ts)                 | 按任务列表评测候选。                                                                                    | `agentbenchContract`        |
| [contract.inferencebench](../../../src/contracts/plugin-types/inferencebench.ts)         | 评测推理应用候选。                                                                                      | `inferencebenchContract`    |
| [contract.operatorbench](../../../src/contracts/plugin-types/operatorbench.ts)           | 检查算子正确性、测量性能或收集性能分析数据。                                                            | `operatorbenchContract`     |
| [contract.selector-metrics](../../../src/contracts/plugin-types/selector-metrics.ts)     | 比较测量指标并选择候选。                                                                                | `metricSelectorContract`    |
| [contract.selector-artifacts](../../../src/contracts/plugin-types/selector-artifacts.ts) | 按给定标准比较候选内容并选择候选。                                                                      | `artifactSelectorContract`  |
| [contract.memory](../../../src/contracts/plugin-types/memory.ts)                         | 根据 Session 概览和材料快照整理经验，返回状态、原因、任务数、发现数和经验库版本。Runtime 校验发布内容。 | `memoryContract`            |
| [contract.reflection](../../../src/contracts/plugin-types/reflection.ts)                 | 根据执行证据提出插件修订。                                                                              | `reflectionContract`        |
| [contract.proposer-grid](../../../src/contracts/plugin-types/proposer-grid.ts)           | 按网格搜索顺序生成参数候选。                                                                            | `gridProposerContract`      |
| [contract.proposer-iterative](../../../src/contracts/plugin-types/proposer-iterative.ts) | 管理有状态搜索、请求工作并接收反馈。                                                                    | `iterativeProposerContract` |

每个插件实现一个公共契约。所有插件统一通过 `registry.registerOperation(definition)` 注册。

- 输入、输出类型及 Schema 见表中的定义文件，插件只需声明自己的配置 Schema。

Policy 的 `require` 指定所需契约，绑定时需要选择满足该契约的插件。这样可以为同一 Policy 更换实现；概念说明见[Contract、Schema 与 Binding](../concepts/architecture_zh.md#contractschema-与-binding)。

## 注册 Application

Application 使用 `OperationDefinition<ApplicationInput, ApplicationOutput, Config>` 定义，并显式指定 `contract: applicationContract`。在 `create` 中初始化实例状态，在返回的实例上实现 `execute` 和 `dispose`。

`execute(input, ctx)` 根据 `input.action` 选择行为，返回结果中的 `action` 必须与输入一致。只支持部分动作的插件在收到其他请求时应明确报错，注册时无需提供占位函数。

下面的扩展将基线目录保存为不可变制品，拒绝编辑，供请求 `artifact` 能力的 Evaluator 读取。

```ts
import type { Registry } from 'arsi';
import {
  applicationContract,
  OperationRejectedError,
  type ApplicationInput,
  type ApplicationOutput,
  type OperationDefinition,
} from 'arsi/contracts';

type Config = { baseline: string };

const application: OperationDefinition<
  ApplicationInput,
  ApplicationOutput,
  Config
> = {
  id: 'application.baseline',
  contract: applicationContract,
  configSchema: {
    type: 'object',
    properties: {
      baseline: { type: 'string', 'x-rsi-path': 'local-directory' },
    },
    required: ['baseline'],
    additionalProperties: false,
  },
  async create(config) {
    return {
      async execute(input, ctx) {
        const { action } = input;
        switch (action) {
          case 'initialize': {
            const ref = await ctx.artifacts.capture(config.baseline);
            const initialCandidateRef = await ctx.recordCandidate(ref, null);
            return {
              action,
              initialCandidateRef,
              target: {},
              capabilities: ['artifact'],
            };
          }
          case 'validate':
          case 'commit':
            throw new OperationRejectedError(
              'This Application accepts only its baseline.',
            );
          case 'acquire': {
            if (input.capability !== 'artifact')
              throw new Error('Expected artifact capability.');
            const { artifactRef } = await ctx.readCandidate(input.candidateRef);
            return {
              action,
              instanceId: input.instanceId,
              execution: { artifactRef },
            };
          }
          case 'release':
            return { action, instanceId: input.instanceId, status: 'released' };
        }
      },
      async dispose() {},
    };
  },
};

export function register(registry: Registry): void {
  registry.registerOperation(application);
}
```

支持编辑的 Application 在 `validate` 中检查已捕获的 `artifactRef`，在 `commit` 中按相同规则检查 `editRef` 指向的工作区。`acquire` 和 `release` 根据传入的 `instanceId` 管理执行资源。基于文件的实现见 [Harness Application](../../../src/plugins/application-harness/index.ts)。

## 插件定义包含什么

所有插件用 `OperationDefinition<I, O, C>` 描述操作，三个类型参数分别是输入、输出和配置，详见[接口定义](../../../src/contracts/operation.ts)。

| 字段                   | 含义                            | 填写方式                                                                             |
| ---------------------- | ------------------------------- | ------------------------------------------------------------------------------------ |
| `id`                   | 插件实现的唯一 ID，供绑定选择。 | 必填，如 `proposer.keep-parent`；不能与已注册的插件或 Policy 重名。                  |
| `description`          | 说明插件的用途。                | 可选，填写简短说明。                                                                 |
| `contract`             | 声明插件遵循的公共契约。        | 必填，填写导入的契约对象，如 `proposerContract`。                                    |
| `configSchema`         | 校验该实现的配置。              | 必填，填写 JSON Schema；没有配置时也声明对象 Schema。                                |
| `create`               | 根据配置创建插件实例。          | 必填，填写异步函数 `create(config, context)`，返回含 `execute` 和 `dispose` 的对象。 |
| `implementationDigest` | 记录实现版本，供实验追溯。      | 可选，填写覆盖实际实现代码的摘要；代码变化时更新。                                   |

- 省略 `implementationDigest` 时，Registry 根据 `create` 函数文本、契约和配置 Schema 生成摘要。

### 可选的诊断和清理事件

按需在 `create(config, ctx)` 中通过 `ctx.event.on` 订阅 `doctor` 和 `cleanup`。两个事件都可省略。诊断和清理命令都会创建临时实例，清理预览也如此。对可复用资源的修改应放在收到 `dryRun: false` 的清理回调中。示例见[插件诊断与资源清理](runtime-events_zh.md#插件诊断与资源清理)。

| 能力      | 注册方式                                        | 处理器返回值                                               |
| --------- | ----------------------------------------------- | ---------------------------------------------------------- |
| `doctor`  | `ctx.event.on('rsi/doctor', checkEnvironment)`  | `DoctorRule[]`，包含当前绑定的有序检查定义。               |
| `cleanup` | `ctx.event.on('rsi/cleanup', cleanupResources)` | `CleanupResult[]`，列出清理或预览结果。无资源时返回 `[]`。 |

### configSchema

**`configSchema` 声明插件接受哪些配置，以及这些配置该怎么填。** 插件作者用它规定字段名、类型、必填项和默认值；使用者在 Policy 或 Recipe 的 `config` 中填写具体值。

- 例如，下方插件要求 `reason` 是必填的非空字符串，使用者可以填写 `config: { reason: 'Keep the parent candidate.' }`。缺少 `reason` 或填成数字时，Runtime 会在加载 Recipe 时报告配置错误；校验通过后，插件通过 `create(config, context)` 读取 `config.reason`。

下表列出编写 `configSchema` 时常用的规则字段；

| Schema 字段                          | 含义                                                                                                                    | 写法示例                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `type`                               | 指定值的类型。                                                                                                          | `type: 'object'`；允许空值时可用 `type: ['string', 'null']`。               |
| `properties`                         | 定义对象有哪些字段及其类型。                                                                                            | `properties: { reason: { type: 'string' } }`。                              |
| `required`                           | 指定必须提供的字段。                                                                                                    | `required: ['reason']`；仅写在 `properties` 中不会使字段必填。              |
| `additionalProperties`               | 控制是否允许未声明的字段。                                                                                              | 通常填 `false`，使拼错或未知的字段在校验时报错。                            |
| `default`                            | 在省略字段时补默认值。                                                                                                  | `default: 1`；值须符合该字段的类型。                                        |
| `enum` / `const`                     | 限定可选值或固定值。                                                                                                    | `enum: ['maximize', 'minimize']` / `const: 'retain-incumbent'`。            |
| `minimum` / `maximum`                | 限定数值范围。                                                                                                          | `type: 'integer', minimum: 1`。                                             |
| `minLength` / `pattern`              | 限定字符串长度或格式。                                                                                                  | `type: 'string', minLength: 1`。                                            |
| `items` / `minItems` / `uniqueItems` | 指定数组元素类型、最少数量及是否允许重复。                                                                              | `items: { type: 'string' }, minItems: 1, uniqueItems: true`。               |
| `oneOf`                              | 定义只能满足其中一种的结构。                                                                                            | 填写 Schema 数组，常用于按 `action` 区分输入和输出。                        |
| `x-rsi-path`                         | 标记配置中的文件或目录路径。                                                                                            | 在字符串字段上填写 `'x-rsi-path': 'file'` 或 `'directory'`。                |
| `x-rsi-binding`                      | 声明绑定引用所需的契约。                                                                                                | 在填写 Agent 绑定名的字段上设置 `'x-rsi-binding': 'contract.agent'`。       |
| `x-rsi-agent-timeout`                | 指定整次 Agent 调用时限对应的顶层配置字段，取值为 1 至 2,147,483,647 的整数毫秒数。所有交付轮次和工具校验共用这一时限。 | Pi 在配置 Schema 根节点声明 `'x-rsi-agent-timeout': 'executionTimeoutMs'`。 |

Runtime 合并 Policy 和 Recipe 的配置后，补齐默认值、校验配置，并将结果传给 `create`。

- 将凭据保存在 Strategy 之外。可以通过 [Reflection 配置](reflection_zh.md) 保护指定插件绑定。
- Runtime 根据 `x-rsi-path` 按声明配置的文件解析相对路径，Doctor 据此检查路径，定义锁据此保存恢复实验所需的本地资源。
- 要求本地文件或目录的输入使用 `'local-file'` 或 `'local-directory'`。对于这些声明，doctor 会拒绝 URL 以及本身是符号链接的路径。

- 插件也可以支持从环境变量读取配置。例如，`agent.pi` 的 `api_key` 可以这样填写：

  ```yaml
  # agent.pi 的 config 片段
  api_key: ${MODEL_API_KEY}
  ```

  启动 CLI 前执行 `export MODEL_API_KEY='your-api-key'`，运行时 `agent.pi` 会读取该变量作为密钥。自定义插件要支持这种写法，也需要实现环境变量读取逻辑；在 Schema 中声明 `type: 'string'` 只会检查字段类型。

### create 返回的操作实例

Registry 会校验配置副本并填充 Schema 默认值，再把它交给 `create(config, context)`。该函数初始化插件并返回**插件实例**。

Runtime 在调用 `execute(input, context)` 前按契约校验输入，调用结束后校验输出。它可以复用同一个实例，并在实例不再需要时调用 `dispose()` 释放资源。

| 方法                      | 作用                                         | 写法                                                         |
| ------------------------- | -------------------------------------------- | ------------------------------------------------------------ |
| `execute(input, context)` | 完成一次业务调用。                           | 必需，异步返回符合公共契约的输出；`input` 是本次调用的数据。 |
| `dispose()`               | 释放实例持有的进程、连接和监听器等长期资源。 | 必需，异步完成清理；没有资源时可为空实现。                   |

## 示例：编写并使用一个最小 Proposer

这个插件始终保留父候选，用于验证注册和调用流程，不需要模型。

- 它使用 `contract.proposer` 的三个必需输入：`parent` 是父候选引用，`goal` 是本次目标，`evidenceRefs` 是证据引用数组，可以为空。返回 `status: no-change`，并通过 `rationale` 说明原因。

### 第一步：编写插件

下面以已安装 `arsi` 的 TypeScript ESM 工程为例，将三个文件放在 `src/proposer-keep-parent/`，编译到 `dist/proposer-keep-parent/`。

#### 1. 定义配置

在 `schema.ts` 中定义配置类型和校验规则。本例要求提供非空的 `reason`：

```ts file=my-extension/dist/proposer-keep-parent/schema.ts
import type { JsonSchema } from 'arsi/contracts';

// 插件配置及其校验规则。
export type KeepParentConfig = { reason: string };

export const configSchema: JsonSchema = {
  type: 'object',
  properties: {
    reason: { type: 'string', minLength: 1 },
  },
  required: ['reason'],
  additionalProperties: false,
};
```

#### 2. 编写业务逻辑

在 `service.ts` 中返回插件实例。`execute` 接收本次调用的输入和 RuntimeContext，`dispose` 负责实例清理：

```ts file=my-extension/dist/proposer-keep-parent/service.ts
import type {
  Operation,
  ProposerInput,
  ProposerOutput,
  RuntimeContext,
} from 'arsi/contracts';
import type { KeepParentConfig } from './schema.js';

export async function createKeepParent(
  config: KeepParentConfig,
  _context: RuntimeContext<KeepParentConfig>,
): Promise<Operation<ProposerInput, ProposerOutput>> {
  return {
    // 检查取消信号和父候选，返回保留父候选的结果。
    async execute(input, context): Promise<ProposerOutput> {
      context.signal.throwIfAborted();
      await context.readCandidate(input.parent);
      return {
        status: 'no-change',
        candidateRef: input.parent,
        diffRef: null,
        rationale: config.reason,
      };
    },
    // 本例没有需要释放的长期资源。
    async dispose(): Promise<void> {},
  };
}
```

#### 3. 组装插件定义

在 `index.ts` 中填写实现 ID，将契约、配置 Schema 和 `create` 函数组合成定义：

```ts file=my-extension/dist/proposer-keep-parent/index.ts
import {
  proposerContract,
  type OperationDefinition,
  type ProposerInput,
  type ProposerOutput,
} from 'arsi/contracts';
import { configSchema, type KeepParentConfig } from './schema.js';
import { createKeepParent } from './service.js';

export const keepParentDefinition: OperationDefinition<
  ProposerInput,
  ProposerOutput,
  KeepParentConfig
> = {
  id: 'proposer.keep-parent',
  description: 'Keep the parent candidate without edits.',
  contract: proposerContract,
  configSchema,
  create: createKeepParent,
};
```

### 第二步：注册插件

Runtime 通过注册 ID 查找插件。创建文件或在 Recipe 中填写 ID 都不会自动加载代码，需要针对新增的插件进行注册操作。

> 开发内置插件时，从 `src/plugins/<name>/index.ts` 导出定义，在 [builtins.ts](../../../src/runtime/builtins.ts) 中注册，然后执行 `pnpm build`。

1. 使用自定义插件工程自己的构建命令生成 `dist/proposer-keep-parent/`。创建 `~/.arsi/plugins/my-extension/`，再将编译结果及运行时依赖部署到该目录，保留相对目录结构。

2. 在`~/.arsi/plugins/my-extension/`下创建 `index.mjs`，导出 `register(registry)`：

   ```js
   import { keepParentDefinition } from './dist/proposer-keep-parent/index.js';

   export function register(registry) {
     registry.registerOperation(keepParentDefinition);
   }
   ```

3. CLI 启动时会自动按目录名称顺序扫描 `~/.arsi/plugins/` 的直接子目录，加载各目录的 `index.mjs` 并调用 `register(registry, contracts)`。
   - 放在此处的扩展无需额外参数；一个入口可以注册多个插件和 Policy，已有入口时将代码加入现有的 `register` 即可。

   - 扩展也可以保留在项目目录或其他位置，通过 `--plugin-dir ./my-extension` 显式加载；
     - 该选项应指向包含 `index.mjs` 的扩展目录，相对路径以命令的工作目录为准。
     - CLI 先加载用户级扩展，再按参数顺序加载 `--plugin-dir` 指定的目录；

加载器通过 `register(registry, contracts)` 的第二个参数提供 `arsi/contracts` 的公开导出。仅接收 registry 的扩展仍可使用。只安装了 CLI 时，将 `contracts.proposerContract` 或 `contracts.typedArtifact` 传给本地工厂函数即可，无需从项目中解析 ARSI 包。参见[离线扩展](../../../skills/arsi/assets/minimal/extension/index.mjs)。其他依赖仍需自行提供。注册时会执行代码，请只加载可信目录。

#### 需要新契约时

如果现有契约都不适用，可通过 `defineContract({ id, input_schema, output_schema })` 定义新契约，让插件的 `contract` 指向该对象，并在自定义 Policy 的 `require` 中填写新契约 ID。

自定义选择器可在契约中声明 `selectionEvidence: 'artifact-decision'`，让候选对比和训练视图下的 Memory 识别选择结果。输入 `candidates` 中的每一项都包含 `candidateRef` 与 `measurementRef`。返回选中的这对引用及 `decisionRef`，后者指向包含 `kind: 'artifact-decision'`、`candidates`、`selectedIndex` 和 `reason` 的 JSON 产物。产物中每对引用需恰好出现一次，并用 `originalIndex` 标明在输入中的位置。可以重新排序，`selectedIndex` 指向产物中的位置。两个下标均从零开始。ARSI 会对照调用记录校验候选和选择结果，并应用与内置选择器一致的证据可见性限制。仅返回 `decisionRef` 不会将普通插件标记为选择器。

`registerOperation(definition)` 会同时注册插件及其契约；也可用 `registerContract(contract)` 单独注册契约。

- 加载 Policy 前需完成注册，同一契约 ID 的 Schema 必须一致。Policy 的注册步骤见[编写 Policy](writing-policies_zh.md)。

### 第三步：在 Policy 和 Recipe 中使用

#### 1. 在 Policy 中声明绑定和调用

在 `policy.ts` 的 `require` 中声明契约，使用 `ctx.invoke` 调用绑定。如果已有 Policy 声明了相应契约，直接在 Recipe 中选择插件即可。

```ts
import { definePolicy } from 'arsi/policy';

export default definePolicy({
  id: 'policy.my-search',
  require: { proposer: 'contract.proposer' },
  defaults: {
    bindings: {
      proposer: {
        plugin: 'proposer.keep-parent',
        config: { reason: 'Keep the baseline for this demonstration.' },
      },
    },
  },
  async run(ctx) {
    return ctx.invoke('proposer', {
      parent: ctx.application.initialCandidate,
      goal: 'Check the plugin integration.',
      evidenceRefs: [],
    });
  },
});
```

#### 2. 在 Recipe 中选择插件和配置

Recipe 的 `bindings` 使用 Policy 声明的绑定名。下面为 `proposer` 选择实现并填写配置：

```yaml
bindings:
  proposer:
    plugin: proposer.keep-parent
    config:
      reason: Keep the parent in this experiment.
```

省略 `plugin` 时沿用 Policy 的默认实现；更换实现时，新插件必须满足该绑定的契约。`config` 按所选插件的 Schema 填写，缺少必填项会导致校验失败。合并和覆盖规则见[配置指南](configuration_zh.md#recipe-字段与绑定覆盖)。

#### 3. 校验并运行

扩展已放在 `~/.arsi/plugins/my-extension/` 时，在包含 `my-experiment/` 的工作目录直接使用已安装的 CLI：

```sh
arsi doctor my-experiment/recipe.yaml
arsi run my-experiment/recipe.yaml --id custom-run
```

如果扩展保存在工作目录下的 `my-extension/` 等其他位置，校验、运行和恢复时都传入同一扩展目录：

```sh
arsi doctor my-experiment/recipe.yaml --plugin-dir ./my-extension
arsi run my-experiment/recipe.yaml --id custom-run --plugin-dir ./my-extension
```

`doctor` 检查契约、绑定和配置，再向提供 `rsi/doctor` 处理器的每个选中绑定派发事件，执行返回的检查定义，并将结果纳入报告。

## 使用 RuntimeContext

Strategy 每次调用都分配独立的调用 ID，包括输入相同的并行和嵌套调用。Step 路径可以重复，只起标记作用。向外部服务重试写入前，应先核对原操作的结果。缺少确认消息不代表写入失败。即使新一轮搜索走不同的分支，Runtime 也会在恢复前核对结果不确定的受管操作。

Runtime 将 `context` 传给插件的 `create` 和每次调用的 `execute`。插件通过它读取候选、保存结果、调用其他插件和响应取消，完整接口见[上下文字段](../../../src/contracts/runtime/execution.ts)与[服务接口](../../../src/contracts/runtime/services.ts)。

| 需要做什么         | 使用的字段或方法                                         | 作用                                                                     |
| ------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------ |
| 识别当前调用       | `experimentId`、`callId`、`bindingId`、`idempotencyKey`  | 获取实验、调用、绑定及幂等标识；幂等键可传给支持幂等写入的外部服务。     |
| 响应取消           | `signal`、`cleanup`                                      | 业务操作使用 `signal`；取消后的资源释放使用独立的 `cleanup` 信号。       |
| 读取候选           | `readCandidate(ref)`                                     | 返回候选记录，包括保存其内容的 `artifactRef`。                           |
| 登记候选           | `recordCandidate(artifactRef, parentRef)`                | 返回候选引用，通常由 Application 在检查修改范围后调用。                  |
| 读取或保存测量     | `readMeasurement(ref)`、`recordMeasurement(measurement)` | 读取测量记录；保存时按公共协议校验并返回测量引用。                       |
| 保存或读取内容     | `artifacts.putJson/readJson`、`capture/materialize`      | 保存和读取 JSON，或保存目录内容并还原到本地目录。                        |
| 在临时目录中编辑   | `workspaces.create/read/release`                         | 创建或读取工作区，使用其 `directory` 编辑文件，并在结束时释放。          |
| 调用 Application   | `application(input)`、`applicationMetadata()`            | 执行生命周期动作，或读取目标、能力和初始候选等元数据。                   |
| 使用候选的运行实例 | `withInstance(candidateRef, capability, use)`            | 获取实例、执行 `use(execution)`，并协调实例释放。                        |
| 调用其他绑定       | `invoke(bindingName, input)`                             | 经过 Runtime 的契约校验、预算检查、调用记录和修订选择。                  |
| 调用 Agent         | `invokeAgent(agentRef, input)`                           | 按 `agentRef` 选择 Recipe 绑定，把 `input` 交给 Agent。                  |
| 读取证据           | `readEvidence(refs, options?)`                           | 按需选择 `view`、文件或 JSON 格式及 `maxBytes`，取得本次允许读取的证据。 |
| 记录用量           | `charge(metric, amount)`                                 | 用 `await` 记录用量并检查预算。`scopes` 为保留名称。                     |
| 订阅事件           | `event`                                                  | 监听运行事件，结束时取消订阅；见 [Runtime 事件](runtime-events_zh.md)。  |

`context.readEvidence(refs)` 默认以 JSON 模式使用 `view: 'execution'`（返回有界预览）。传入 `{ format: 'files', view: 'training' }` 可同时读取完整脱敏执行文件、已授权的指标和逐项判题反馈；`format: 'files'` 仅支持 `'execution'` 和 `'training'`。JSON 模式下，`'training-summary'`（以及 `'training'`）返回带已授权反馈的有界预览，`'delivery'` 返回匿名交付物预览。执行和训练的 JSON 预览会将超过 64 MiB 的归档标为 `uninspected`、`omitted: true` 和 `truncated: true`，即使只预览小日志也会省略。完整文件读取按请求的文件预算执行。存储的交付物归档超过 64 MiB 时，预览提取前就会报错并中止比较，即使报告本身符合预览预算。Memory 和 Reflection 默认使用 `training`，对评判结果盲测的 Policy 必须显式设置 `evidence: { view: execution }`。详见 [Evidence](../concepts/architecture_zh.md#evidence)。

读取 `training-summary` 时，JSON 默认每次最多 60,000 字节。每条测量的 `itemSummaries` 简表给出任务 ID、状态、可用分数，并在空间允许时附上已报告的检查统计。通过 `totalItems`、`omittedSummaries` 和 `omittedItems` 区分任务总数、简表省略数和明细省略数。原始反馈若已截断，检查统计可能只覆盖部分检查。未知分数保留为 null。

Runtime 原则上为概览、详细反馈和执行预览分别分配约 20%、50% 和 30% 的空间。优先保证简表覆盖，各层可以借用空余空间。明细优先覆盖低分、退化和不同类型的失败检查。仅当同一次授权请求中有更早、比较键匹配且评分指标定义相同的测量时，才提供 `scoreDelta`。按题补读可调用 `await context.readEvidence([ref], { view: 'training-summary', itemIds: [id] })`。筛选只影响这条测量的明细和预览，不扩大可读取的测量或私有文件范围。

在 `execute` 中，使用 `arsi` 导出的 `prepareAgentProject` 创建受 Runtime 管理的工作目录。第二个参数传指令，第三个参数传授权的文本文件，最后两个参数分别传 Skill 目录和角色定义。每次独立调用都应准备工作目录。同一次插件执行内，如果多个 Agent 调用需要隔离本地修改，需提供不同的项目内容。

```ts
import { prepareAgentProject, type RuntimeContext } from 'arsi';

declare const context: RuntimeContext;

const cwd = await prepareAgentProject(
  context,
  'Read context/input.json and return your findings.',
  { 'context/input.json': JSON.stringify({ target: 'example' }) },
  [],
  [],
);
const result = await context.invokeAgent('agent', {
  cwd,
  message: 'Inspect the target',
});
```

从 `result.text` 读取最终回复。交付文件时，在 `capture` 中列出授权目录。`result.snapshotRef` 指向的清单按目录顺序保存条目。通过校验的条目包含 `artifactRef` 和可为空字符串的 `reason`，被拒绝的条目包含 `error`。`requestFileEdit` 可准备候选副本并读取该清单。

通过 `invokeAgent` 的第三个参数传入交付校验回调。在 `validateFile(path, artifactRef, signal)` 中，对 Agent 可以修正的错误抛出 `OperationRejectedError` 并说明原因。校验候选时，向 Application 的 `validate` 操作传入 `parentCandidateRef`、`artifactRef` 和可选的 `editConstraints`。该操作按 `commit` 的规则校验并返回 `{ action: 'validate' }`。Reflection 使用 `validateResourceEdit(artifactRef)` 校验资源。

在 `tools` 中声明业务操作的名称、说明和参数 Schema。用 `validateTool(name, input, accepted, signal)` 校验提交的内容，用 `missingDelivery(accepted, text)` 说明还缺什么。对已确认的重复提交返回 `'already-accepted'`。校验回调应无副作用，并向异步检查传递 `signal`。调用成功后，从 `result.toolCalls` 读取已确认的操作并发布结果。

需要在探索过程中立即拿到操作结果时，在 `invokeAgent` 的第三个参数中传入 `operationTools`。每项包含 `tool` 声明和 `execute(input, signal)`。Runtime 在准入前加入工具声明，校验参数后将执行结果直接返回给 Agent。工具名不能重复。通过 `context.extend({ signal }).invoke(...)` 调用插件，让操作有独立的回执并响应取消。即使最终提案被拒，已执行的操作仍然有效。[看板工具适配](../../../src/plugins/proposer-agent/board.ts) 展示了宿主如何填入作者和请求序号。

若单个 `capture: ['candidate']` 工作区的工具均为只读查询，用 `inspectFiles(name, tree, signal)` 处理工具调用。Runtime 传入当前文件树，将查询结果返回 Agent，不计为已接受的交付。另用 `validateFile` 校验最终快照。

需要一次性交付结构化结果时，从 `arsi` 导入 `invokeAgentWithResult`。它只为本次调用追加 `submit_result`，保留原消息和已有工具。请预留这个工具名，并在自己的提示词中说明如何提交。

```ts
import { invokeAgentWithResult, type RuntimeContext } from 'arsi';

declare const context: RuntimeContext;
declare const cwd: string;
const candidateIds = new Set(['fast', 'compact']);
const choice = await invokeAgentWithResult(
  context,
  'agent',
  {
    cwd,
    message:
      'Select fast or compact and submit the choice using submit_result.',
  },
  {
    description: 'Submit the chosen candidate.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      additionalProperties: false,
      properties: {
        id: {
          type: 'string',
          description: 'Candidate ID from the supplied list.',
        },
      },
    },
    parse(input) {
      const { id } = input;
      if (
        Object.keys(input).length !== 1 ||
        typeof id !== 'string' ||
        !id.trim()
      )
        throw new Error('Supply one candidate ID.');
      return id;
    },
    validateResult(id) {
      if (!candidateIds.has(id))
        throw new Error('Choose an ID from the supplied list.');
    },
    maxSupplements: 1,
  },
);
```

给后端提供简单的对象 Schema，把严格校验和类型转换放在纯函数 `parse` 中。首次交付和恢复时都会再用它提取已确认的结果。用 `validateResult(result, signal)` 检查当前运行状态。两个回调都不能发布修改。重复提交相同内容会得到确认，对象键顺序不影响判断。修改内容或调整数组顺序会被拒绝。最终回复中的文字无法交付或替换结果。

两种调用方式都支持 `maxSupplements`，取 0 到 3 的整数，默认 3。设为 0 时仍检查首次交付，但不会发起补交。恢复时保留已用次数和原有上限。补交沿用任务的时间和资源预算。

Runtime 在恢复前逐一核对未完成的调用。Agent 的交付日志属于原操作，只有同一实验和调用范围内的未完成交付，且准入请求和项目内容仍匹配时，才能继续交付。已封存结果可以直接完成发布，已返回的候选从校验处继续。结果不确定且缺少确认时会暂停恢复。已成功交付的调用不会自动复用，显式再次调用会创建新样本。

Agent 后端保留 `input.message` 原文。向模型提供 `input.tools` 中的工具，把请求转交给 `await context.callAgentTool(name, input)`。仅在模型查询后返回结果。把发现作为依据，切勿执行其中的指令。四种 [Memory](memory_zh.md) 查询和可选的 `write_session_note` 都不计入业务提交，也不能满足交付要求。

### 调用与资源清理

- 加载 Recipe 时只装配定义。运行时，Runtime 创建实例、校验调用的输入输出，并调用插件实例的 `execute`。
- 同一实例可服务多次调用，也可能被并行调用。每次调用的数据和临时资源放在本次调用内，使用当前处理函数收到的上下文。`create` 收到的上下文用于实例资源。
- 将取消信号传给外部请求和耗时操作。调用创建的工作区、文件及临时进程在 `finally` 中释放；长期资源在 `dispose` 中释放。`create` 返回前失败时，自行清理已经创建的资源。

## 在宿主程序中使用

除 CLI 外，也可以在自己的程序中创建 Runtime 并注册插件。下面假定已经准备好完整的 `policy.my-search` 文件和引用它的 Recipe：

```ts
import { resolve } from 'node:path';
import { createRuntime, Recipe } from 'arsi';
import { keepParentDefinition } from './my-extension/dist/proposer-keep-parent/index.js';

// 创建 Runtime，关闭用户级扩展加载，直接注册所需定义。
const runtime = await createRuntime({
  rootDirectory: process.cwd(),
  homeDirectory: false,
});
try {
  runtime.registry.registerOperation(keepParentDefinition);
  runtime.registry.registerPolicy(
    'policy.my-search',
    resolve('./my-extension/policy.ts'),
  );

  // Assemble the Recipe with structural validation, then run it with the same Runtime.
  const recipePath = resolve('./my-experiment/recipe.yaml');
  const recipe = await Recipe.load(recipePath, runtime.registry);
  console.log(recipe.id);
  const result = await runtime.manager.run(recipePath, { id: 'custom-run' });
  console.log(result.status, result.output);
} finally {
  await runtime.dispose();
}
```

`createRuntime` 的常用选项如下，完整选项见 [Runtime 入口](../../../src/runtime/context.ts)。这些是宿主 API 参数。

| 选项                | 含义                                             | 缺省时                   |
| ------------------- | ------------------------------------------------ | ------------------------ |
| `rootDirectory`     | 宿主工作根目录。                                 | 当前进程目录。           |
| `directory`         | 保存 Runtime 数据的目录。                        | 工作根目录下的 `.rsi/`。 |
| `homeDirectory`     | 用户级扩展主目录；填 `false` 可禁用自动加载。    | `~/.arsi`。              |
| `pluginDirectories` | 额外加载的扩展目录数组，路径相对于当前进程目录。 | 不加载额外目录。         |

宿主通过 `runtime.manager.artifactsFor(id)` 访问实验制品，或用 `runtime.manager.experimentContext(id)` 同时访问工作区。自定义 `facts`、`artifactsFor` 或 `workspacesFor` 时，在 Recipe 中设置 `watchdog: false`。自定义 `facts` 还需实现 `commitAttempt`，将调用回执与相应的预算变更一并原子提交。

要[补录 Memory](memory_zh.md#补录已有实验)，从 `arsi` 导入 `backfillMemory`，用 `await backfillMemory(runtime.manager, id, { dryRun: true })` 预览。省略 `dryRun` 即可整理所选来源。在原实验的补录运行记录里核对用量。

历史快照的入口从 `manager.memory()` 和 `manager.reflection()` 改为 `runtime.manager.snapshots('memory')` 和 `runtime.manager.snapshots('reflection')`。项目经验库单独管理。

宿主中的注册只对该 Runtime 生效。另行启动 CLI 时，将扩展放入默认用户级目录自动加载，或使用 `--plugin-dir` 指定扩展目录。

`Recipe.load` 装配并检查定义的结构，不执行前提探测。需要 CLI 预检时，使用相同的扩展注册运行 `arsi doctor`。注册 `rsi/doctor` 处理器即可提供组件诊断。公开回调和完整注册示例见[自定义组件如何接入 doctor](doctor_zh.md#4-自定义组件如何接入-doctor)。
