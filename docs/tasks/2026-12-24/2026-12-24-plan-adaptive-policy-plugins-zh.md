# Adaptive Policy 插件演化实施方案

> **执行说明** · 直接实施时使用 `superpowers:executing-plans`，获准分派实施时使用 `superpowers:subagent-driven-development`。本文交付后保持原文，另行跟踪 `- [ ]` 条目。

**目标**　让 Reflection 在 Policy 运行期间自主新增、修改和替换 Operation 插件。首先证明新绑定插件的返回值实际改变了同一场 WikiSkill 实验的下一次提案。

**架构**　扩展当前 Reflection 草稿和 Revision 的原子激活机制。从零开发、复制修改和导入的代码共用工作区、编译器、制品格式与 Worker 协议。宿主权限归 Runtime 和 Manager 管理。

**技术栈**　TypeScript、esbuild、Node.js IPC、Cordis、JSON Schema、`node:test` 和 pnpm。

**设计依据**　[Adaptive Policy 设计](../../design/2026-12-24/2026-12-24-adaptive-policy-plugin-evolution-zh.md) · [English](2026-12-24-plan-adaptive-policy-plugins.md)

**类型与状态**　实施方案，2026-12-24，基准提交 `ef704ec1`。方案已整理，待评审。尚未开始开发批次或真实实验。以下 18 项决策细化原设计，最后一项将真实实验限定为**只运行 G3**。

## 全局约束

- 使用 Node.js `>=24.22.1 <25`、`pnpm@11.22.0`、严格 TypeScript 和现有 `rsi.recipe/v1`、`rsi.policy/v1` 入口。保留原 Registry 和仓库源码。
- 固定 Application、Reflection、Watchdog 和承担恢复职责的 Agent。在导入业务覆盖前确定受信任的控制绑定。动态业务 Agent 不能接管对自身的修复。
- 分开管理编辑、执行和证据权限。新增绑定共用统一上限，替换已有绑定必须获得目标授权。事实、预算、租约、凭据与激活权归宿主。
- 仅 Worker 加载生成的代码。子进程和 RPC 授权无法隔离宿主文件和网络。验证期间不接入真实业务服务。首版不实现沙箱、强制历史回放、容器执行器或自主安装依赖。
- 默认检查只使用确定性输入。运行状态存入 `.rsi/`，一次性探针放在 `.scratch/`。构建和运行代码不能导入 `examples/`。新实验不得沿用之前实验的授权或预算。

## 重点评审风险

| 风险                                       | 预期行为                                                           | 验证批次 |
| ------------------------------------------ | ------------------------------------------------------------------ | -------- |
| 预览通过后源码又被修改                     | 使构建、测试报告和相关绑定的就绪状态失效。仅激活重新核对过的文件。 | T2、T4   |
| 前向引用最终指向错误契约或高权限目标       | 拒绝整张依赖图，覆盖经内置插件间接调用的情况。                     | T5       |
| 某个请求取消后卡住，其他请求仍能完成       | 停止接单，保留已确认结果，核实未知副作用。                         | T6、T7   |
| 发布成功但确认丢失                         | 恢复唯一已提交的激活记录，不重复训练或扣费。                       | T4、T9   |
| 复制或导入的插件依赖本地路径或携带控制权限 | 执行代码前拒绝。在独立安装环境中验证。                             | T8、T10  |

---

## 里程碑与决策索引

**首个验收点 · T1–T4**　从[设计第 1 节](../../design/2026-12-24/2026-12-24-adaptive-policy-plugin-evolution-zh.md)定义的失败场景开始。可控的 Agent 写出真实 TypeScript。通过真实构建器、Worker、工具调用、编译器和 Manager，在同一实验结束前把测量 M 的诊断送入 `propose`。证据不完整时先修复这条链路。不得硬编码诊断器或在启动时预先注册。

**能力补齐 · T5–T10**　扩展依赖图、特殊服务、并发、源码副本、恢复、导出和观测。**真实验收 · T11**　在本地验收通过并确认实验参数后，只执行 G3 两阶段。

| 轮次 | 已确认的实施决策                                                                | 落地批次 |
| ---- | ------------------------------------------------------------------------------- | -------- |
| 01   | 先验证最小端到端闭环，全程使用正式接口。                                        | T1–T4    |
| 02   | 同一 Reflection 会话中结合普通文件编辑和专用开发工具。                          | T3       |
| 03   | 基于 `OperationDefinition` 和 `PluginContract` 生成标准 TypeScript 插件脚手架。 | T3       |
| 04   | `plugin_bind` 独立于开发过程，由 Runtime 维护草稿注册信息和 `require` 变化。    | T3–T5    |
| 05   | 插件显式声明所需能力，在绑定和每次调用时校验。                                  | T1、T5   |
| 06   | 通过 `config.agentRef` 等字段按契约解析依赖，代码不固化实验绑定名。             | T5       |
| 07   | 草稿允许前向引用，最终激活前不得留有未解析依赖。                                | T5       |
| 08   | 每个绑定版本和数据范围持有独立常驻 Worker，未变化的兼容实例继续复用。           | T4、T7   |
| 09   | 插件声明 `maxInFlight`，Recipe 可降低上限，默认串行执行。                       | T7       |
| 10   | 取消宽限期结束后，限时等待同实例的其他请求，再替换 Worker。                     | T7       |
| 11   | 分离上下文代理、双向 RPC 和传输层，首版实现 Node IPC。                          | T2、T6   |
| 12   | 逐一适配回调与资源类 API，回调函数在本地执行。                                  | T6       |
| 13   | TypeScript 严格检查通过后，用 esbuild 生成 ESM 单入口和 Source Map。            | T2       |
| 14   | 主包携带内置源码快照，外部插件可显式指定源码目录。                              | T8       |
| 15   | 按原相对路径重建最小源码树，按需私有化共享模块。                                | T8       |
| 16   | 自动分析静态依赖，显式补充资源，改动后增量复查。                                | T8       |
| 17   | 先做确定性集成测试，再执行指定开发任务、完全自主演化两阶段验证。                | T4、T11  |
| 18   | 只运行 G3。保留搜索内部的验证与选择，不设实验对照组。                           | T11      |

