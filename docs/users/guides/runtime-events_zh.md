# 事件系统开发指南

[English](runtime-events.md) | 简体中文 · [快速入门](../getting-started_zh.md) · [Reflection](reflection_zh.md)

本指南介绍如何订阅内置事件、发布自定义事件，并在插件生命周期中管理监听与清理。

插件实例在 `create(config, ctx)` 中通过 `ctx.event` 订阅生命周期事件，在 `execute(input, ctx)` 或监听函数中发布事件、调用服务。

## 1. 四种分发方式

| 方式        | 含义                                                           | 举例                                                                              |
| ----------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `emit`      | 发布事件后继续执行，不等待异步监听完成。                       | `rsi/candidate-recorded`：候选保存后通知插件更新统计。                            |
| `parallel`  | 并发执行监听，并等待异步监听完成。                             | `rsi/experiment-finished`：等待监听刷新日志、释放本地资源。                       |
| `serial`    | 按顺序执行监听，前一个完成后再执行下一个；抛错会阻止后续流程。 | `rsi/before-experiment`：依次执行实验启动前的检查。                               |
| `waterfall` | 沿监听链逐层返回值，由发布者取得最终结果。   | `rsi/before-call`：按 binding 判断是否允许调用，返回 `proceed` 或 `reject` 决策。 |

- `serial` 生命周期通知的监听函数只能返回 `undefined` 或 `Promise<undefined>`。返回 `true`、`0`、字符串或对象等值，会提前结束本次事件分发，跳过后续监听；

## 2. 内置事件一览

下述生命周期和事实通知由框架自动发布，插件直接订阅即可；Agent 对话观察使用下文单独说明的调用内路径。下表说明监听函数第一个参数 `event` 的完整字段：每个事件都包含所属分组的通用参数，再加上事件表列出的专用参数。未标 `?` 的字段均必填；`?` 表示可以省略，`string | null` 表示字段存在但值可为 `null`。所有字段只读，类型定义见[事件契约](../../../src/contracts/runtime/events.ts)。

普通监听接收 `(event, ctx)`，两个内置调用准入钩子都接收 `(event, next, ctx)`。每个监听有独立的 `RuntimeContext`。使用不带参数的 `await next()` 取得后续监听的决策，再向调用方返回自己的决策。

### 实验生命周期

**通用参数：**

| 字段           | 类型     | 含义                             |
| -------------- | -------- | -------------------------------- |
| `experimentId` | `string` | 所属实验的 ID。                  |
| `recipeId`     | `string` | Recipe 的 ID，来自 `recipe.id`。 |

**事件与专用参数：**

| 事件                      | 发布时机                                      | 分发方式   | 专用参数                                                                                     |
| ------------------------- | --------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------- |
| `rsi/before-experiment`   | Application 初始化或恢复执行之前              | `serial`   | `policyId: string`：将要执行的 Policy ID。<br>`resumed: boolean`：本次是否恢复已有实验。     |
| `rsi/experiment-started`  | 实验的 `running` 记录保存后，根 Policy 执行前 | `emit`     | `policyId: string`：本次执行的 Policy ID。<br>`resumed: boolean`：本次是否恢复已有实验。     |
| `rsi/experiment-finished` | 关闭新业务调用并保存实验终态后                | `parallel` | `status: 'succeeded' \| 'failed' \| 'cancelled'`：实验的最终状态，分别表示成功、失败或取消。 |

### 插件调用

**通用参数：**

