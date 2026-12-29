# 编写 Policy

[English](writing-policies.md) | 简体中文 · [快速入门](../getting-started_zh.md)

本指南介绍如何编写 Policy 的字段和执行步骤，以及如何注册并在 Recipe 中使用。

**Policy 决定按什么顺序调用插件、如何选择分支，以及何时结束。**

## 编写 TypeScript Policy

Recipe 仍使用 YAML。可以通过 `policy.id` 选择已注册的 Policy，也可以通过 `policy.file` 指定相对于 Recipe 的 YAML 或单个 TS 文件。参考 [Parameter Agent 示例](../../../examples/artifacts/inference/parameter-agent/policy.ts)，保留示例 Recipe 的应用和插件绑定，替换 Policy 配置即可。

```yaml
policyExecution: { trust: cooperative }
policy:
  file: ./policy.ts
  config: { maxTrials: 8, candidatesPerRound: 4 }
```

只对可信代码授予该权限，生成和在线修改的代码也适用。TS Policy 与管理实验的 Runtime 在同一个 Node 进程中执行。Watchdog 仍可监督这个进程。每段执行都会重新加载模块，跨段状态通过检查点传递。JavaScript 上下文不提供安全隔离或内存隔离。TS Policy 拒绝包含 `minimumIsolation`、正式评估协议或插件代码演化的配置。

两次调用之间的本地计算应控制在 1 秒内。Runtime 在循环迭代和收回控制权时检查耗时，等待 `ctx.invoke` 的时间不计入。取消依赖代码协作，阻塞的原生操作仍可能卡住 Runtime。当前环境不提供 Node 或浏览器 API，不能使用 `fetch` 或 `setTimeout`。通过 `ctx.invoke` 把外部操作和耗时工作交给插件。

下面的 Policy 默认测量一次初始候选。将 `policy.config.repeat` 设为 `true` 后，它会保存第一次的结果，并在下一段再采样一次。

```ts
import { definePolicy } from 'arsi/policy';

type Progress = { refs: string[] };

export default definePolicy({
  id: 'policy.measure',
  require: { evaluator: 'contract.inferencebench' },
  config: { repeat: false },
  async run(ctx, state: Progress = { refs: [] }) {
    const result = await ctx.invoke('evaluator', {
      candidateRef: ctx.application.initialCandidate,
      sampleId: String(state.refs.length),
    });
    state.refs.push(result.measurementRef);
    if (ctx.config.repeat && state.refs.length === 1) {
      return ctx.checkpoint(state);
    }
    return { measurements: state.refs };
  },
});
```

- 每个绑定只需在 `require` 中声明一次。SDK 推导常用契约的类型，Runtime 校验每次调用的输入和输出。仅支持从 `arsi/policy` 导入，元数据使用内联 JSON 字面量。
- 用 `config` 设置字符串、数字或布尔默认值。需要整数范围、嵌套配置等约束时，改用 `configSchema`。SDK 推导字段类型，将必填或有默认值的字段视为已提供。Recipe 输入使用 `inputSchema` 声明。
- 一次执行完成的算法只需写 `run(ctx)`。分段算法可写 `run(ctx, state?: Progress)`，也可像上例一样使用默认参数。首次调用传入 `undefined`，后续调用传入上次保存的状态副本，可以直接修改。只有返回检查点才会提交进度。
- 编译器根据状态参数和最终返回值类型生成 JSON Schema，支持嵌套对象、数组、可选字段、字面量和简单联合类型。需要额外约束或无法推导时，显式提供 `stateSchema` 或 `outputSchema`。只能保存合法的 JSON 数据，数字必须有限，Map 和 Set 需要先转换。
- 编排代码可以读取 `ctx.input`、`ctx.config`、`ctx.application.initialCandidate` 和 `ctx.signal`。本地计算应保持确定性，所有外部操作都通过 `ctx.invoke` 调用。第三个参数可传 `{ id: 'baseline' }`，为调用位置增加身份校验。