## 文件职责与执行规则

下文路径均相对仓库根目录。`src/runtime/` 中，`evolution/` 负责授权、工具会话、修订及移植，`loaders/` 解析外部声明，`services/plugin-execution/` 处理构建和进程，`manager/` 管理绑定生命周期和副作用准入。沿用 `watchdog/` 监督故障。公共契约放在 `src/contracts/`。仅由 `src/runtime/builtins.ts` 装配内置插件。

每个批次列出新增文件、修改文件和一份新的专项测试。指南指 `docs/users/guides/` 下的 `<topic>.md` 与 `<topic>_zh.md`，在对应批次同步更新。下列新接口、文件名和示例数值是实施建议，尚未交付。

- 各批次按编写测试、确认失败、实现、验证通过、提交的顺序推进。断言块规定使用该测试自身的夹具应观察到什么。所有命令在仓库根目录运行。缺少依赖属于环境错误，不能作为缺陷复现的证据。
- 每批提交前检查差异和指南，只暂存本批文件，执行 `git diff --cached --check`、`pnpm check`，退出码均须为 0。标明独立消费验证的批次还须运行 `pnpm check:package`。按列出的标题提交并按仓库要求推送到当前 PR 分支。无法运行的检查需记录具体原因。
- 首个场景使用真实 `policy.wikiskill`、确定性 Evaluator、脚本化 Agent 后端和临时目录。参考 [Manager 测试夹具](../../../tests/helpers/manager-fixture.ts)和[现有 Reflection 用例](../../../tests/unit/reflection-strategy.test.ts)。T4 验收只替换外部依赖，不能另写解释器或用模拟的激活器。

## A · 让第一个生成的 Operation 在当前轮生效

### 跨批次共享的数据

| 数据               | 负责批次与必要字段                                                                                                          | 失效或拒绝条件                                                         |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `PluginGrants`     | T1 按范围锁定编辑方式、证据视图、服务、下游别名、限额与依赖策略。                                                           | 缺少授权时拒绝操作。插件无法自行扩大授权。                             |
| `DraftSnapshot`    | T3 持有 `draftId`、父修订、下一执行边界和文件树摘要。`BindingChange` 记录意图、别名、预期原身份、工作区、实现、契约与配置。 | 源码、测试、资源或依赖变化后，相关校验失效。父版本过期时重新建立草稿。 |
| `PluginArtifact`   | T2 管理源码与构建身份。记录插件逻辑 ID、契约 ID 与 Schema 摘要、配置 Schema、能力、并发、入口、依赖锁和内容摘要。           | 绑定只能按摘要复用制品。制品不携带实验授权和调用状态。                 |
| `PreparedRevision` | T4 将已校验的 Policy 及接续信息关联到完整绑定表、制品摘要和可释放的预备实例。仅持久化数据进入激活记录。                     | 发布时条件不符则释放预备实例。不能用进程 ID 识别持久版本。             |
| `WorkerCall`       | T4 用宿主分配的调用 ID 关联修订、绑定、尝试、输入、期限和授权范围。T6 关联子请求，T7 负责调度。                             | 调用结束后撤销句柄。取消后迟到的结果不得发布新的副作用。               |

批次间按职责依次交付。T2 可以独立校验一棵源码树。T3 可以生成尚未发布的草稿。T4 首次接入正式派发。T5–T10 在这条路径上扩展能力。

### T1 · 分开锁定编辑权限与执行权限

- **新增**　`src/contracts/plugin-evolution.ts`、`src/runtime/evolution/plugin-grants.ts`、`tests/helpers/adaptive-wikiskill.ts`
- **修改**　`src/contracts/operation.ts`、`src/contracts/recipe.ts`、`src/contracts/runtime-evolution.ts`、`src/contracts/index.ts`、`src/runtime/loaders/recipe.ts`、`src/runtime/evolution/validation.ts`、`src/runtime/evolution/schema.ts`、`src/runtime/manager/definition-lock.ts`、`scripts/check-package.mjs`
- **测试**　`tests/unit/adaptive-grants.test.ts`
- **指南**　[configuration](../../users/guides/configuration_zh.md)、[reflection](../../users/guides/reflection_zh.md)、[writing-plugins](../../users/guides/writing-plugins_zh.md)

**接口**　给 `OperationDefinition` 增加可选的 `capabilities` 和 `concurrency`。`resolvePluginGrants(input: GrantInput): PluginGrants` 接收已校验的 `pluginRuntime`、Reflection 目标和初始绑定，返回不可变的分目标权限上限与编辑方式。

- [ ] 编写 `locks execution and editing independently`，断言以下结果。