| 字段           | 类型                                                               | 含义                                                                             |
| -------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `experimentId` | `string`                                                           | 所属实验的 ID。                                                                  |
| `callId`       | `string`                                                           | 被观察的插件调用 ID。                                                            |
| `bindingId`    | `string`                                                           | 被调用的绑定名，如 `evaluator`。                                                 |
| `parentCallId` | `string`                                                           | 发起本次调用的上层执行 ID。                                                      |
| `path`         | `string`                                                           | 调用在流程中的位置；Policy 调用通常对应步骤路径，其他调用可能使用发起方执行 ID。 |
| `bindingRef`   | `string`                                                           | 该绑定选择的插件 ID，如 `evaluator.agentbench`。                                 |
| `revisionRef`  | `string \| null`                                                   | 本次调用使用的插件修订引用；没有生效修订时为 `null`。                            |
| `status`       | `'running' \| 'succeeded' \| 'failed' \| 'cancelled' \| 'unknown'` | 本次调用的状态；`before-call` 对应 `running`，其余事件与事件名中的状态一致。     |

**事件与专用参数：**

| 事件                 | 发布时机                                         | 分发方式    | 专用参数                                                              |
| -------------------- | ------------------------------------------------ | ----------- | --------------------------------------------------------------------- |
| `rsi/before-call`    | 输入、预算检查和运行中回执保存后，实际插件调用前 | `waterfall` | 无。                                                                  |
| `rsi/call-succeeded` | 输出校验、成功回执保存后，返回插件调用结果前     | `parallel`  | `measurementRef?: string`：可选。仅当调用输出对象包含测量引用时提供。 |
| `rsi/call-failed`    | 失败回执保存后，报告插件原始错误前               | `parallel`  | 无。                                                                  |
| `rsi/call-cancelled` | 取消回执保存后，报告调用取消前                   | `parallel`  | 无。                                                                  |
| `rsi/call-unknown`   | 插件执行结果未确认的回执保存后                   | `parallel`  | 无。                                                                  |

### Agent 调用

插件调用 `ctx.invokeAgent` 时，Manager 先以 `waterfall` 方式分发 `rsi/before-agent-invoke`，再进入 Agent 调用并分发 `rsi/before-call`。监听可以返回调整后的 Agent 输入、为回执添加 JSON 元数据，或拒绝请求。

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `experimentId` | `string` | 当前实验 ID。 |
| `callerBindingId` | `string` | 发起 Agent 调用的绑定名。 |
| `callerDirectory` | `string` | 调用方拥有的执行目录。 |
| `agentRef` | `string` | 选用的 Agent 绑定名。 |
| `input` | `Readonly<AgentInput>` | 递归冻结的请求快照，包含 `message`、`cwd`、`outputSchema` 和可选的 `role`。 |

### Agent 对话观察

| 事件                    | 发布时机                 | 分发方式 | 参数                                                                                                                                                                                                                                  |
| ----------------------- | ------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rsi/agent-observation` | Agent 后端获得观察数据时 | `emit`   | `runId: string`：运行 ID，主 Agent 为 `main`。<br>`native?: { sessionId?: string; turnId?: string; itemId?: string }`：原生标识。<br>`event: AgentEvent`：统一观察数据，见[协议定义](../../../src/contracts/models/agent-record.ts)。 |

在 Runtime 管理的 Agent 的 `execute(input, ctx)` 中，通过当前 `ctx` 发布：

```ts
import type { RuntimeContext } from 'arsi/contracts';

declare const ctx: RuntimeContext;

