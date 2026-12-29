# Write a Policy

English | [简体中文](writing-policies_zh.md) · [Getting started](../getting-started.md)

This guide explains how to define a Policy's fields and execution steps, register it, and use it in a Recipe.

**A Policy decides the order of plugin calls, which branches to take, and when execution ends.**

## Write a TypeScript Policy

Recipes remain YAML. Choose a registered `policy.id` or a relative `policy.file` pointing to YAML or one TypeScript file. See the [Parameter Agent example](../../../examples/artifacts/inference/parameter-agent/policy.ts). To run that example, replace the Policy selection in its Recipe and keep the existing application and bindings.

```yaml
policyExecution: { trust: cooperative }
policy:
  file: ./policy.ts
  config: { maxTrials: 8, candidatesPerRound: 4 }
```

Only grant this permission to trusted code, including generated and revised code. TS runs in the same Node process as the Runtime managing the experiment. Watchdog can still supervise that process. Each segment loads a fresh module, so pass state through checkpoints. The JavaScript context provides no security or memory isolation. TS Policies reject `minimumIsolation`, formal evaluation protocols and plugin code evolution.

Keep local computation under one second between calls. The Runtime checks elapsed time on loop iterations and when control returns to it. Time spent waiting for `ctx.invoke` is excluded. Cancellation is cooperative. A blocking native operation can stall the Runtime, so delegate expensive work and external operations to plugins via `ctx.invoke`. Node and browser APIs such as `fetch` and `setTimeout` are unavailable.

This Policy measures the initial candidate once. Set `policy.config.repeat` to `true` to save the first result and take a second sample on the next segment.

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

- Declare each binding once in `require`. The SDK infers common contract types. The Runtime validates every request and result. Import only `arsi/policy` and write metadata as inline JSON literals.
- Use `config` for string, number and boolean defaults. For constraints such as integer ranges or nested settings, use `configSchema` instead. The SDK infers property types and treats required fields and fields with defaults as present. Use `inputSchema` for Recipe inputs.
- Omit the second argument for a one-shot algorithm. For multiple segments use `run(ctx, state?: Progress)` or a default parameter as above. The first call receives `undefined`. Later calls receive a working copy of the last saved state. Only a returned checkpoint commits progress.
- The compiler infers JSON Schemas from the state parameter and final return type, including nested objects, arrays, optional fields, literals and simple unions. Use explicit `stateSchema` or `outputSchema` for additional constraints or when inference is ambiguous. Persist only finite JSON data. Convert maps and sets to JSON before saving.
- Read `ctx.input`, `ctx.config`, `ctx.application.initialCandidate` and `ctx.signal`. Keep computation deterministic and route external effects through `ctx.invoke`. A third argument such as `{ id: 'baseline' }` adds an identity check to the call position.

Await dependent calls in sequence. For independent operations, submit a bounded batch in a stable order. For example, evaluate a batch of candidate references together.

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

The Runtime records each intent before dispatch and delivers each durable result independently. Native `Promise.all` preserves input order. With `Promise.race`, the first settlement can start follow-up work immediately. Use `Promise.any` for the first success. Neither cancels the remaining calls. Keep the original promises and await them all before returning or checkpointing. For example, given a nonempty list of tasks, use `const first = await Promise.race(tasks)`, act on `first`, then `await Promise.allSettled(tasks)`.

Only confirmed business rejections (`OperationRejectedError` and subclasses) reach the Policy as rejected promises. Errors carry a name and message. Cancellation, exhausted budgets, infrastructure errors and unknown outcomes stop execution. The Runtime waits for launched calls to settle. Recovery replays recorded deliveries in the same order, including business rejections. Work cannot span a checkpoint. Keep submission order deterministic and avoid the clock and randomness.

The Parameter Agent example uses `policy.config.evaluationConcurrency` to bound the batch and runs selection sequentially. Keep the default `1` with the bundled single-service inference Recipe. Its application takes an exclusive resource lease. Raise the value only with an application and evaluator that support independent simultaneous measurements.