```ts
assert.deepEqual(legacy.pluginEdits, []);
assert.equal(importOnly.canExecute, true);
assert.deepEqual(importOnly.pluginEdits, []);
assert.equal(denied.workerStarts, 0);
assert.match(denied.reason, /pluginRuntime/);
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-grants.test.ts`，确认失败原因。加载器尚不能解析新授权字段。
- [ ] 搭建单轮 WikiSkill 夹具，划分互斥的合成数据集，注入一条带唯一表头缺失标记的训练失败及脚本化 Agent 对话。先验证原流程。T4 再断言新增步骤。
- [ ] 分别解析设计第 4 节的两个文件。缺少 `pluginRuntime` 时不允许动态执行。缺少 `targets.plugins` 时即便 `reflection: true` 也不能改代码。新增依赖及其消费方要求 `create` 和 `targets.policy`。State、触发器、凭据与资源仍单独受控。
- [ ] 校验非负的 `maxAddedBindings` 和 `maxRepairAttempts`（修复次数默认零）、正整数 `workerTimeoutSeconds` 及精确 npm 版本。构建前按生效新增绑定名去重计数，包含导入项。拒绝未知服务、重复操作、排除规则冲突和受保护别名。
- [ ] 应用覆盖前固定控制实现。定义锁记录解析后的授权与构建输入，排除密钥。验证权限变化会阻止续跑、旧 Recipe 仍可加载，以及独立安装后 `arsi/contracts` 可提供新类型。
- [ ] 重跑专项命令和 `pnpm check:package`，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Lock dynamic plugin grants independently of Reflection edits`。

### T2 · 构建、测试并封存单个 TypeScript Operation

- **新增**　`src/runtime/services/plugin-execution/build.ts`、`src/runtime/services/plugin-execution/executor.ts`、`src/runtime/services/plugin-execution/ipc.ts`、`src/runtime/services/plugin-execution/worker.ts`、`src/runtime/services/plugin-execution/proxy.ts`
- **修改**　`package.json`、`pnpm-lock.yaml`、`scripts/check-package.mjs`
- **测试**　`tests/unit/adaptive-plugin-build.test.ts`
- **指南**　[writing-plugins](../../users/guides/writing-plugins_zh.md)

**接口**　`buildPlugin(input: BuildInput, signal: AbortSignal): Promise<BuildResult>` 接收捕获的文件、工具链与授权。`PluginExecutor.prepare(artifact: PluginArtifact, scope: WorkerScope, signal: AbortSignal): Promise<PluginWorker>` 管理启动。返回句柄提供 `execute(call: WorkerCall): Promise<JsonValue>` 和 `dispose(): Promise<void>`。

- [ ] 编写 `seals only the tested input and loads outside the host`，断言以下结果。

```ts
assert.notEqual(loaded.pid, process.pid);
assert.equal(loaded.digest, sealed.digest);
assert.notEqual(edited.inputDigest, preview.inputDigest);
assert.equal(edited.canActivate, false);
assert.equal(typeError.workerStarts, 0);
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-plugin-build.test.ts`，确认失败原因。还无法让独立 Worker 加载封存的构建。
- [ ] 用 `pnpm add --save-prod --save-exact typescript@5.9.3 esbuild@0.28.2 @types/node@24.10.1` 声明运行依赖。每个包只保留一项声明。用独立消费项目验证仅安装生产依赖时的类型解析与执行。
- [ ] 在 `build.ts` 编译前拒绝越界路径、链接和未解析导入。先支持本地文件和公开契约。构建身份覆盖源码、测试、资源、依赖锁、平台、Node、TypeScript、esbuild、Worker API 和参数。先用 TypeScript Program 严格检查且不输出代码，再生成 Node ESM 的 `dist/plugin.mjs` 和 `dist/plugin.mjs.map`。限制诊断长度并映射回源码。
- [ ] 用 `child_process.fork`、最小环境、独立工作目录和 IPC 启动进程。将带版本的请求关联与传输解耦。由一次性 Worker 提取定义、加载、创建、执行样例测试并释放。宿主校验 JSON Schema、握手、样例输入输出和非法响应。此阶段只提供模拟的 `readEvidence`。
- [ ] 按摘要封存测试使用的源码、测试、`plugin.json`、`dependencies.lock` 和产物。诊断与授权单独存储。重核最终捕获的内容，使旧报告失效并拒绝篡改。覆盖测试失败、超时、启动取消及进程清理。宿主不得导入生成的定义。
- [ ] 重跑专项命令和 `pnpm check:package`，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Build and validate sealed TypeScript plugins in child processes`。

### T3 · 在同一 Reflection 工作区提供七个工具

- **新增**　`src/runtime/evolution/plugin-tools.ts`
- **修改**　`src/contracts/plugin-types/agent.ts`、`src/contracts/runtime/services.ts`、`src/plugins/shared/agent-editing/index.ts`、`src/runtime/services/agent-execution/execute-round.ts`、`src/runtime/services/agent-execution/edit-snapshot.ts`、`src/runtime/evolution/reflection.ts`、`src/runtime/evolution/strategy.ts`、`src/plugins/reflection-agent/service.ts`、`src/plugins/reflection-agent/prompt.md`
- **测试**　`tests/unit/adaptive-plugin-tools.test.ts`
- **指南**　[reflection](../../users/guides/reflection_zh.md)、[writing-plugins](../../users/guides/writing-plugins_zh.md)

**接口**　新增 `runPluginTool(request: PluginToolRequest, snapshot: DraftSnapshot, signal: AbortSignal): Promise<PluginToolResult>`。用工具名区分请求类型，返回诊断和结果快照身份。仅脚手架和绑定工具可返回宿主生成的编辑。

- [ ] 编写 `keeps development independent of binding and live state`，断言以下结果。

