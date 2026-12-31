# 编写 Policy

[English](writing-policies.md) | 简体中文 · [快速入门](../getting-started_zh.md)

## 编写 TypeScript Policy

可以通过 `policy.id` 选择已注册的策略，也可以使用相对于 Recipe 的目录。Recipe 仍使用 YAML。Strategy 目录只要求有 `policy.ts`。业务插件可以放在 `bindings.ts`，共享逻辑可以写成普通 TypeScript 模块，资源也可以随目录提供。参见 [Parameter Agent 示例](../../../examples/artifacts/inference/parameter-agent/policy.ts)。

```yaml
policy:
  path: ./search
  config: { trials: 3 }
```

设置 `policy.path` 或调用 `Policy.load(directory, registry)` 前，请审查目录及其依赖。两种加载方式都可能在调用进程内执行模块初始化代码。启用 Reflection 后，还允许运行生成的修订。Node API 使用宿主进程的权限。依赖安装器默认使用 `permissions.dependencies: locked`。`registry` 允许修改来自仓库的依赖，`unrestricted` 还允许其他来源和安装脚本。

在 `definePolicy` 中声明 `description`、`require`、`defaults` 和所需的 Schema。输入、配置、状态和输出分别使用 `inputSchema`、`configSchema`、`stateSchema` 和 `outputSchema`。较大的声明可以从 [schemas.ts](../../../src/policies/harness2/schemas.ts) 等模块导入。

在 `require` 中为每个绑定指定契约 ID，例如 `'contract.proposer'`。若要约束最终选用的插件及其配置，可以像 [Operator Search](../../../src/policies/operator-search/policy.ts) 一样使用 `{ contract, binding_schema }`。在 `defaults.bindings` 中指定初始插件及配置。初始化后，直接修改 [`config.json`](configuration_zh.md) 来调整这些配置。

将以下内容保存为 `search/policy.ts`。Session 结束时新版本可能接管执行，需要提前更新游标。

```ts
import { definePolicy } from 'arsi/policy';

export default definePolicy({
  id: 'policy.search',
  config: { trials: 3 },
  state: { completed: 0 },
  async run(ctx) {
    while (ctx.state.completed < ctx.config.trials) {
      await ctx.session.run('trial', async () => {
        await ctx.invoke(
          'sample',
          { index: ctx.state.completed },
          { step: 'sample' },
        );
        ctx.state.completed++;
        ctx.reportProgress({
          name: 'trials',
          current: ctx.state.completed,
          total: ctx.config.trials,
        });
      });
    }
    return { completed: ctx.state.completed };
  },
});
```

单次调用可以写成 `ctx.invoke(binding, input, { step: 'sample' })`，与 `ctx.step('sample', () => ctx.invoke(binding, input))` 的 Step 范围相同。需要组合多个操作或嵌套步骤时使用 `ctx.step`。也可以用 `{ step: 'sample', signal }` 同时指定步骤和取消信号。

从 `arsi/policy` 导入 `jsonObject(value)` 和 `jsonArray(value)`，可以检查 JSON 值是否为对象或数组。类型不符时会抛出异常，成功时返回原对象或数组。对 `ctx.state` 中这些值的修改会进入下一个检查点。

在 `search/bindings.ts` 里绑定 `ctx.invoke` 使用的名称。Recipe 替换插件时丢弃原插件的配置。策略默认值中的相对路径以 `policy.ts` 所在目录为基准，从其他模块导入的默认值也遵循这一规则。Recipe 覆盖的路径以 Recipe 所在目录为基准。

```ts
import { defineBindings, definePlugin } from 'arsi/policy';

export default defineBindings({
  sample: definePlugin({
    id: 'sampler',
    async execute() {
      return { value: Math.random() };
    },
  }),
});
```

## 保存与恢复

- `ctx.state` 保存 JSON 数据。大型结果用 `ctx.artifacts` 存储，只在状态中保存引用。`ctx.workspace` 由 Policy 独享，`ctx.sharedWorkspace` 与插件共享。回退不会撤销文件写入或退还预算。
- `await ctx.once(key, initialize)` 通过检查点保存初始化结果。发布前崩溃可能再次执行初始化，外部写入仍需通过受管回执核对。并发使用同一个键的调用会共享初始化结果。
- `await ctx.yield()` 为 Reflection 提供生成提案的机会。`await ctx.checkpoint()` 还会保存状态。`await ctx.safePoint()` 进一步允许激活。普通检查点不会交接执行权。任意 Policy 调用链都可以发起协调，包括 Step 内部。并发发起的第二个协调请求会立即报错。
- 协调期间 Runtime 暂停接收新的顶层工作，等待并行回调、受管调用及其后续子调用完成。把相互依赖的操作放在同一 Step 中，避免并行回调反过来等待当前协调点。自行启动的后台任务需自行终止。
- 切换版本时，Runtime 撤销旧上下文的受管操作权限，等待旧版 `run` 和回调退出、资源租约释放后再激活新版本。可以在 `finally` 中清理本地资源。捕获交接信号也无法恢复权限。
- 即使只修改配置，新版本也会重新加载 Strategy 模块并创建插件实例。默认情况下，绑定名和插件逻辑 ID 均保持一致才会沿用插件状态。需要转换旧状态时，可提供 `migrateState`。
- Session 正常结束自动进入安全点，名称可重复。可使用 `ctx.session.start` 和 `ctx.session.end` 手动划分边界。重启或切换版本时如有待续接的 Session，可把 `ctx.session.resumable.id` 传给 `ctx.session.resume`。每次续接都创建新尝试。Step 用于归组调用，进度报告仅用于展示。
- 恢复时带着已保存的状态重新调用 `run(ctx)`，采样和分支可以变化。可以使用普通函数、模块和 Promise。并行调用相互独立，竞速失败不会自动取消，显式取消请传入 `{ signal }`。Runtime 取消、预算耗尽和未知写入结果仍会终止执行。

## 注册 Policy

扩展使用 `registry.registerPolicy('policy.search', directory)` 注册目录，Recipe 通过 `policy: { id: policy.search }` 选择。需要从目录外相对导入时，将源码加入 `policy.include`。`policy.exclude` 可排除不需要的文件。请将凭据放在源码树之外。另见[插件](writing-plugins_zh.md)、[Memory](memory_zh.md) 和 [Reflection](reflection_zh.md)。