Return a JSON result to finish. To continue, return `ctx.checkpoint(state)` for `round-end` or `ctx.checkpoint('after-propose', state)` for a named handoff. The compiler collects fixed names from returned tokens. You can still declare `checkpoints` explicitly. This commits the whole JSON state and starts a fresh invocation with `ctx.resume.name` and `ctx.resume.state`. Save pending candidate references, counters and bounds explicitly. Local variables and the call stack are discarded. Resume uses the locked Policy and replays only the unfinished segment, matching calls by position, binding, input and version. If the process stops after a successful call commits, the Manager can reuse its receipt even when delivery is missing. If the process stops during a plugin operation and the outcome is unconfirmed, recovery stops to avoid repeating external effects. Check the plugin's own records before retrying. A divergent replay also stops execution.

For online changes, set `reflection: { configFile: ./reflection.yaml }` in the Recipe. For the Parameter Agent example, use the following file with the existing Agent binding.

```yaml
implementation: { config: { agentRef: agent } }
trigger: { on: after-step, step: after-propose }
targets: { policy: true }
```

Reflection edits the authorized draft `candidate/policy/policy.ts` directly. The user's source stays unchanged. The same directory contains a read-only copy of the [authoring guide](../../../skills/arsi/references/typescript-policy.md) locked for this experiment as `typescript-policy.md`. Open `inspect.json` to see the current checkpoint and binding schemas.

Use `policy_validate` and `policy_diff` to preview the edit. Before activation the Runtime runs the revised code on a copy of the current checkpoint state until it requests plugins, checkpoints again or returns a result. The preview dispatches no calls and commits no checkpoints. A failed check leaves the current version active. An accepted revision takes over the pending state in the same experiment. The preview cannot check logic that depends on future plugin results. Failures after dispatch do not trigger automatic rollback.

Keep declarations, checkpoint names, state schema and triggers fixed. The default loop trigger counts checkpoints. To grant only plugin parameter tuning, omit the Policy target. Memory is off by default for TS.

For Reflection and Memory, use a checkpoint name in an `after-step` trigger to choose when to run. Filter calls with `evidence.includeBindings` or `evidence.excludeBindings`. The `includeSteps` and `excludeSteps` filters require YAML step IDs.