```ts
assert.deepEqual(scaffold.bindingNames, []);
assert.equal(bound.require.analyzer.contract, 'contract.failure-analysis');
assert.deepEqual(repeated.changes, bound.changes);
assert.equal(stale.applied, false);
assert.equal(active.revision, parent.revision);
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-plugin-tools.test.ts`，确认失败原因。编辑会话中还没有创建脚手架和绑定的操作。
- [ ] 保留 `inspectFiles` 的只读语义。Agent 交付接口和回合执行器透传校验后的工具参数。按权限开放新处理器。写操作核对 `draftId` 和当前树摘要，再将宿主校验后的补丁一次性写入同一会话。取消或并发编辑冲突时保留原树。
- [ ] 用 `plugin_inspect` 查看定义、依赖和可用源码。`plugin_scaffold({id, contract})` 在 `plugins/<workspace>/` 下创建类型声明、`schema.ts`、`service.ts`、`index.ts` 和测试模板。仅新增契约时生成 `contract.ts`。Reflection 用已有文件工具自主完成实现和测试。
- [ ] `plugin_build`、`plugin_test` 和 `plugin_validate` 针对同一快照摘要运行。分别报告类型错误、失败用例、加载结果和能力缺口。预览通过不触发发布。验证 Reflection 能在同一会话中修复有误的实现。
- [ ] 由 `plugin_bind({binding, plugin, config})` 根据源码来源和父版本身份判定新增、修改或替换并核实授权。在宿主管理的 `plugins/changes.json` 中每个绑定仅保留一项，派生 `require`。重复请求保持幂等。消费步骤由 Reflection 编辑。拒绝直接修改注册元数据。
- [ ] 扩展 `policy_validate`、`policy_inspect` 和 `policy_diff`，显示生效依赖和诊断。关闭插件工具时保持普通 Reflection 行为。验证开发期间源码可以暂不绑定，未绑定的源码不会自动激活。
- [ ] 重跑专项命令，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Add draft-scoped plugin development and binding tools to Reflection`。

### T4 · 一次激活整份 Revision，证明当轮实际使用

- **新增**　`src/runtime/evolution/plugin-revision.ts`
- **修改**　`src/runtime/registry/index.ts`、`src/runtime/policy/policy.ts`、`src/runtime/policy/continuation.ts`、`src/runtime/evolution/strategy.ts`、`src/runtime/evolution/reflection.ts`、`src/runtime/evolution/records.ts`、`src/runtime/manager/activation.ts`、`src/runtime/manager/instances.ts`、`src/runtime/manager/calls.ts`、`tests/helpers/adaptive-wikiskill.ts`、`src/runtime/manager/index.ts`、`src/runtime/services/plugin-execution/proxy.ts`、`src/runtime/services/plugin-execution/ipc.ts`
- **测试**　`tests/unit/adaptive-wikiskill.test.ts`
- **指南**　[writing-policies](../../users/guides/writing-policies_zh.md)、[reflection](../../users/guides/reflection_zh.md)

**接口**　`preparePluginRevision(draft: DraftSnapshot, parent: RevisionView, signal: AbortSignal): Promise<PreparedRevision>` 解析已封存制品和生效契约。发布成功时由激活逻辑接管预备实例，失败时释放。基础注册表保持不变。

- [ ] 编写 `uses a generated analyzer in the unfinished WikiSkill round`，断言以下结果。

```ts
assert.deepEqual(trace.steps, ['train', 'diagnose', 'propose', 'validate']);
assert.deepEqual(trace.revisions, ['R0', 'R1', 'R1', 'R1']);
assert.equal(trace.loadedDigest, trace.sealedDigest);
assert.equal(trace.diagnoseInput.measurementRef, trace.trainRef);
assert.equal(trace.proposerInput.goal, trace.diagnoseOutput.goal);
assert.ok(trace.proposerPrompt.includes(trace.trainingMarker));
assert.equal(trace.trainingDebits, 1);
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-wikiskill.test.ts`，确认失败原因。当前 Policy 固定使用原有依赖，无法派发新绑定。
- [ ] 筛选首轮搜索的四次指定调用，把真实修订 ID 标记为 R0/R1。T1 的 Agent 只能看到训练证据。它必须经 T3 编写并测试 `failure.analyzer`、新增 `contract.failure-analysis`、绑定 `analyzer`。让提案实际发生变更以触发验证。唯一标记由评测夹具生成，不写入脚本或插件。
- [ ] 对已授权草稿解除 `Policy.withBody` 固定依赖的限制。使用修订级注册视图编译完整定义。保留 Policy 公开接口和已完成工作。首条执行路径将 `readEvidence([measurementRef])` 代理到 Manager，限定在获准的训练范围内。要求依赖已解析，拒绝来源不明的输入。尚无适配器的操作直接拒绝。
- [ ] 在 `before-step: propose` 边界先运行到期的 Memory。在待执行侧插入 `diagnose`，用 `steps.train.output.measurementRef` 作为输入，将 `steps.diagnose.output.goal` 交给原 Proposer。夹具要求保留原目标，返回非空且不超过 2,000 字符的目标。另测证据不足场景。
- [ ] 复核捕获内容、授权、接续和父版本。按新增绑定版本和数据范围准备串行常驻 Worker。持久化不可变制品和完整 Revision，包含流程、绑定、契约、State、触发器、资源和接续位置。对预期父版本只发布一条激活记录。执行帧与绑定依据同一记录推进。旧调用保持原版本。获准新增的 State 字段只初始化一次，新触发器从下一边界生效。验证回滚保留已提交的 State 值。
- [ ] 拒绝父版本过期、测试后文件变化、已完成步骤越界和发布前取消。活动状态不变且无进程泄漏。语义未变时不生成激活。模拟发布后确认丢失，重启后先读回同一激活记录再派发。核对训练回执和扣费均只有一次。
- [ ] 重跑专项命令，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Activate dynamic bindings and pending Policy steps atomically`。

## B · 解析 Operation 依赖并管理执行风险

通过 T4 需要同一实验的四项独立证据。核对封存制品的写入回执、Worker 加载时的摘要、派发给新增绑定且被接收的输入，以及随后 Proposer 实际收到的诊断内容。更换标记再测一次，排除固定返回值。另测尚未发布的绑定无法调用。通过后再扩展服务范围。

### T5 · 解析前向引用，逐条检查依赖授权

- **新增**　`src/runtime/evolution/plugin-bindings.ts`
- **修改**　`src/runtime/loaders/binding.ts`、`src/runtime/evolution/plugin-tools.ts`、`src/runtime/evolution/plugin-revision.ts`、`src/runtime/evolution/evidence.ts`、`src/runtime/manager/calls.ts`、`src/runtime/manager/invoke-agent.ts`、`src/runtime/manager/instances.ts`
- **测试**　`tests/unit/adaptive-plugin-bindings.test.ts`
- **指南**　[configuration](../../users/guides/configuration_zh.md)、[writing-plugins](../../users/guides/writing-plugins_zh.md)

**接口**　`resolvePluginBindings(changes: BindingChange[], parent: RevisionView, grants: PluginGrants, phase: "draft" | "final"): BindingGraph`。节点记录契约摘要、实现、规范化配置、生效授权和 `pending` 或 `ready` 状态。最终解析仅可返回全部就绪的图。

- [ ] 编写 `rechecks dependents and rejects indirect privilege expansion`，断言以下结果。