有先后依赖的调用依次等待。互相独立的调用可以按固定顺序分批并发执行。例如，同时评估一批候选。

```ts
import type { PolicyContext } from 'arsi/policy';

async function measureBatch(
  ctx: PolicyContext<{ evaluator: 'contract.inferencebench' }>,
  batch: string[],
) {
  return Promise.all(
    batch.map((candidateRef) => ctx.invoke('evaluator', { candidateRef })),
  );
}
```

Runtime 先记录调用意图，每个结果持久化后独立交付。原生 `Promise.all` 按输入顺序返回结果。`Promise.race` 可以在首个调用成功或拒绝时立即推进，`Promise.any` 等到首个成功。两者都不会取消其他调用。请保留原始 Promise，在返回或提交检查点之前等待所有调用结束。例如，对非空任务数组执行 `const first = await Promise.race(tasks)`，立即处理 `first`，然后执行 `await Promise.allSettled(tasks)`。

Policy 可以捕获已确认没有遗留副作用的业务拒绝（`OperationRejectedError` 及其子类），读取错误名称和消息。取消、预算耗尽、基础设施错误和结果未知会终止执行，Runtime 会等待已启动的调用结束。恢复时按已记录的顺序重放交付，包括业务拒绝。任务不能跨检查点运行。请保持提交顺序确定，避免依赖时钟和随机数。

Parameter Agent 示例通过 `policy.config.evaluationConcurrency` 控制每批评估数量，选择阶段仍按顺序执行。自带的单服务推理 Recipe 会独占推理资源，请保留默认值 `1`。只有在应用和评估器都支持同时独立测量时才调高该值。

返回 JSON 结果表示完成。需要继续时，直接返回 `ctx.checkpoint(state)`（默认名 `round-end`）或使用 `ctx.checkpoint('after-propose', state)` 指定名称。编译器从返回的检查点令牌中收集固定名称，也可以继续显式声明 `checkpoints`。框架提交完整 JSON 状态，重新调用 `run`，通过 `ctx.resume.name` 和 `ctx.resume.state` 交给下一段。请显式保存待评估候选引用、计数和停止条件。局部变量和调用栈不会保留。恢复使用已锁定的代码，只重放未完成的段，按位置、绑定、输入和版本核对调用。如果进程在调用成功提交后退出，即使还没交付给 Policy，Manager 也能复用回执。如果插件执行中进程退出，且无法确认结果，恢复会停止，避免重复执行外部操作。请先核实插件侧的执行记录。重放发生偏离也会停止。

在线修改需要在 Recipe 中指定 `reflection: { configFile: ./reflection.yaml }`。以 Parameter Agent 为例，保留原来的 Agent 绑定，在该配置文件中填写以下内容。

```yaml
implementation: { config: { agentRef: agent } }
trigger: { on: after-step, step: after-propose }
targets: { policy: true }
```

Reflection 直接修改授权的草稿 `candidate/policy/policy.ts`，用户工作区的原文件保持不变。该目录中的 `typescript-policy.md` 是随实验锁定的[编写指南](../../../skills/arsi/references/typescript-policy.md)只读副本。`inspect.json` 列出当前检查点和绑定的输入输出 Schema。

`policy_validate` 和 `policy_diff` 可预览修改。激活前，Runtime 从当前检查点的状态副本试运行新代码，直到第一组插件请求、下一个检查点或最终返回。预览不会派发插件调用或提交检查点。校验失败时保留原版本。激活成功后，新版本在同一实验中接手待处理状态。预览无法验证收到插件结果后的逻辑，实际派发后发生错误也不会自动回滚。

保持声明、检查点名称、状态 Schema 和触发规则不变。默认的 loop 触发器按检查点计数。若只允许优化插件参数，省略 Policy 修改授权。TS 默认关闭 Memory。

