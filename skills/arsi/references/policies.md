# Choose or create a Policy

A Strategy directory contains the TypeScript Policy, its modules and the business plugin resources it uses. A Recipe binds the optimization target, supplies settings, grants execution trust and sets budgets.

- Use `arsi list policies` to inspect registered IDs and their contracts. Select one with `policy: { id: policy.parameter-grid }` and supply its required configuration and bindings.
- For local work use [TypeScript authoring](typescript-policy.md) and select a directory with `policy: { path: ./policy }`. Include `policyExecution: { trust: strategy }` after reviewing all executable code.
- The [offline starter](quickstart.md) pairs a [Policy](../assets/minimal/policy/policy.ts) with its [static metadata](../assets/minimal/policy/definition.yaml) and [Recipe](../assets/minimal/recipe.yaml). Its extension registers the directory.

## Adapt an existing workflow

Express conditions, branching, iteration and helpers in TypeScript. Call plugins with `await ctx.invoke(binding, input)`. Use `ctx.application.initialCandidate` for the starting point and store candidate and measurement references together. Keep the cursor and stop condition in `ctx.state`. Complete a Session when that state can safely be handed to a new Strategy version.

For validation, name the development and held-out Steps separately. Restrict Memory and Reflection evidence to eligible Steps. Choose acceptance independently from the Policy's own selection rule. See [plugin selection](plugin-selection.md) and [evolution settings](advanced.md).