```ts
assert.equal(first.analyzer.status, 'pending');
assert.equal(resolved.analyzer.status, 'ready');
assert.deepEqual(wrongContract.activations, []);
assert.equal(viaBuiltin.agentCalls, 0);
assert.equal(heldOut.evidenceReads, 0);
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-plugin-bindings.test.ts`，确认失败原因。当前尚不能在补齐绑定后重检依赖方。
- [ ] 要求生成的定义显式列出 `capabilities.services` 和 `capabilities.bindings`。对 `{agentRef: 'contract.agent'}` 从校验后的 `config.agentRef` 取别名。核实契约 ID 与输入输出 Schema 摘要，校验实现的 `configSchema` 和已有 `binding_schema`。调用 Agent 时要求服务声明和授权均含 `invokeAgent`，且 `invoke` 包含解析后的别名。测试被引用 Agent 改名。
- [ ] 仅允许尚未出现的依赖保持 pending。每次绑定后重新计算依赖方。对已知类型冲突、禁止目标和环立即报错。`policy_validate` 和发布时拒绝未解析依赖、闲置新增项、身份冲突与无消费方的新增别名。计入间接消费方。`memory` 保持为 `require` 之外的专用目标。
- [ ] `modify` 要求匹配当前源码、逻辑 ID 和契约。`replace` 保留别名和契约，要求目标授权。分别测试从零实现的合法替换与改变输出 Schema 的非法替换。禁止间接改写受信任控制 Agent。
- [ ] 每层派发取调用方、被调用方、数据范围与 Recipe 权限的交集。用 `invoke` 限制下游别名，用服务授权限制具体操作。内置插件适用相同限制。拒绝递归、伪造测量引用，以及通过 Policy 输入或嵌套 Proposer 调用传入的未知来源或留出集证据。
- [ ] 重跑专项命令，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Resolve staged plugin dependencies and enforce transitive grants`。

### T6 · 适配受限 Runtime 服务与回调生命周期

- **新增**　`src/runtime/services/plugin-execution/rpc.ts`、`src/runtime/services/plugin-execution/leases.ts`
- **修改**　`src/runtime/services/plugin-execution/proxy.ts`、`src/runtime/services/plugin-execution/ipc.ts`、`src/runtime/services/plugin-execution/worker.ts`、`src/runtime/manager/index.ts`、`src/runtime/manager/invoke-agent.ts`、`src/runtime/manager/calls.ts`、`src/runtime/manager/delivery.ts`、`src/runtime/evolution/memory.ts`
- **测试**　`tests/unit/adaptive-plugin-rpc.test.ts`
- **指南**　[writing-plugins](../../users/guides/writing-plugins_zh.md)

**接口**　`PluginTransport.send(message: RpcMessage): Promise<void>` 和接收消息流传递带版本的 JSON。`servePluginRequest(scope: CallScope, request: ServiceRequest): Promise<JsonValue>` 以宿主记录的父调用为准。保留公开的 `RuntimeContext.withInstance<T>` 签名。

- [ ] 编写 `reclaims leases on cancellation and rejects a replayed service write`，断言以下结果。

```ts
assert.equal(crash.activeLeases, 0);
assert.equal(cancelled.releaseCount, 1);
assert.equal(replay.commits, 1);
assert.equal(forged.admitted, false);
assert.equal(sibling.result, 'completed');
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-plugin-rpc.test.ts`，确认失败原因。Worker 尚无作用域受限的租约适配器。
- [ ] 分离 `RuntimeContext` 代理、双向 RPC 和 Node IPC。关联会话、请求、调用、尝试与响应类型。协议支持加载、创建、执行、服务请求、取消和释放。拒绝过期会话、格式错误的响应、跨实验句柄和无对应请求的结果。限制消息大小、未完成请求数与日志量。日志不走协议通道。
- [ ] 通过 T5 检查后直接代理 `readEvidence` 等 JSON 操作。对 `withInstance(candidateRef, capability, use)` 先获取实例，在 Worker 本地调用 `use`，在 `finally` 中释放。宿主持有真实租约，去重释放并在进程死亡时回收。Agent 工具、回调、资源捕获和交付校验保留原职责。无法适配时指出 API 名并拒绝。
- [ ] 候选提案经 Application 校验和提交。宿主确认 Evaluator 测量、检查 Selector 引用、发布 Memory 并校验业务 Agent 交付。仅发放目标对象句柄。不传递原始事实存储、无限制制品读取器、函数或凭据。
- [ ] 派发前持久化副作用身份。覆盖重复写入、获取期间取消、调用结束后迟到响应和派发后崩溃。复用已确认结果，对未确认写入标记未知。嵌套调用沿用原预算。
- [ ] 重跑专项命令，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Proxy scoped plugin services and reclaim remote leases`。

### T7 · 限制并发，回收卡住的 Worker

- **新增**　`src/runtime/services/plugin-execution/worker-lifecycle.ts`
- **修改**　`src/contracts/plugin-evolution.ts`、`src/runtime/manager/instances.ts`、`src/runtime/manager/calls.ts`、`src/runtime/manager/cleanup.ts`、`src/runtime/services/plugin-execution/executor.ts`、`src/runtime/services/plugin-execution/rpc.ts`
- **测试**　`tests/unit/adaptive-worker-lifecycle.test.ts`
- **指南**　[configuration](../../users/guides/configuration_zh.md)、[writing-plugins](../../users/guides/writing-plugins_zh.md)

**接口**　`schedule(call: WorkerCall, signal: AbortSignal): Promise<JsonValue>` 使用宿主队列。`drain(reason: string, deadline: number): Promise<void>` 停止接单。会话标识绑定版本，每个获准调用另行固定 Revision 和尝试编号。

- [ ] 编写 `drains healthy siblings before starting a replacement`，断言以下结果。