配置 Reflection 和 Memory 时，在 `after-step` 触发器中用检查点名称指定运行时机。用 `evidence.includeBindings` 或 `evidence.excludeBindings` 按绑定筛选调用。`includeSteps` 和 `excludeSteps` 只接受 YAML 步骤 ID。

用 `await ctx.session.start('round-4')` 和 `await ctx.session.end()` 将调用分组，分组与 checkpoint 相互独立。不标记时整个 Policy 共用一个默认 Session。`await ctx.memory.write({ id: 'plan', text: 'Check short requests.' })` 可以追加确定性的笔记。切换 Session 状态前，先等待并发调用完成。详见 [Memory](memory_zh.md#在-typescript-中划分-session)。

Dashboard 在修订历史中将源码变更标为 `policy.ts`。TS Policy 暂不支持流程图和数据图。

### 用自己的 Agent 编写并检查

让你的编程 Agent 加载 [ARSI Skill](../../../skills/arsi/SKILL.md)，安装包内的副本位于 `dist/skills/arsi/`。让它读取可用插件契约，参考相关 TS 或 YAML Policy，写出 `policy.ts` 并在 Recipe 中选择该文件。也可以手写。显式的 `rsi.recipe/v1` Recipe 必须指定 Policy，运行时不会自动生成缺失的文件。

```sh
arsi policy check policy.ts
arsi policy check policy.ts --recipe recipe.yaml
```

第一条命令编译并校验源码。第二条还会加载 Recipe，核对所选 Policy 是否与文件一致，并检查绑定、配置和信任声明。两条命令都不会执行 Policy 或调用 Agent。

要在正式调用前检查决策分支，可以给可信的 TypeScript Policy 提供预设回包。

```sh
arsi policy check policy.ts --recipe recipe.yaml --cases policy-cases.yaml
```

参考[三个可运行用例](../../../skills/arsi/assets/minimal/policy-cases.yaml)。每个用例填写 `name`、`initialCandidate`、按顺序排列的 `calls` 和 `expect`。每次调用要写出准确的 `binding`、`input` 和 `output`。在 `expect` 中只列需要比对的顶层结果字段。`checkpoints` 是返回检查点的次数，默认零次。独立给出平局、正好达到阈值、复核失败、无可行候选等分支的预期。不同的正确算法也可能采用不同的调用顺序，用例应匹配预定流程。

检查会执行 Policy 代码并校验插件契约，跳过业务插件调用和实验启动。

- 对于 `proposer.grid`，预设回包必须与配置的网格点、参数、下一游标和总数一致。只有走到网格末尾才能返回耗尽。若紧接着重复同一个已耗尽的请求，用例检查失败。要提前覆盖耗尽分支，可给测试专用的 Recipe 配置较小的网格。
- 对于 `selector.metric`，检查会核对分数、方向、阈值、平局规则和选中引用。重复测量的引用不能重复，每组只能有一个候选，选中组的引用必须保持原顺序。选择器会拒绝同一指标和统计量上相互冲突的限制，包括排他上限等于下限的情况。分组统计和未出现在回包中的指标仍需实际证据。
- 新运行至少需要一次初始化、每个预设调用各一次操作，以及每个网格候选的提交操作。若仅这些操作就超出 `budget.operations`，用例会失败。真实插件可能消耗更多操作和评测预算。

预设测量可以发现任务列表或并发度不一致。实际运行时才会核验已提交的测量、产生测量的调用尝试和比较键。

要求交付同条件对照时，在 Recipe 中添加 `delivery: { candidateRef: /candidateRef, measurementRef: /measurementRef, baselineMeasurementRef: /baselineMeasurementRef }`。返回与最终结果使用同一负载的初始版测量。保留初始版时两者可以引用同一条测量。若允许无推荐且返回空引用，应省略强制交付要求，单独测试该分支。核验通过本身不能证明有收益。

## YAML Policy 文件包含什么

Policy 使用 `rsi.policy/v1`，与 `rsi.recipe/v1` 的 Recipe 配合使用。主要字段如下：

| 字段                  | 作用                                                                           |
| --------------------- | ------------------------------------------------------------------------------ |
| `schemaVersion`       | 指定 Policy 格式，当前内置为唯一契约 `rsi.policy/v1`。                         |
| `id`                  | Policy 的注册 ID，Recipe 通过 `policy.id` 选择它。                             |
| `description`         | 可选，用一段文字说明流程用途。                                                 |
| `config_schema`       | 定义流程参数及其类型，对应 Recipe 的 `policy.config`，如任务列表、最大轮数。   |
| `input_schema`        | 定义流程启动时需要的数据，对应 Recipe 的 `policy.input`，如初始候选引用。      |
| `input`               | 提供输入默认值，如：可引用 Application 创建的初始候选。                        |
| `require`             | 声明流程使用的绑定名及其公共契约，如 `evaluator` 需要 `contract.agentbench`。  |
| `defaults.bindings`   | 为绑定提供默认插件和配置，Recipe 可以覆盖。                                    |
| `defaults.memory` | Memory 默认启用。设为 `false` 可关闭，提供 `configFile` 可自定义配置。 |
| `defaults.reflection` | 通过 `{ configFile: ./reflection.yaml }` 提供可选预设。只有 Recipe 可以开启 Reflection。 |
| `state_schema`        | 使用共享状态时，定义状态字段和类型。                                           |
| `state`               | 设置共享状态的初始值；可用表达式读取 `input`、`application` 和 `config`。      |
| `steps`               | 按顺序执行的步骤列表，每步声明 `id` 和 `type`。                                |
| `output_schema`       | 定义 Policy 最终返回结果的结构。                                               |
| `output`              | 指定返回哪些值，可读取步骤输出或共享状态。                                     |
| `partial_output` | 可选的检查点输出。声明 `schema`、结果模板 `value` 以及可选的布尔条件 `when`（默认 true）。 |

模板可以读取已提交的状态和顶层步骤结果。尚未结束的步骤在这里为 `status: pending`，`output` 为 `null`。`status: unavailable` 的步骤同样以 `null` 表示输出，并保留 `reason`。条件为 false 时省略部分结果。正常完成仍使用 `output` 及其 Schema。

策略依赖特定绑定配置时，可以通过可选的 `require.<name>.binding_schema` 声明对象 Schema。Recipe 组装时，系统在合并覆盖项、填充插件默认值并解析路径后，按这个 Schema 校验最终的 `{ plugin, config }`。例如，`policy.operator-search` 固定交付指标和优化方向，允许提高改进阈值。

在 `defaults.bindings` 中，插件配置里标有 `x-rsi-path` 的资源路径可以用占据整个值的 `${{ ... }}` 表达式。Recipe 组装时，表达式可通过 `application.plugin` 和 `application.config` 读取已校验的 Application 绑定，并须返回路径字符串。默认相对路径以 Policy 目录为基准。Recipe 显式配置的路径优先，并以 Recipe 目录为基准。对于 `oneOf` 和 `anyOf`，格式等判别字段仍用于选择适用的分支。路径约束（例如 `.json` 后缀）作用于表达式的求值结果。加载器会在解析相对路径前校验完整配置。

Reflection 预设可以指定触发规则、证据过滤、预算和标量限制。Recipe 决定 [Reflection](reflection_zh.md) 可以修改哪些配置和资源。

## 步骤与数据传递

### 步骤类型

在 `steps` 中按执行顺序填写步骤。每步先声明 `id` 和 `type`，再填写下表中的参数：

| 类型         | 用途                                   | 写法                                                                                                                                                             |
| ------------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invoke`     | 调用插件完成一次任务。                 | `use` 填 `require` 中的绑定名，`with` 填本次调用的输入。                                                                                                         |
| `state`      | 保存共享状态，供后续步骤或下一轮读取。 | `state` 填需要更新的字段和值，可使用表达式；校验通过后整体提交，必须串行执行。                                                                                   |
| `if`         | 根据条件选择执行分支。                 | `if` 填判断条件，`then` 必填，`else` 可选；分支包含 `steps` 和可选的 `output`。                                                                                  |
| `foreach`    | 逐项处理集合，可并行执行。             | `foreach` 填集合，`as` 命名当前项，`key` 提供稳定且唯一的标识，`steps` 填每项操作；`concurrency` 限制同时处理的项数，默认 1（串行执行）；`output` 返回每项结果。 |
| `loop`       | 循环执行一组步骤。                     | `steps` 填循环内容，`maxIterations` 必填，结果为 0 到 100,000 的整数；可用 `while` 提前结束循环、用 `output` 定义返回值。                                        |
| `control`    | 退出循环、跳过当前轮或终止流程。       | `control` 填 `break`、`continue` 或 `fail`；使用 `fail` 时还需填写 `reason`。                                                                                    |

Runtime 会在整个流程中执行 [Recipe 预算](configuration_zh.md#限制与预算)。

### 用表达式读取数据

字段名按相应 Schema 填写，步骤 ID 按 Policy 中的声明填写。取值示例：

```yaml
taskIds: ${{ config.taskIds }} # 配置中的任务列表
candidateRef: ${{ input.candidateRef }} # 启动输入中的候选
measurementRef: ${{ steps.evaluate.output.measurementRef }} # evaluate 步骤的输出
bestCandidateRef: ${{ state.bestCandidateRef }} # 当前共享状态
```

- 表达式须占据整个字段值，`steps` 只能引用当前区块或外层已完成的步骤。
- `concat(a, b)` 可以拼接两个数组、两个字符串，或一个字符串和一个有限数值。
- 通过 `steps.<id>.status` 判断能否读取步骤输出。`unavailable` 状态会提供 `reason`；`foreach` 的状态为 `partial` 时，可按索引读取成功项。
- `application.initialCandidate` 标识初始候选，`application.config` 提供已校验的 Application 配置，`loop.index` 表示当前迭代索引。续跑时可以修改 Application 配置，但由该配置决定的 Policy 初始状态值须保持一致。

配置 `after-step` 时使用串行步骤 ID。Runtime 记录业务调用并提供[所选经验库](memory_zh.md)的查询工具。Policy 无需记录 Memory 状态或输出字段。

### 保存状态与并行执行

- 用 `state_schema` 声明字段、用 `state` 设置初始值，再通过 `state` 步骤更新。一次更新中的所有表达式都读取更新前的状态。
- 并行 `foreach` 分支通过各自的 `output` 返回结果，再由后续串行步骤汇总并更新共享状态。共享状态更新和运行时演进触发器都需要串行执行。
  - `if` 和 `foreach` 的 `output` 在对应区块内求值；`loop` 的 `output` 在循环结束后求值。
  - 过程中需要保留的循环内数据应先存入共享状态，并为循环执行 0 次的情况准备初始值。

## 写一个基线评测 Policy

下面的 Policy 接收一个候选和任务列表，调用一次 Evaluator，然后返回测量引用。文件保存位置按下节选择的注册方式确定。

```yaml
# Policy 文件使用的协议版本。
schemaVersion: rsi.policy/v1
# 注册后的 Policy ID，Recipe 通过 policy.id 选择它。
id: policy.baseline-check

# 定义 Recipe 的 policy.config 可填写的流程参数，这里要求提供任务列表。
config_schema:
  type: object
  properties:
    taskIds:
      type: array
      minItems: 1
      items: { type: string, minLength: 1 }
  required: [taskIds]
  additionalProperties: false

# 定义流程启动所需的输入，这里是要评测的候选引用。
input_schema:
  type: object
  properties:
    candidateRef: { type: string, minLength: 1 }
  required: [candidateRef]
  additionalProperties: false

# 定义 Policy 最终返回的结果，这里是评测生成的测量引用。
output_schema:
  type: object
  properties:
    measurementRef: { type: string, minLength: 1 }
  required: [measurementRef]
  additionalProperties: false

# 提供默认输入：评测 Application 初始化时创建的候选。
input:
  candidateRef: ${{ application.initialCandidate }}

# 声明 evaluator 绑定需要的评测契约。
require:
  evaluator:
    contract: contract.agentbench

# 提供默认评测插件和 3600 秒任务超时，Recipe 可以覆盖。
defaults:
  bindings:
    evaluator:
      plugin: evaluator.agentbench
      config:
        run:
          timeoutSeconds: 3600

# 执行一次评测，将输入候选和配置的任务列表传给 evaluator。
steps:
  - id: evaluate
    type: invoke
    use: evaluator
    with:
      candidateRef: ${{ input.candidateRef }}
      taskIds: ${{ config.taskIds }}

# 返回 evaluate 步骤产生的测量引用。
output:
  measurementRef: ${{ steps.evaluate.output.measurementRef }}
```

## 注册 Policy

Recipe 通过已注册的 Policy ID 找到对应文件。内置 Policy 已由框架统一注册，可以直接使用。新增 Policy 时，需要通过已安装的 CLI 加载扩展入口进行注册。

> 维护框架内置 Policy 时，也可将文件放在 `src/policies/`，加入[内置注册文件](../../../src/runtime/builtins.ts)的 Policy 文件列表，并执行 `pnpm build` 随框架构建。

1. 将上面的示例保存为 `~/.arsi/plugins/my-extension/policy.yaml`。

2. 在同一目录创建 `index.mjs`，导出 `register(registry)`，登记 Policy ID 和文件的路径：

   ```js
   import { fileURLToPath } from 'node:url';

   export function register(registry) {
     registry.registerPolicy(
       'policy.baseline-check',
       fileURLToPath(new URL('./policy.yaml', import.meta.url)),
     );
   }
   ```

3. CLI 启动时会按目录名称顺序扫描 `~/.arsi/plugins/` 的直接子目录，加载各目录的 `index.mjs` 并调用 `register(registry)`，无需额外参数。
   - 注册 ID 必须与 `policy.yaml` 中的 `id` 一致；Runtime 在加载 Recipe 时读取并校验该 Policy。

   - 如果 Policy 使用自定义契约，需在加载它之前注册相应插件或契约。一个入口可以注册多个插件和 Policy；已有入口时，将注册代码加入现有的 `register` 即可。

   - **如果希望将扩展保存在项目目录或其他位置，使用 `--plugin-dir ./my-extension` 指定包含 `index.mjs` 的扩展目录。**
     - 相对路径以命令的工作目录为准，多个目录可重复使用该选项。

### 配置 Recipe 并运行

#### 第一步：在 Recipe 中选择 Policy

沿用[快速入门](../getting-started_zh.md)中的 Application，并在 Recipe 的 `bindings` 中只保留 `evaluator`。

将 Recipe 的整个 `policy` 区块替换为：

```yaml
policy:
  id: policy.baseline-check
  config:
    taskIds: [terminal-bench/formal-crypto]
```

示例 Policy 的 `input` 已默认读取 Application 的初始候选，因此这里可以省略 `policy.input`。

#### 第二步：校验并运行

扩展已放在 `~/.arsi/plugins/my-extension/` 时，在包含 `my-experiment/` 的工作目录直接使用已安装的 CLI：

```sh
arsi doctor my-experiment/recipe.yaml
arsi run my-experiment/recipe.yaml --id baseline-01
```

如果扩展保存在工作目录下的 `my-extension/` 等其他位置，校验、运行和恢复时都传入同一扩展目录：

```sh
arsi doctor my-experiment/recipe.yaml --plugin-dir ./my-extension
arsi run my-experiment/recipe.yaml --id baseline-01 --plugin-dir ./my-extension
```

更多扩展加载说明见[注册插件](writing-plugins_zh.md#第二步注册插件)。修改未完成实验使用的 Policy 前，先核对[恢复要求](running-experiments_zh.md#取消与恢复)。