Use `await ctx.session.start('round-4')` and `await ctx.session.end()` to group calls independently of checkpoints. A Policy without markers uses one default Session. `await ctx.memory.write({ id: 'plan', text: 'Check short requests.' })` appends a deterministic note. Await concurrent calls before changing Session state. See [Memory](memory.md#choose-session-boundaries-in-typescript).

The Dashboard lists source changes as `policy.ts` in the revision history. Flow and data graphs are unavailable for TypeScript Policies.

### Author with your Agent and check the result

Load the [ARSI Skill](../../../skills/arsi/SKILL.md) in your coding Agent. The packaged copy is in `dist/skills/arsi/`. Ask it to read the available plugin contracts, use relevant TS or YAML Policies as examples, write `policy.ts` and select it in the Recipe. You can also write the file yourself. An explicit `rsi.recipe/v1` Recipe must select a Policy. Running it never generates the missing file.

```sh
arsi policy check policy.ts
arsi policy check policy.ts --recipe recipe.yaml
```

The first command compiles and checks the source. The second also loads the Recipe and checks that its selected Policy matches the file, including the bindings, configuration and trust setting. Neither command runs the Policy or calls an Agent.

To check decision branches before dispatch, run a trusted TypeScript Policy with scripted replies.

```sh
arsi policy check policy.ts --recipe recipe.yaml --cases policy-cases.yaml
```

Start from the [three runnable cases](../../../skills/arsi/assets/minimal/policy-cases.yaml). Give each case a `name`, an `initialCandidate`, ordered `calls` with exact `binding`, `input` and `output`, and an `expect` object containing the top-level result fields to compare. Set `checkpoints` to the number of returned checkpoints, default zero. Use independent expectations for ties, threshold equality, a failed confirmation and no feasible candidate. Two correct algorithms can call plugins in different orders. Adjust the script to the intended order.

The check runs Policy code and validates plugin contracts without dispatching business operations or starting an experiment.

- For `proposer.grid`, each scripted reply must match the configured point, parameters, next cursor and total count. Exhaustion occurs only at the end of the grid. A case fails if it immediately repeats the same exhausted request. Use a short grid in a dedicated test Recipe to exercise exhaustion sooner.
- For `selector.metric`, the check verifies reported scores, direction, threshold, tie rules and selected references. Repeat groups need distinct measurements, a single candidate per group and the selected group's references in order. The selector rejects conflicting bounds on the same metric and statistic, including an exclusive upper bound equal to the lower bound. Group statistics and metrics absent from replies still need real evidence.
- A fresh run needs at least one operation for initialization plus each scripted call and each grid candidate commit. A case that already exceeds `budget.operations` fails. Real plugins can incur additional operations and evaluation charges.

Scripted evaluations can catch mismatched task lists or concurrency. Only a run verifies the committed measurements, producing attempts and comparison keys.

For a required comparison, add `delivery: { candidateRef: /candidateRef, measurementRef: /measurementRef, baselineMeasurementRef: /baselineMeasurementRef }` to the Recipe. Return the original's measurement on the same workload as the delivered result. A retained original may use the same measurement twice. If the Policy can legitimately return no recommendation with null references, omit the required delivery and test that branch explicitly. A verified pair alone establishes no gain.

## What a YAML Policy file contains

Policies use `rsi.policy/v1` with `rsi.recipe/v1` Recipes. The main fields are:

| Field                 | Purpose                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`       | Specify the Policy format; currently only `rsi.policy/v1` is supported.                                                         |
| `id`                  | Registered Policy ID, selected by the Recipe's `policy.id`.                                                                     |
| `description`         | Optional prose describing the flow's purpose.                                                                                   |
| `config_schema`       | Define flow parameters and their types, supplied through the Recipe's `policy.config`, such as task lists or iteration limits.  |
| `input_schema`        | Define the data needed to start the flow, supplied through the Recipe's `policy.input`, such as an initial candidate reference. |
| `input`               | Supply input defaults, which can reference the Application's initial candidate.                                                 |
| `require`             | Declare binding names and their public contracts, such as `evaluator` requiring `contract.agentbench`.                          |
| `defaults.bindings`   | Supply default plugins and configuration that the Recipe can override.                                                          |
| `defaults.memory` | Memory is on by default. Set `false` to disable it or supply a `configFile` to customize it. |
| `defaults.reflection` | Supply an optional preset with `{ configFile: ./reflection.yaml }`. Only a Recipe can enable Reflection. |
| `state_schema`        | Define shared-state fields and types when the flow needs state.                                                                 |
| `state`               | Set initial shared-state values; expressions can read `input`, `application`, and `config`.                                     |
| `steps`               | Ordered execution steps, each declaring `id` and `type`.                                                                        |
| `output_schema`       | Define the structure of the Policy's final result.                                                                              |
| `output`              | Select return values from step outputs or shared state.                                                                         |
| `partial_output` | Optional checkpoint projection. Declare `schema`, a `value` template and an optional boolean `when` (default true). |

The projection reads committed state and top-level step results. An unfinished step has `status: pending` and `output: null` here. A step with `status: unavailable` also has `output: null` and retains its `reason`. A false `when` omits the partial result. The normal `output` and its schema still apply to completed runs.

Use the optional `require.<name>.binding_schema` to constrain a binding when a Policy depends on a specific configuration. During Recipe assembly, this object Schema checks the resolved `{ plugin, config }` after overrides, plugin defaults and path resolution. For example, `policy.operator-search` fixes the delivery metric and direction while allowing a stricter improvement threshold.

An inherited resource path in `defaults.bindings` (a plugin configuration field marked `x-rsi-path`) can be a whole-scalar `${{ ... }}` expression. During Recipe assembly, `application.plugin` and `application.config` provide the validated Application binding. The expression must return a path string. Relative defaults resolve from the Policy directory. An explicit Recipe path takes precedence and resolves from the Recipe directory. Within `oneOf` and `anyOf`, fields such as a format discriminator still select the applicable branches. Path constraints such as a `.json` suffix apply to the expression result. The loader validates the complete configuration before resolving relative paths.

The Reflection preset can specify a trigger, evidence filters, a budget and scalar limits. The Recipe controls which settings and resources [Reflection](reflection.md) can edit.

## Steps and data flow

### Step types

List steps in execution order under `steps`. Each step declares `id` and `type`, followed by the parameters below:

| Type         | Purpose                                                    | How to write it                                                                                                                                                                                                                                                        |
| ------------ | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invoke`     | Call a plugin to perform one task.                         | Set `use` to a binding name from `require` and supply the call's input through `with`.                                                                                                                                                                                 |
| `state`      | Save shared state for later steps or iterations.           | Set `state` to the fields and values to update, using expressions as needed; validate and commit the whole update together. Requires serial execution.                                                                                                                 |
| `if`         | Choose a branch based on a condition.                      | Supply the condition in `if`, a required `then` block, and an optional `else` block. Each branch contains `steps` and optional `output`.                                                                                                                               |
| `foreach`    | Process each item in a collection, optionally in parallel. | Set `foreach` to the collection, `as` to the item name, `key` to a stable unique identity, and `steps` to each item's operations. `concurrency` limits how many items are processed at once and defaults to 1 (serial execution); `output` returns each item's result. |
| `loop`       | Repeat a sequence of steps.                                | Supply the loop body in `steps` and required `maxIterations`, evaluating to an integer from 0 to 100,000. Optionally use `while` to end the loop early and `output` to define its return value.                                                                        |
| `control`    | Exit a loop, skip the current iteration, or end the flow.  | Set `control` to `break`, `continue`, or `fail`; `fail` also requires `reason`.                                                                                                                                                                                        |

The Runtime enforces the [Recipe budget](configuration.md#limits-and-budgets) across the workflow.

### Read data with expressions

Use field names from the relevant Schema and step IDs declared by the Policy. For example:

```yaml
taskIds: ${{ config.taskIds }} # Configured task list
candidateRef: ${{ input.candidateRef }} # Candidate from startup input
measurementRef: ${{ steps.evaluate.output.measurementRef }} # Output of the evaluate step
bestCandidateRef: ${{ state.bestCandidateRef }} # Current shared state
```

- Expressions occupy the entire field value. `steps` can reference completed steps in the current or enclosing block.
- `concat(a, b)` joins two arrays or two strings. A string can also be combined with a finite number.
- Use `steps.<id>.status` to guard access to step output. `unavailable` exposes a `reason`. For a `partial` `foreach`, read successful items by index.
- `application.initialCandidate` identifies the initial candidate. `application.config` provides the validated Application configuration. `loop.index` is the current iteration index. On resume, Application configuration changes must preserve the initial state values derived from that configuration.

Use serial step IDs when configuring `after-step`. The Runtime records business calls and exposes tools for the [selected library](memory.md). The Policy needs no Memory state or output field.

### Shared state and parallel execution

- Declare fields with `state_schema`, initialize them with `state`, and update them through `state` steps. Every expression in one update reads the state before that update.
- Parallel `foreach` branches return results through their own `output`; later serial steps aggregate them and update shared state. State updates and runtime evolution triggers require serial execution.
  - `if` and `foreach` outputs are evaluated inside their blocks; a `loop` output is evaluated after the loop ends.
  - Save loop-local data that must be retained in shared state, and initialize values for the zero-iteration case.

## Write a baseline evaluation Policy

The following Policy receives a candidate and task list, calls the Evaluator once, and returns a measurement reference. Choose where to save the file according to the registration method in the next section.

```yaml
# Protocol version used by this Policy file.
schemaVersion: rsi.policy/v1
# Registered Policy ID, selected through the Recipe's policy.id.
id: policy.baseline-check

# Define flow parameters supplied through the Recipe's policy.config; require a task list here.
config_schema:
  type: object
  properties:
    taskIds:
      type: array
      minItems: 1
      items: { type: string, minLength: 1 }
  required: [taskIds]
  additionalProperties: false

# Define startup input: the candidate reference to evaluate.
input_schema:
  type: object
  properties:
    candidateRef: { type: string, minLength: 1 }
  required: [candidateRef]
  additionalProperties: false

# Define the final Policy result: the measurement reference produced by evaluation.
output_schema:
  type: object
  properties:
    measurementRef: { type: string, minLength: 1 }
  required: [measurementRef]
  additionalProperties: false

# Default to evaluating the candidate created during Application initialization.
input:
  candidateRef: ${{ application.initialCandidate }}

# Declare the evaluation contract required by the evaluator binding.
require:
  evaluator:
    contract: contract.agentbench

# Default evaluation plugin and 3600-second task timeout; the Recipe can override both.
defaults:
  bindings:
    evaluator:
      plugin: evaluator.agentbench
      config:
        run:
          timeoutSeconds: 3600

# Evaluate once, passing the input candidate and configured task list to evaluator.
steps:
  - id: evaluate
    type: invoke
    use: evaluator
    with:
      candidateRef: ${{ input.candidateRef }}
      taskIds: ${{ config.taskIds }}

# Return the measurement reference produced by the evaluate step.
output:
  measurementRef: ${{ steps.evaluate.output.measurementRef }}
```

## Register a Policy

A Recipe resolves a Policy file by its registered ID. Built-in Policies are already registered by the framework and ready to use. Register new Policies through an extension entrypoint loaded by the installed CLI.

> When maintaining built-in framework Policies, you can place files in `src/policies/`, add them to the Policy file list in the [built-in registration file](../../../src/runtime/builtins.ts), and run `pnpm build` to build them with the framework.

1. Save the example above as `~/.arsi/plugins/my-extension/policy.yaml`.

2. Create `index.mjs` beside it, exporting `register(registry)` to register the Policy ID and file path:

   ```js
   import { fileURLToPath } from 'node:url';

   export function register(registry) {
     registry.registerPolicy(
       'policy.baseline-check',
       fileURLToPath(new URL('./policy.yaml', import.meta.url)),
     );
   }
   ```

3. At startup, the CLI scans the immediate subdirectories of `~/.arsi/plugins/` in directory-name order, loads each directory's `index.mjs`, and calls `register(registry)`, with no extra arguments needed.
   - The registered ID must match `id` in `policy.yaml`. Runtime reads and validates the Policy when loading a Recipe.

   - If the Policy uses a custom contract, register the corresponding plugin or contract before loading it. One entrypoint can register multiple plugins and Policies; if one already exists, add the registration code to its existing `register` function.

   - **To keep an extension in your project or another location, use `--plugin-dir ./my-extension` to select the extension directory containing `index.mjs`.**
     - Relative paths resolve against the command's working directory; repeat the option for multiple directories.

### Configure the Recipe and run

#### Step 1: Select the Policy in the Recipe

Keep the Application from [Getting started](../getting-started.md) and retain only `evaluator` under the Recipe's `bindings`.

Replace the whole Recipe `policy` section with:

```yaml
policy:
  id: policy.baseline-check
  config:
    taskIds: [terminal-bench/formal-crypto]
```

The example Policy's `input` already defaults to the Application's initial candidate, so the Recipe can omit `policy.input` here.

#### Step 2: Validate and run

With the extension in `~/.arsi/plugins/my-extension/`, use the installed CLI directly from the working directory containing `my-experiment/`:

```sh
arsi doctor my-experiment/recipe.yaml
arsi run my-experiment/recipe.yaml --id baseline-01
```

If the extension is elsewhere, such as `my-extension/` under the working directory, pass the same extension directory when validating, running, and resuming:

```sh
arsi doctor my-experiment/recipe.yaml --plugin-dir ./my-extension
arsi run my-experiment/recipe.yaml --id baseline-01 --plugin-dir ./my-extension
```

See [Register the plugin](writing-plugins.md#step-2-register-the-plugin) for more loading details. Before changing a Policy used by an unfinished experiment, check the [recovery requirements](running-experiments.md#cancellation-and-resume).
