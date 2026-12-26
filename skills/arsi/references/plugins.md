# Implement a compatible plugin

First [check existing implementations and compatible Policy slots](plugin-selection.md). Use this guide only for a missing operation or Application lifecycle.

Use the complete [external implementations](../assets/minimal/extension/operations.mjs) and [registration entry](../assets/minimal/extension/index.mjs). The CLI passes the public contract module to `register(registry, contracts)`. Use `contracts.proposerContract`, `contracts.agentbenchContract` and `contracts.typedArtifact` from there. Pass them to local factories without importing a package in the user project. The installed CLI resolves `arsi/policy` inside Policy files. Other dependencies of an extension must be shipped or installed separately.

An OperationDefinition has `id`, a **contract object** such as imported `proposerContract` (not the string `contract.proposer`), `configSchema`, async `create(config, services)` returning `{ execute(input, context), dispose() }`, and optional `description` and `implementationDigest`. Contract owns input/output schemas; implementation owns config. Historical `display`/`presentation` metadata is unsupported. Keep configuration validation at the public boundary and treat model results as untrusted until validated.

Register Applications with `registry.registerApplication({ id, configSchema, actions, ... })`. The Registry supplies `contract.application`. Provide `initialize`, `validate`, `commit`, `acquire`, and `release` handlers. Each receives its action-specific input, the current RuntimeContext, and instance state, and returns the matching action output. For per-instance state, implement `create(config, services)` and release owned resources in `dispose(state)`. Stateless implementations can omit both. `ApplicationDefinition<Config, State>` and `ApplicationActions<State>` are exported by `arsi` and `arsi/contracts`.

A Policy's `require` uses the **contract ID string**, e.g. `proposer: { contract: contract.proposer }`. A Recipe binding chooses your implementation ID. Register in the executing host before validation; see [external extensions](external-plugins.md).

For larger TypeScript plugins organize schema.ts (configuration), service.ts (behavior), index.ts (assembly). Compile to modules Node can load. Expose one contract per operation; lifecycle actions use its discriminated union. Shared internal tools are not separate public plugins.

Read [service signatures](runtime-services.md) before storing candidates/measurements or acquiring instances. The starter covers Application commits, no-change outputs, measurement/evidence construction, budget charge, instance release and disposal. Implementing an evaluator under `contract.agentbench` does not imply it uses the Evaluator SDK; accurately label its actual measurement method.

The SDK adapter's runner-injection helpers are internal, not exported package APIs. They may be used in repository development tests, but cannot be an installed consumer's integration prerequisite. Use the stock evaluator with its configured backend or implement the public evaluator contract. Never import `src/plugins/...` from a consumer.

Verify invalid inputs/config, actual outputs, relevant side effects, no-change behavior, cancellation, repeat/unknown-effect handling and owned-resource cleanup. Do not count a registration-only or schema-only test as successful plugin execution.

Inside `create(config, ctx)`, use `ctx.event.on` to subscribe to `rsi/doctor` for preflight or `rsi/cleanup` for manual cleanup. Both are optional. A doctor handler returns ordered `DoctorRule[]` definitions with local `id`, lazy boolean `check(signal)` and failure/fix `reason`. Omit `check` for unsupported diagnostic scope. RSI runs checks before disposing the instance and marks remaining checks `unchecked` after the first failure. A missing handler leaves the plugin check `unchecked`.

For a local module with an adjacent fixed JSON workload, import `readFile` from `node:fs/promises` and register this before returning the operation.

```js
ctx.event.on('rsi/doctor', () => [{
  id: 'workload',
  reason: 'Supply a nonempty JSON array in cases.json next to the extension.',
  async check(signal) {
    const text = await readFile(new URL('./cases.json', import.meta.url), {
      encoding: 'utf8', signal,
    });
    const cases = JSON.parse(text);
    return Array.isArray(cases) && cases.length > 0;
  },
}]);
```

Reuse preparation or bounded local lifecycle operations without running Agents, model inference or benchmarks. SDK-backed Evaluators adapt normal configuration and delegate to SDK doctor rather than duplicating its probes. Use `context.directory` or the isolated Runtime for temporary writes, propagate each check's signal, and release owned resources on success, failure and interruption. Verify a working input, a concrete broken prerequisite and relevant cancellation/cleanup boundaries.

For example, an editor configured with `config: { prompt: ./prompt.md, agentRef: agent }` can check that `agent` implements the Agent contract and load the resolved `prompt` with the existing prompt loader. In separate temporary fixtures, use a readable prompt for the working case and a missing prompt for the fault case. Assert that the fault identifies `config.prompt`, stops before project preparation, and preserves diagnostics for other bindings. Exercise the callback during development, then run `arsi doctor recipe.yaml --plugin-dir ./extension --json` with the packaged component to verify discovery and JSON/exit status. Do not report missing doctor coverage as a successful component check.

## Discover schemas through public APIs

For bounded edits of top-level JSON values, use `proposer.grid` with `path` and `searchSpace: [{ name, values }]`. Require `contract.proposer-grid`, call it with `{ parent, cursor }` starting at zero, and handle `candidate` and `exhausted`. Skip the unchanged baseline. Check whether `selector.metric` can enforce the evaluator's scalar constraints before writing another selector. The public exports for these contracts are `gridProposerContract` and `metricSelectorContract`.

`arsi list plugins` and `arsi list policies` expose descriptions, Schemas and contract-compatible bindings. Add a concise `description` to your OperationDefinition so installed users can discover its purpose. An omitted description is reported as null. Compatibility describes declared Policy requirements, not measured suitability.

`arsi catalog` and GET `/api/catalog` return only `{ plugins: string[], policies: string[] }`. They confirm registered IDs, not configuration validity or full schemas. In an embedded host, query public definitions without inspecting implementation functions:

```js
const definition = runtime.registry.get('proposer.agent');
console.log(
  JSON.stringify(
    {
      id: definition.id,
      contract: definition.contract,
      configSchema: definition.configSchema,
    },
    null,
    2,
  ),
);
```

For a registered Policy, import `Policy` from `arsi`, then call `const policy = await Policy.load(runtime.registry.policy('policy.wikiskill'), runtime.registry)`. Its public compiled data includes `policy.inputSchema`, `outputSchema`, `configSchema`, `stateSchema`, `policy.requirements`, and `policy.defaults`. Read only the data needed for configuration; no source checkout or private module import is necessary. Register extensions in that host first, and dispose it afterward. Schema lookup is read-only and does not run a model or benchmark.