ctx.event.emit('rsi/agent-observation', {
  runId: 'main',
  event: { type: 'message.appended', messageId: 'reply-1', text: 'Hello' },
});
```

框架自动将观察数据保存到本次调用的 `ctx.directory` 下的 `agent/events.jsonl`，供 Dashboard 查询。

Agent 结果经过输出边界时，Runtime 还会在同一记录流中写入两类输出诊断：

| 事件                | 含义                                                            | 字段                                  |
| ------------------- | --------------------------------------------------------------- | ------------------------------------- |
| `output.normalized` | 无歧义的顶层计划已包装为请求的 proposal 批。                    | `rule`、`sourceKeys`、`sourceDigest`  |
| `output.rejected`   | 适配器抛出带类型的 Agent 输出错误，或返回值未通过最终输出校验。 | `error`、`sourceKeys`、`sourceDigest` |

这些记录由 Runtime 发布，不是 Agent 后端的原生观察。`sourceKeys` 是顶层对象
的键名。适配器无法解析原始响应时，`sourceDigest` 是该文本的 SHA-256 摘要；
归一化或拒绝已解析值时，它可用时为顶层对象规范化 JSON 的 SHA-256 摘要。记录
不包含完整模型输出。

### Policy 执行

**通用参数：**

| 字段            | 类型     | 含义                                             |
| --------------- | -------- | ------------------------------------------------ |
| `experimentId`  | `string` | 所属实验的 ID。                                  |
| `policyId`      | `string` | 执行的 Policy ID。                               |
| `policyScopeId` | `string` | Policy 的逻辑执行范围标识；当前根流程为 `root`。 |
| `checkpointRef` | `string` | 对应的 Policy 检查点记录引用。                   |

**事件与专用参数：**

| 事件                            | 发布时机                                          | 分发方式 | 专用参数                                                                                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rsi/policy-started`            | 输入、配置和恢复身份校验后，Policy 执行首个步骤前 | `serial` | `resumed: boolean`：是否从已保存的 Policy 检查点恢复。                                                                                                                                                                                            |
| `rsi/policy-step-completed`     | Policy 中新执行步骤的检查点保存后                 | `emit`   | `stepPath: string`：完成步骤的完整路径，如 `steps/evaluate`。                                                                                                                                                                                     |
| `rsi/policy-boundary-completed` | 串行执行到达边界、Policy 继续执行前 | `serial` | 见下表。 |
| `rsi/policy-completed`          | Policy 最终输出校验后                             | `emit`   | 无，只有通用参数。                                                                                                                                                                                                                                |

监听 `rsi/policy-boundary-completed` 时，可以根据 `event.boundary` 处理不同边界。

| 边界 | 触发时机 |
| --- | --- |
| `iteration-completed` | 顶层循环每轮迭代完成后，`iteration` 从零开始。 |
| `loop-completed` | 顶层循环结束时触发一次。 |
| `step-completed` | 串行步骤完成后触发，并行 `foreach` 内各项的步骤不产生此边界。 |
| `policy-completed` | 最后一个顶层步骤完成后，Policy 确定最终输出前。 |

步骤和循环边界通过 `stepId`、`stepPath` 标识对应步骤。`hasTopLevelLoop` 表示 Policy 是否声明顶层循环。

### 候选、测量与版本

**通用参数：**

| 字段           | 类型     | 含义            |
| -------------- | -------- | --------------- |
| `experimentId` | `string` | 所属实验的 ID。 |

**事件与专用参数：**

| 事件                       | 发布时机                                         | 分发方式 | 专用参数                                                                                                                                                                                                                                                                                                                    |
| -------------------------- | ------------------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rsi/candidate-recorded`   | 候选保存后                                       | `emit`   | `callId: string`：写入该记录的调用 ID。<br>`bindingId: string`：写入该记录的绑定名。<br>`candidateRef: string`：已保存的候选引用。<br>`parentRef: string \| null`：父候选引用；初始候选为 `null`。                                                                                                                          |
| `rsi/measurement-recorded` | 测量校验并保存后                                 | `emit`   | `callId: string`：写入该记录的调用 ID。<br>`bindingId: string`：写入该记录的绑定名。<br>`measurementRef: string`：已保存的测量引用。                                                                                                                                                                                        |
| `rsi/revision-activated`   | 激活记录保存、有效绑定及已有插件实例的订阅切换后 | `emit`   | `activationId: string`：本次修订启用记录的 ID。<br>`bindingIds: readonly string[]`：本次启用修订涉及的绑定名列表。<br>`revisionRefs: Readonly<Record<string, string>>`：本次启用的修订映射，键为绑定名，值为修订引用。<br>`policyRevisionRef?: string`：可选。契约预留的 Policy 修订引用；当前 Runtime 发布该事件时不设置。 |
| `rsi/memory-activated` | 新生成的 Memory 版本持久化并生效后。设置初始种子或恢复已有活动版本时均不触发。 | `emit` | `activationId: string` 为本次激活的 ID。`memoryVersionRef: string` 为生效的 Memory 版本引用。`artifactRef: string` 为该版本的文件快照引用。 |

### 插件诊断与资源清理

插件在 `create(config, ctx)` 中按需订阅这两个事件。`doctor` 在绑定声明的本地路径通过检查后创建临时实例。手动 `cleanup` 从当前和历次归档的 Recipe 中收集绑定，按 `(bindingId, pluginId)` 去重，用该组合最近一次保存的配置创建实例。即使续跑复用了全部评测结果，也能找到旧插件。框架等待回调和实例的 `dispose()` 完成，再处理下一个绑定。

```ts
import type { OperationEventMap, RuntimeContext } from 'arsi/contracts';