```ts
assert.equal(serial.peak, 1);
assert.equal(capped.peak, 2);
assert.deepEqual(events, [
  'cancel:A',
  'finish:B',
  'stop:old',
  'start:new',
  'run:C',
]);
assert.equal(lateReply.accepted, false);
assert.equal(cleanup.openHandles, 0);
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-worker-lifecycle.test.ts`，确认失败原因。串行实例无法同时接收两个请求。
- [ ] 按实验、绑定、制品、规范化配置、生效权限、已解析依赖与数据范围标识常驻实例。无关修订可复用。任一身份字段变化时准备独立实例。测试两个实验使用相同别名。从可信任务 ID 推导划分，隔离可写目录、会话与句柄。要求隔离时拒绝未知或混合划分。
- [ ] 并发上限取 `min(definition.concurrency?.maxInFlight ?? 1, recipeCap)`。`recipeCap` 来自 `pluginRuntime.added.maxInFlight` 或 `pluginRuntime.bindings.<name>.maxInFlight`，未指定时只看插件声明。仅接收正整数。测试声明四个、上限两个。宿主排队，为每次请求分配独立 ID、上下文、回执、取消信号和最早有效期限。派发前移除已取消请求。
- [ ] 实施 `starting → ready → draining → stopped` 和独立崩溃路径。仅向 A 及其子调用发取消信号。若 A 在宽限期内无响应，停止接单，限时等待 B 完成，终止并确认旧进程退出后再由新进程执行 C。正常响应取消时保留可用实例。
- [ ] 用显式同步点测试其他调用正常完成和等待超时。保留已确认回执，未知副作用交给 T9 处理。覆盖启动中释放和关闭中取消。清理监听器、定时器、目录和租约。实验调度并发单独控制。
- [ ] 重跑专项命令，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Enforce per-binding concurrency and bounded Worker draining`。

## C · 修改既有实现、恢复故障与跨实验复用

### T8 · 生成匹配的源码快照，编辑私有副本

- **新增**　`src/runtime/loaders/plugin-sources.ts`、`src/runtime/services/plugin-execution/dependencies.ts`、`src/shared/excerpt.ts`、`src/shared/artifact-entries.ts`
- **修改**　`scripts/build.mjs`、`scripts/check-package.mjs`、`scripts/check-architecture.mjs`、`src/contracts/plugin-evolution.ts`、`src/runtime/loaders/plugins.ts`、`src/runtime/services/plugin-execution/build.ts`、`src/runtime/evolution/plugin-tools.ts`、`src/plugins/proposer-agent/execution-context.ts`、`src/plugins/shared/agent-editing/project.ts`、`src/runtime/services/facts/evidence-packets.ts`、`src/runtime/storage/index.ts`、`src/runtime/evolution/memory.ts`、`src/runtime/evolution/candidate-evidence.ts`
- **测试**　`tests/unit/adaptive-plugin-sources.test.ts`
- **指南**　[configuration](../../users/guides/configuration_zh.md)、[writing-plugins](../../users/guides/writing-plugins_zh.md)

**接口**　`resolvePluginSource(id: string, implementationDigest: string): PluginSourceSnapshot` 返回已核实的相对文件树、入口、资源和来源。`collectDependencies(snapshot: PluginSourceSnapshot, changed: string[]): DependencyLock` 为复制和空白项目生成 T2 的构建输入。

- [ ] 编写 `modifies only the copied proposer and rejects stale source identity`，断言以下结果。

```ts
assert.equal(copy.pluginId, original.pluginId);
assert.notEqual(copy.artifactDigest, original.artifactDigest);
assert.equal(copy.contractDigest, original.contractDigest);
assert.deepEqual(after.sharedDigests, before.sharedDigests);
assert.equal(staleSource.workerStarts, 0);
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-plugin-sources.test.ts`，确认失败原因。安装包缺少可编辑的源码快照。
- [ ] 将 Runtime 中的纯辅助逻辑 `excerpt` 和 `excludedArtifactEntries` 提取到共享文件，迁移调用方，移除对应两项架构例外。不得因这两个导入打包存储、Manager 或控制逻辑。
- [ ] 主包在 `dist/plugin-sources/` 下携带可演化的内置源码快照和清单。外部插件可通过相对 Recipe 的 `pluginRuntime.sourceDirectories` 显式提供源码。核实注册 ID、实现摘要与源码树身份。无匹配或匹配不唯一时拒绝 `modify`，独立获批的 `replace` 仍可用。
- [ ] 用 TypeScript 解析导入、类型依赖、再导出和字面量动态导入。对提示词、JSON、YAML 和计算路径补充资源声明。拒绝范围不明的导入和未声明资源。保留原目录相对关系，契约与共享代码保持只读。可将指定辅助模块私有化到 `internal/`，仅改写本工作区引用。
- [ ] 编辑后增量检查变动导入及受影响的依赖方。封存前重算完整依赖闭包。仅解析预先授权的精确包版本，锁定传递版本和完整性。使用按依赖锁和平台准备的独立 pnpm 存储。缺少依赖时拒绝，不自行下载、执行生命周期脚本或修改仓库。
- [ ] 在独立消费项目中复制并修改 `proposer.agent`，执行改动过的辅助模块，再从零实现并经 T2 替换。两次变更都须在对应绑定版本下实际调用。验证替换后实现 ID 变化、契约不变，Memory、Reflection 和仓库源码未受影响。覆盖资源缺失、链接越界、未授权 npm 导入和外部目录版本过期。
- [ ] 重跑专项命令和 `pnpm check:package`，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Package verified plugin sources and preserve private dependency trees`。

### T9 · 诊断、修复并继续原失败调用

- **新增**　`src/runtime/evolution/plugin-repair.ts`
- **修改**　`src/plugins/watchdog-agent/schema.ts`、`src/plugins/watchdog-agent/service.ts`、`src/plugins/watchdog-agent/skills/experiment-recovery/SKILL.md`、`src/runtime/watchdog/supervisor.ts`、`src/runtime/watchdog/worker.ts`、`src/runtime/watchdog/records.ts`、`src/runtime/watchdog/recovery.ts`、`src/runtime/evolution/runner.ts`、`src/runtime/manager/retry.ts`、`src/runtime/manager/activation.ts`、`src/runtime/policy/checkpoint.ts`
- **测试**　`tests/unit/adaptive-plugin-repair.test.ts`
- **指南**　[watchdog](../../users/guides/watchdog_zh.md)、[reflection](../../users/guides/reflection_zh.md)

