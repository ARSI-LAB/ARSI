# Choose or create a Policy

A Strategy directory contains the TypeScript Policy, its modules and the business plugin resources it uses. A Recipe binds the optimization target, supplies settings and sets budgets.

- Use `arsi list policies` to inspect registered IDs and the static metadata generated at build time for built-in Policies. Select one with `policy: { id: policy.parameter-grid }` and supply its required configuration and bindings.
- For extension Policies, discovery reports only the registered ID. Registration loads the extension but discovery does not import the Strategy. Review both before loading them. Use `arsi recipe inspect recipe.yaml` with the required plugin directories to check effective bindings.
- For local work use [TypeScript authoring](typescript-policy.md) and select a directory with `policy: { path: ./policy }`. Review the directory and dependencies before using them. Loading the Recipe can execute module initialization code with the host process's permissions.
- The [offline starter](quickstart.md) declares the ID, schemas and required contracts in [policy.ts](../assets/minimal/policy/policy.ts). Its extension registers the directory and the [Recipe](../assets/minimal/recipe.yaml) selects it by ID. Use `arsi list recipes` to inspect the bundled starters' input and output schemas generated at build time.

## Adapt an existing workflow

Express conditions, branching, iteration and helpers in TypeScript. Call plugins with `await ctx.invoke(binding, input)`. Use `ctx.application.initialCandidate` for the starting point and store candidate and measurement references together. Keep the cursor and stop condition in `ctx.state`. Complete a Session when that state can safely be handed to a new Strategy version.

For validation, name the development and held-out Steps separately. Restrict Memory and Reflection evidence to eligible Steps. Choose acceptance independently from the Policy's own selection rule. See [plugin selection](plugin-selection.md) and [evolution settings](advanced.md).