declare const ctx: RuntimeContext;
declare const checkEnvironment: OperationEventMap['rsi/doctor'];
declare const cleanupResources: OperationEventMap['rsi/cleanup'];

ctx.event.on('rsi/doctor', checkEnvironment);
ctx.event.on('rsi/cleanup', cleanupResources);
```

- `rsi/doctor` 为当前 Recipe 绑定返回有序的 `DoctorRule[]` 定义，由 RSI 执行；首项失败后停止，并将后续项记为 `unchecked`。
- `rsi/cleanup` 接收 `experimentId`、`bindingId`、`pluginId`、`dryRun`、`facts`、`dataDirectory` 和 `signal`，返回 `CleanupResult[]`。每项包含资源键 `key` 和状态 `preview`、`complete` 或 `pending`。没有待清理资源时返回 `[]`。`dryRun` 为 `true` 时只做预览，实际清理应支持重复执行。

实例被替换或运行结束时，框架仍会等待各实例的 `dispose()` 释放句柄。

## 3. 监听内置事件

在插件的 `create(config, factoryCtx)` 中注册。下面监听名为 `evaluator` 的 binding，并读取它产生的测量：

```ts
import type { RuntimeContext } from 'arsi/contracts';

declare const factoryCtx: RuntimeContext;

factoryCtx.event.on('rsi/call-succeeded', async (event, ctx) => {
  if (event.bindingId !== 'evaluator') return;
  if (event.measurementRef === undefined) return;

  const measurement = await ctx.readMeasurement(event.measurementRef);
  console.log(event.callId, measurement);
});
```

- 将 `evaluator` 换成实际的 binding 名，它不是选择插件实现的 `plugin`。`event.callId` 是被观察的调用 ID；`ctx.callId` 是本次监听的执行 ID。

- `factoryCtx` 和 `ctx` 两者的类型都是 `RuntimeContext`，但对应不同的执行阶段。用两个名字，是为了在同一段代码里区分外层和内层变量，避免都叫 `ctx` 时内层遮蔽外层。

需要阻止某次调用时，监听准入事件：

```ts
import type { RuntimeContext } from 'arsi/contracts';

declare const factoryCtx: RuntimeContext;

factoryCtx.event.on('rsi/before-call', async (event, next) => {
  if (event.bindingId === 'blockedBinding') {
    return { kind: 'reject', reason: 'This binding is disabled.' };
  }
  return next();
});
```

对于 `rsi/before-call`，默认决策为 `{ kind: 'proceed' }`，允许调用时可通过 `metadata` 为回执添加元数据。两个调用准入钩子都支持返回 `{ kind: 'reject', reason }` 拒绝请求，`reason` 必须为非空字符串。

对于 `rsi/before-agent-invoke`，默认决策包含一份独立的请求副本。要调整 Agent 请求，在返回的 `proceed` 决策中提供更新后的 `input`。绑定监听器调用 `await next()` 后，可以检查和修改已完成 Memory 准备的请求。两个钩子返回同名的回执元数据时，Runtime 使用 Agent 请求准备阶段的最终值。下面的监听保留后续监听返回的修改，并为来自 `proposer` 绑定的请求添加审计标记。

```ts
import type { RuntimeContext } from 'arsi/contracts';