**接口**　扩展 Watchdog 决策 `request-repair`。`repairPlugin(request: RepairRequest, signal: AbortSignal): Promise<RepairOutcome>` 关联故障、修订、绑定、步骤路径、调用、尝试和过滤后的证据。结果为已修复、已回滚或阻塞。激活权归 Runtime。

- [ ] 编写 `repairs one invocation without losing confirmed work or replaying unknown writes`，断言以下结果。

```ts
assert.notEqual(repaired.attemptId, failed.attemptId);
assert.equal(repaired.inputDigest, failed.inputDigest);
assert.equal(afterRestart.repairCount, 1);
assert.equal(unknown.dispatchCount, 1);
assert.equal(partialForeach.replayedItems, 0);
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-plugin-repair.test.ts`，确认失败原因。Watchdog 决策 Schema 尚不接受修复请求。
- [ ] 根据回执区分基础设施错误、可复现缺陷和外部结果未知。确认可重试的临时故障只走现有重试路径。未知结果先核实，证据不足时阻塞。低奖励本身只作为训练反馈。
- [ ] 仅在 `repair` 模式、Reflection 已启用且仍有额度时，先持久化故障并递增计数，再触发限次 Reflection 编辑。固定受信任 Agent 并过滤证据。只允许修改出错实现或获准配置。禁止删除步骤、改变输入、更换契约和递归修改恢复机制。验证关闭、基础和耗尽额度三种情况。
- [ ] 在下一次常规触发前复用 T2–T5 的检查和激活流程。持久化结果修订，发起关联原调用的新尝试并保留原用量。仅在请求和权限范围都匹配时复用已成功的子调用。注入发布前、发布后但内存尚未切换时的崩溃，核对无重复扣费。
- [ ] 额度耗尽后，将最近且兼容的已提交祖先作为新 Revision 激活，保留已提交状态和待完成义务。不安全时说明原因并阻塞。部分完成的 `foreach` 继续按原修订完成剩余项，到串行边界才切换。必需项无法完成时阻塞，不重放其他项。
- [ ] 重跑专项命令，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Recover failed plugin calls through bounded Reflection repairs`。

### T10 · 统一两种导出形式，展示实际使用证据

- **新增**　`src/runtime/evolution/portable-plugin.ts`
- **修改**　`src/contracts/recipe.ts`、`src/contracts/observation.ts`、`src/runtime/evolution/portable.ts`、`src/runtime/loaders/strategy.ts`、`src/runtime/loaders/recipe.ts`、`src/runtime/manager/index.ts`、`src/runtime/services/revision-observation.ts`、`src/entries/cli/commands.ts`、`src/entries/web/evolution.ts`、`web/features/experiments/evolution.tsx`、`scripts/check-package.mjs`
- **测试**　`tests/unit/adaptive-plugin-portability.test.ts`
- **指南**　[reflection](../../users/guides/reflection_zh.md)、[runtime-events](../../users/guides/runtime-events_zh.md)、[configuration](../../users/guides/configuration_zh.md)

**接口**　`exportPlugin(revisionId: string, binding: string, directory: string): Promise<void>` 与整份策略导出共用目录写入器。`loadPluginPackage(directory: string, grants: PluginGrants): Promise<PluginArtifact>` 在新实验中重新授权和构建。

- [ ] 编写 `reauthorizes portable code without importing source-run state`，断言以下结果。

```ts
assert.equal(strategy.pluginCopies, 1);
assert.equal(single.contractDigest, exported.contractDigest);
assert.deepEqual(imported.previousReceipts, []);
assert.equal(untrusted.workerStarts, 0);
assert.equal(loadedOnly.observedUse, 'unknown');
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-plugin-portability.test.ts`，确认失败原因。现有导出器无法在全新安装中恢复生成的实现。
- [ ] 保留纯数据导出的 `rsi.strategy/v1`。含代码的策略使用显式新版本。按摘要在 `plugins/<digest>/` 中去重收集全部传递依赖。携带已校验元数据、相对源码、资源、测试和依赖锁。排除密钥、原授权、证据、宿主路径、Memory 历史、检查点和用量。只写回资源的操作遇到代码变更时拒绝。
- [ ] 给 `arsi reflection export <revisionID> --to <directory>` 增加可选 `--binding <alias>`，单独导出已提交绑定。`bindings.<name>.package` 与 `plugin` 互斥。单插件包必须满足既有依赖，不能自行注入步骤。`policy.revision` 与 `policy.package` 使用一致的校验。
- [ ] 加载代码前核对路径、摘要、声明、目标权限、依赖可用性与受信任恢复 Agent。先解析契约再编译 Policy。经 T2 和 T8 重建。新实验从声明初始化 State，进一步编辑需要独立授权。原实验续跑固定原可执行身份，重建结果不可核验时阻塞。
- [ ] 在无法访问原仓库的独立安装环境中验证两种导出和导入。拒绝篡改、失效路径、缺少授权及替换唯一受信任控制 Agent。通过现有 CLI 与 Dashboard 查询展示提议、构建、激活、加载、调用、实际消费、用量和修复或回滚事件。脱敏载荷，未知用量与零分开。
- [ ] 重跑专项命令和 `pnpm check:package`，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Export reusable plugins and expose Revision usage evidence`。

## D · 用 WorkBuddy Office 验收 G3

T11 先交付离线报告测试和显式启动的实验入口。提交本批代码无需模型凭据。随后才进行两阶段真实验收。`pnpm check` 不触发真实实验。

### T11 · 准备一套 G3 协议和两个真实阶段

- **新增**　`tests/integration/adaptive-office.test.ts`、`tests/helpers/adaptive-office-report.ts`
- **测试**　`tests/unit/adaptive-office-report.test.ts`
- **指南**　[running-experiments](../../users/guides/running-experiments_zh.md)

**接口**　`summarizeG3(protocol: OfficeProtocol, receipts: readonly RunReceipt[]): G3Report` 消费公开观测记录，关联实验、修订、绑定、制品、步骤路径、尝试及下游回执。报告分别判定开发结果、实际使用和实测任务表现。

- [ ] 编写 `reports only G3 and separates activation from observed use`，断言以下结果。

