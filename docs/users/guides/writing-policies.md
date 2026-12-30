# Write a Policy

English | [简体中文](writing-policies_zh.md) · [Getting started](../getting-started.md)

## Write a TypeScript Policy

Select a registered `policy.id` or a directory relative to the Recipe. Recipes remain YAML. A Strategy directory needs `policy.ts`. Add `bindings.ts` for business plugins, regular TypeScript modules for shared code, and resources alongside them. The [Parameter Agent example](../../../examples/artifacts/inference/parameter-agent/policy.ts) uses this format.

```yaml
policy:
  path: ./search
  config: { trials: 3 }
```

Review the directory and its dependencies before setting `policy.path` or calling `Policy.load(directory, registry)`. Both can execute module initialization code in the calling process. Enabling Reflection also allows generated revisions to run. Node APIs use the host process's permissions. The dependency installer uses `permissions.dependencies: locked` by default. `registry` allows registry changes and `unrestricted` also allows other sources and installation scripts.

Declare `description`, `require`, `defaults` and any Schemas in `definePolicy`. Use `inputSchema`, `configSchema`, `stateSchema` and `outputSchema` for the four Schemas. You can import larger definitions from a module such as [schemas.ts](../../../src/policies/harness2/schemas.ts).

For each binding in `require`, supply a contract ID such as `'contract.proposer'`. To constrain the resolved plugin and configuration, use `{ contract, binding_schema }` as shown by [Operator Search](../../../src/policies/operator-search/policy.ts). Put initial plugin choices and settings in `defaults.bindings`. After initialization, edit [`config.json`](configuration.md) to change those settings.

Save the following as `search/policy.ts`. Update the cursor before the Session ends because a new revision can take over at that point.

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

For a single call, `ctx.invoke(binding, input, { step: 'sample' })` has the same Step scope as `ctx.step('sample', () => ctx.invoke(binding, input))`. Use `ctx.step` to group several operations or nest Steps. You can pass a cancellation signal alongside the Step name with `{ step: 'sample', signal }`.

Use `jsonObject(value)` and `jsonArray(value)` from `arsi/policy` to check the shape of a JSON value. Both throw on a mismatch and return the original object or array on success. Changes to values in `ctx.state` are visible to the next checkpoint.

In `search/bindings.ts`, bind the name used by `ctx.invoke`. Replacing a plugin in a Recipe drops the old plugin's configuration. Relative paths in Strategy defaults resolve from the directory containing `policy.ts`, including defaults imported from other modules. Recipe overrides resolve from the Recipe directory.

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

## Save and resume

- `ctx.state` holds JSON data. Keep large results in `ctx.artifacts` and store their references. `ctx.workspace` is private to the Policy and `ctx.sharedWorkspace` is shared with plugins. Files and budget usage survive rollback.
- `await ctx.once(key, initialize)` saves an initialization result with a checkpoint. A crash before publication may run the initializer again. Use managed receipts for external writes. Concurrent calls with the same key share initialization.
- `await ctx.yield()` gives Reflection an opportunity to generate a proposal. `await ctx.checkpoint()` also saves state. `await ctx.safePoint()` also allows activation. An ordinary checkpoint never transfers control. Any Policy call chain can coordinate, including inside a Step. A concurrent coordination request fails immediately.
- During coordination, Runtime blocks new top-level work. It waits for sibling callbacks and managed calls, including child calls they start while finishing. Keep dependent operations in the same Step and avoid waiting on the coordination point inside a sibling callback. Stop your own background tasks.
- When switching revisions, Runtime revokes access to managed operations on the old context and waits for the old `run`, its callbacks and resource leases to finish. Use `finally` for local cleanup. Catching the handoff signal cannot restore access.
- Even a configuration-only revision loads fresh Strategy modules and plugin instances. By default, plugin state survives when the binding name and logical plugin ID both match. Use `migrateState` to convert prior state when needed.
- A successful Session ends at a safe point. Names can repeat. Use `ctx.session.start` and `ctx.session.end` for manual boundaries. To continue an open Session after restart or a revision switch, pass `ctx.session.resumable.id` to `ctx.session.resume` when present. Each continuation starts a fresh attempt. Steps group calls and progress reports are informational.
- Recovery calls `run(ctx)` again with saved state. Sampling and branches may change. Use ordinary functions, imports and promises. Parallel calls are independent. Losing a race does not cancel a call. Pass `{ signal }` to cancel explicitly. Runtime cancellation, exhausted budgets and unknown write outcomes remain fatal.

## Register a Policy

An extension registers a directory with `registry.registerPolicy('policy.search', directory)`. Select it with `policy: { id: policy.search }`. To use a relative import outside the directory, add the source under `policy.include`. `policy.exclude` omits unwanted files. Keep credentials outside the source tree. See [plugins](writing-plugins.md), [Memory](memory.md) and [Reflection](reflection.md).