declare const factoryCtx: RuntimeContext;

factoryCtx.event.on('rsi/before-agent-invoke', async (event, next) => {
  const decision = await next();
  if (decision.kind === 'reject' || event.callerBindingId !== 'proposer') {
    return decision;
  }
  return {
    ...decision,
    metadata: { ...decision.metadata, requestedBy: 'proposer' },
  };
});
```

## 4. 声明、监听和发布自定义事件

先在插件的事件类型模块中扩展 Cordis `Events`，使用自己的事件命名空间。下面约定发布方使用 `parallel` 等待监听完成：

```ts
import type {} from '@deepseek-ai/cordis';

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** @mode parallel Await observers after a proposal result is ready. */
    'demo/proposal-ready'(event: {
      experimentId: string;
      candidateRef: string;
    }): void | Promise<void>;
  }
}
```

- 该模块要包含在发布方和监听方的 TypeScript 编译范围中。

在 `create(config, factoryCtx)` 中订阅：

```ts
import type { RuntimeContext } from 'arsi/contracts';

declare const factoryCtx: RuntimeContext;

factoryCtx.event.on('demo/proposal-ready', (event) => {
  console.log(event.candidateRef);
});
```

在 `execute(input, ctx)` 中，候选准备好后发布；

```ts
import type { RuntimeContext } from 'arsi/contracts';

declare const ctx: RuntimeContext;
declare const candidateRef: string;

await ctx.event.parallel('demo/proposal-ready', {
  experimentId: ctx.experimentId,
  candidateRef,
});
```

同一实验内已经激活的实例都可以订阅此事件。自定义事件按自身约定选择 `emit`、`parallel`、`serial`、`bail` 或 `waterfall`，并明确参数和返回类型。

## 5. 通过业务调用触发内置事件

**插件调用 Runtime 的服务接口时，Runtime 会自动发布对应的内置事件。**下面是两个独立示例，内置事件会随服务调用自动触发。：

```ts
import type { JsonObject, RuntimeContext } from 'arsi/contracts';

declare const ctx: RuntimeContext;
declare const evaluationInput: JsonObject;
declare const artifactRef: string;
declare const parentCandidateRef: string | null;

// 1. 下面代码调用名为 evaluator 的绑定时，调用前发布 rsi/before-call，保存结果后发布成功、失败等对应事件。
const result = await ctx.invoke('evaluator', evaluationInput);

// 2. 下面代码将文件快照登记为候选，保存存候选后发布 rsi/candidate-recorded。
const candidateRef = await ctx.recordCandidate(artifactRef, parentCandidateRef);
```

## 6. 使用时注意

- **实例激活后才接收事件。**注册插件定义和配置 binding 不会启动监听；例如，较晚创建的插件不会收到实验启动通知。
- **按来源筛选。**监听中发起的业务调用也会产生事件，记得使用 binding 等条件过滤，避免递归触发自身。
- **终态监听只做收尾。**`rsi/experiment-finished` 中可以读取记录、刷新日志、释放本地资源，不能再启动受控业务调用。
- **恢复会重新处理待完成的边界。**执行器在串行边界分发前保存检查点，等所有监听返回后标记完成。若在此期间中断，恢复时可能再次分发同一边界。会写入数据的监听应通过实验、Policy 执行范围、边界类型、步骤路径及迭代序号标识边界。恢复时跳过已完成的边界和已保存事实的通知。
- **订阅由 Runtime 清理。**插件自行持有的文件、连接等资源，仍需由插件的 `dispose()` 释放。