```ts
assert.deepEqual(report.groups, ['G3']);
assert.equal(loadOnly.observedUse, 'unknown');
assert.equal(autonomousNoEdit.pluginChanges, 0);
assert.equal(skippedValidation.protocolMatched, false);
assert.equal(missingUsage.knownTokens, null);
```

- [ ] 运行 `node --import tsx --test tests/unit/adaptive-office-report.test.ts`，确认失败原因。尚无 G3 报告逻辑区分只有加载事件的轨迹。
- [ ] 构造已激活但无后续调用、完整证据链、自主选择不改、用量未知和任务清单被改动的样例。得分变化不能代替插件使用证据。根据外部冻结协议检查评测与选择回执是否缺失或变更。
- [ ] 集成入口要求显式传入实验清单。核对不同实验 ID、原始 Bundle 摘要、互斥的 Office 任务划分、评测与选择规则、模型、预算、期限及插件权限。缺失字段时在发出请求前失败。原始证据存入 `.rsi/`，输出脱敏报告。
- [ ] 使用现有[原始 Office Bundle](../../../examples/harness/dsh-gepa/baseline/bundle.yaml)和 [WikiSkill Policy](../../../src/policies/wikiskill/policy.yaml)。构造专用 Office Recipe。不得沿用 WikiSkill 示例的 TerminalBench 任务或 GEPA 仅编辑提示词的目标。分开记录 `plugins/office-base/skills/` 下的 Candidate Skill 路径与优化器源码、绑定变更。
- [ ] 重跑专项命令，所有用例均须通过。
- [ ] 通过批次检查后提交 `[feature] Add explicit G3 Office acceptance runs and evidence reports`。

### T11 后的真实验收

**仅执行 G3**　原始 DSH Office Bundle、WorkBuddy Office、`policy.wikiskill`，开启 Wiki Memory、Reflection、Policy 演化、State 演化、插件演化和自主修复。`watchdog.mode` 设为 `repair`，指定大于零的修复次数上限。在可编辑草稿之外固定受信任恢复路径、任务划分、评测器、评分和选择规则。优化与修复证据仅限训练视图，排除验证和测试结果。不安排 G0、G1、G2、额外原版实验或 A/B 分组。保留 WikiSkill 搜索内部的初始评测、候选验证和选择。

| 阶段                   | 给 Reflection 的输入                                                                                                                                          | 宣称成功所需的证据                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 本地前置验证           | 运行 T1–T10 的确定性用例，以 T4 作为参考轨迹                                                                                                                  | 核实真实编译器、IPC、Manager、Worker 输出、故障注入与独立安装。不调用真实模型。                                                       |
| G3 第一阶段 · 指定任务 | 要求真实模型开发失败分析插件并接入 `propose` 前的流程。不提供源码或成品契约。                                                                                 | Reflection 自行设计、构建、测试，单次激活改变剩余流程。用同一场未完成实验的回执核对 T4 四项证据和实际提案。                           |
| G3 第二阶段 · 完全自主 | 从相同的原始 Bundle 独立启动，使用全新的 State、Memory 和修订记录。只提供目标、获准历史、工具和权限。不指定插件名称、示例或强制修改要求，不带入第一阶段产物。 | 如实记录自主决策、新增、修改、替换的插件、流程与 State 变化以及后续使用。允许自主选择不改。只有下游证据完整时才认定发生自主插件使用。 |

- [ ] 调用模型前确认本次具体版本、任务 ID 与数量、评分规则、轮次、并发、预算、期限和授权。两阶段使用独立实验 ID 和相同的冻结评测协议。不继承旧实验额度。实验清单不入库。
- [ ] 先运行一次 `pnpm build`，将 `MANIFEST_PATH` 指向已确认的本地文件。各阶段从中读取自己的 `RECIPE` 和 `EXPERIMENT_ID`。拟议入口内部依次调用 `pnpm arsi doctor "$RECIPE"` 和 `pnpm arsi run "$RECIPE" --id "$EXPERIMENT_ID"`。第一阶段运行 `G3_MANIFEST="$MANIFEST_PATH" G3_PHASE=directed node --import tsx --test tests/integration/adaptive-office.test.ts`，第二阶段将 `directed` 改为 `autonomous`。不得再单独运行底层 CLI 造成重复执行。
- [ ] 第一阶段工程与使用证据齐全后再进入第二阶段。失败时区分配置、实现、基础设施和未知副作用，保留故障证据，按 T9 处理。只从兼容且已提交的检查点续跑。记录新实验 ID 和用量。结果无法核实或预算耗尽时停止。
- [ ] 每阶段报告配置的奖励指标、带分母的整题成功率、冻结留出集成绩、已知与未知用量、墙钟时间、构建与测试开销、失败、修复及回滚。列出实际变更的 Skill 路径、实现和契约摘要、提议与激活的修订及下游回执 ID。逐项核实评测是否符合冻结协议，缺失结果标为未测。

**结论边界**　分别判断工程成功（构建、测试、加载、激活）、在线演化成功（同一场未完成实验内后续实际使用）与质量或效率实测结果。两阶段回答不同问题。G3 可报告绝对成绩和搜索轨迹。单组结果不足以归因到具体机制，也不足以证明可复现的提升。

## 本方案的实际核验

2026-12-24，两份文档通过 `pnpm check:docs`、Prettier 和 `git diff --cached --check`。本地一致性检查逐项核对两版的 18 条决策、11 个批次、文件路径、命令和各 11 段 TypeScript 断言示例，并检查相对链接、现有修改目标、拟新增路径冲突及示例语法。断言依赖未来的测试夹具，尚未作为测试运行。

在基准代码上执行 `node --import tsx --test tests/unit/wikiskill-policy.test.ts tests/unit/reflection-strategy.test.ts`，已有 15 个测试全部通过。另行静态核验时，手动注册示例契约后可编译设计中的 WikiSkill 流程。未注册契约、输入多出字段、空目标和目标过长均被拒绝。

本次仅新增实施方案。T1–T11 均待实施。未运行生成的插件，未调用真实模型或启动 G3，未测量质量变化。
