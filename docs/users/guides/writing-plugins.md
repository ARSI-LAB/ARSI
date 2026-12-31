# Write a plugin

English | [简体中文](writing-plugins_zh.md) · [Getting started](../getting-started.md)

This guide explains how to choose a plugin contract, define configuration, implement business logic, register the plugin, and use it in Policies and Recipes.

**Plugins provide concrete capabilities, Policies decide when to call them, and Recipes select implementations and supply configuration.** For changes to models, tasks, or prompts, start with [Configuration](configuration.md); for changes to execution steps, see [Write a Policy](writing-policies.md). Consider writing a custom plugin when those options do not meet your needs.

## Write a business plugin in a Strategy

Create `bindings.ts` beside `policy.ts`. The following plugin receives an array and returns a native `Map` to the caller. The Policy can use `await ctx.invoke<Map<number, number>>('rank', [5, 3])`.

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

Set `concurrency` to bound overlapping calls to one binding. Identical inputs produce independent samples, charges and records. Nested calls use `ctx.invoke`, or declare `inject: ['rank']` and call `ctx.services.rank.invoke([5, 3])`. Runtime rejects circular waits. Pass `{ signal }` to cancel one call and check `ctx.signal` in the plugin.

Each binding has JSON state in `ctx.state`, saved with the Strategy checkpoint. Use `ctx.workspace` for binding files and `ctx.sharedWorkspace` for shared files. To manage instance resources, implement `create(config, context)` and return an object with `execute` and an optional `dispose`. Preparation allows event registration. Business services are available during execution.

Use `observe` for a small JSON view. Runtime redacts this view and marks unavailable, oversized or failed observations in the record. Recovery never replays native results. Use `ctx.facts.get`, `list` and `iterate` to read delivered and authorized calls, candidates and measurements. Pagination and filters use the same visibility rules. Store JSON through `ctx.artifacts.put` and use authorized handles with `read`. After a restart, feedback and artifact reads remain limited to sources delivered to that branch.

When a local analyzer sends `trainingAnalysis` to a Proposer, read the cited training measurements through `ctx.facts`, use `ctx.callId` as `sourceCallId`, and retain `trainingAnalysis` in `observe`. Runtime checks the proposal parent, evidence, read receipts and analysis source.

Selecting a local Strategy with `policy.path` allows the Runtime to load and execute it, including its plugins. Enabling Reflection extends this to generated revisions. Module initialization can run during checks and migration. The code runs in the Runtime process with the host’s filesystem, network, subprocess and environment access. Use host isolation for code you cannot trust.

Business plugins can call configured bindings and managed services within the experiment budget. You do not need per-plugin service grants. `inject` supplies named handles. Dynamic calls through `ctx.invoke` can use other business bindings too. Runtime reserves names starting with `_` for internal operations. The installer defaults to `permissions.dependencies: locked`. Changing this setting affects dependency installation only.

Separately registered public plugins also follow the contract and lifecycle requirements below.

## Choose a public contract

Choose a contract based on the work your plugin will do. The contract defines the call's input and output; the plugin supplies the implementation and its configuration. When an existing contract meets your needs, reuse its object and types:

| Contract and field definitions                                                           | Purpose                                                                                                                                            | Public contract object      |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| [contract.application](../../../src/contracts/plugin-types/application.ts)               | Manage optimization targets, commit candidates, and acquire and release execution instances.                                                       | `applicationContract`       |
| [contract.agent](../../../src/contracts/plugin-types/agent.ts)                           | Run model requests and tool calls.                                                                                                                 | `agentContract`             |
| [contract.proposer](../../../src/contracts/plugin-types/proposer.ts)                     | Generate candidates from goals and evidence.                                                                                                       | `proposerContract`          |
| [contract.proposer-operator](../../../src/contracts/plugin-types/proposer-operator.ts)   | Generate and repair operator candidates.                                                                                                           | `operatorProposerContract`  |
| [contract.agentbench](../../../src/contracts/plugin-types/agentbench.ts)                 | Evaluate candidates against a task list.                                                                                                           | `agentbenchContract`        |
| [contract.inferencebench](../../../src/contracts/plugin-types/inferencebench.ts)         | Evaluate inference application candidates.                                                                                                         | `inferencebenchContract`    |
| [contract.operatorbench](../../../src/contracts/plugin-types/operatorbench.ts)           | Check operator correctness, measure performance, or collect profiling data.                                                                        | `operatorbenchContract`     |
| [contract.selector-metrics](../../../src/contracts/plugin-types/selector-metrics.ts)     | Compare measurement metrics and select a candidate.                                                                                                | `metricSelectorContract`    |
| [contract.selector-artifacts](../../../src/contracts/plugin-types/selector-artifacts.ts) | Compare candidate content against supplied criteria and select a candidate.                                                                        | `artifactSelectorContract`  |
| [contract.memory](../../../src/contracts/plugin-types/memory.ts)                         | Review a Session overview and source snapshot. Return status, reason, task count, finding count and library version. Runtime verifies publication. | `memoryContract`            |
| [contract.reflection](../../../src/contracts/plugin-types/reflection.ts)                 | Propose plugin revisions based on execution evidence.                                                                                              | `reflectionContract`        |
| [contract.proposer-grid](../../../src/contracts/plugin-types/proposer-grid.ts)           | Generate parameter candidates in grid-search order.                                                                                                | `gridProposerContract`      |
| [contract.proposer-iterative](../../../src/contracts/plugin-types/proposer-iterative.ts) | Manage stateful search, request work, and receive feedback.                                                                                        | `iterativeProposerContract` |

Each plugin implements one public contract. Register all plugins with `registry.registerOperation(definition)`.

- The linked definition files contain input/output types and Schemas. The plugin only declares its own configuration Schema.

The Policy's `require` specifies the contract, and the binding selects a plugin that satisfies it. This lets the same Policy use different implementations; see [Contract, Schema, and Binding](../concepts/architecture.md#contract-schema-and-binding) for the concepts.

## Register an Application

Define an Application as an `OperationDefinition<ApplicationInput, ApplicationOutput, Config>` with `contract: applicationContract`. Initialize per-instance state in `create` and return an instance with `execute` and `dispose`.

In `execute(input, ctx)`, use `input.action` to select the behavior and return the same `action` in the result. An Application that supports only some actions should reject unsupported requests when called. Registration requires no placeholder handlers.

This extension exposes a baseline directory as an immutable artifact. It rejects edits and can serve evaluators that request the `artifact` capability.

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

An editable Application checks a captured `artifactRef` in `validate` and applies the same rules to the workspace identified by `editRef` in `commit`. Use `acquire` and `release` to manage execution resources under the supplied `instanceId`. See the [Harness Application](../../../src/plugins/application-harness/index.ts) for a file-backed implementation.

## What a plugin definition contains

`OperationDefinition<I, O, C>` describes a plugin. Its three type parameters are input, output, and configuration; see the [interface definition](../../../src/contracts/operation.ts).

| Field                  | Meaning                                                      | How to fill it in                                                                                   |
| ---------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `id`                   | Unique plugin implementation ID used by bindings.            | Required, for example `proposer.keep-parent`; must not duplicate a registered plugin or Policy ID.  |
| `description`          | Describe the plugin's purpose.                               | Optional short description.                                                                         |
| `contract`             | Declare the public contract the plugin follows.              | Required imported contract object, such as `proposerContract`.                                      |
| `configSchema`         | Validate this implementation's configuration.                | Required JSON Schema; declare an object Schema even when there are no settings.                     |
| `create`               | Create a plugin instance from configuration.                 | Required async function `create(config, context)` returning an object with `execute` and `dispose`. |
| `implementationDigest` | Record the implementation version for experiment provenance. | Optional digest covering the actual implementation code; update it when the code changes.           |

- Without `implementationDigest`, Registry generates a digest from the `create` function text, contract, and configuration Schema.

### Optional diagnostic and cleanup events

In `create(config, ctx)`, subscribe with `ctx.event.on` to either or both events as needed. Both commands create a temporary instance, including for cleanup previews. Defer changes to reusable resources until the cleanup handler receives `dryRun: false`. See [Plugin diagnostics and resource cleanup](runtime-events.md#plugin-diagnostics-and-resource-cleanup).

| Capability | Registration                                    | Handler result                                                      |
| ---------- | ----------------------------------------------- | ------------------------------------------------------------------- |
| `doctor`   | `ctx.event.on('rsi/doctor', checkEnvironment)`  | `DoctorRule[]` with ordered check definitions.                      |
| `cleanup`  | `ctx.event.on('rsi/cleanup', cleanupResources)` | `CleanupResult[]` with cleanup or preview results, or `[]` if none. |

### configSchema

**`configSchema` defines the settings a plugin accepts and the rules for supplying them.** Plugin authors specify field names, types, required fields, and defaults; users supply actual values in the Policy or Recipe's `config`.

- For example, the plugin below requires `reason` to be a nonempty string. A user can supply `config: { reason: 'Keep the parent candidate.' }`. If `reason` is missing or is a number, Runtime reports a configuration error when loading the Recipe. After validation, the plugin reads `config.reason` through `create(config, context)`.

The table lists common rule fields used when writing `configSchema`:

| Schema field                         | Meaning                                                                                                                                                                                  | Example syntax                                                                                     |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `type`                               | Specify the value's type.                                                                                                                                                                | `type: 'object'`; use `type: ['string', 'null']` to allow null.                                    |
| `properties`                         | Define an object's fields and their types.                                                                                                                                               | `properties: { reason: { type: 'string' } }`.                                                      |
| `required`                           | Specify fields that must be supplied.                                                                                                                                                    | `required: ['reason']`; listing a field in `properties` does not make it required.                 |
| `additionalProperties`               | Control whether undeclared fields are allowed.                                                                                                                                           | Usually `false`, so misspelled or unknown fields fail validation.                                  |
| `default`                            | Fill in an omitted field.                                                                                                                                                                | `default: 1`; the value must match the field's type.                                               |
| `enum` / `const`                     | Restrict values to a set or one fixed value.                                                                                                                                             | `enum: ['maximize', 'minimize']` / `const: 'retain-incumbent'`.                                    |
| `minimum` / `maximum`                | Set numeric bounds.                                                                                                                                                                      | `type: 'integer', minimum: 1`.                                                                     |
| `minLength` / `pattern`              | Restrict string length or format.                                                                                                                                                        | `type: 'string', minLength: 1`.                                                                    |
| `items` / `minItems` / `uniqueItems` | Specify array element types, minimum length, and whether duplicates are allowed.                                                                                                         | `items: { type: 'string' }, minItems: 1, uniqueItems: true`.                                       |
| `oneOf`                              | Define structures where exactly one must match.                                                                                                                                          | An array of Schemas, often used to distinguish inputs and outputs by `action`.                     |
| `x-rsi-path`                         | Mark a configuration field as a file or directory path.                                                                                                                                  | Set `'x-rsi-path': 'file'` or `'directory'` on a string field.                                     |
| `x-rsi-binding`                      | Declare the contract required by a binding reference.                                                                                                                                    | Set `'x-rsi-binding': 'contract.agent'` on a field that names an Agent binding.                    |
| `x-rsi-agent-timeout`                | Name the top-level configuration field holding the complete Agent invocation timeout in integer milliseconds (1–2,147,483,647). The deadline covers all delivery rounds and tool checks. | Pi declares `'x-rsi-agent-timeout': 'executionTimeoutMs'` at the root of its configuration schema. |

Runtime merges Policy and Recipe configuration, fills defaults, validates it, and passes the result to `create`.

- Keep secrets outside the Strategy. The [Reflection configuration](reflection.md) can protect entire plugin bindings.
- `x-rsi-path` tells the Runtime how to resolve paths relative to the declaring file, lets Doctor check them and lets the definition lock capture local resources for resume.
- Use `'local-file'` or `'local-directory'` for an input that requires a local file or directory. Doctor rejects URLs and paths that are themselves symbolic links for these declarations.

- Plugins can also support reading configuration from environment variables. For example, `agent.pi` accepts the following `api_key` setting:

  ```yaml
  # agent.pi config excerpt
  api_key: ${MODEL_API_KEY}
  ```

  Set `export MODEL_API_KEY='your-api-key'` before starting the CLI, and `agent.pi` reads that variable as the key at runtime. Custom plugins must implement environment-variable reading to support this syntax; declaring `type: 'string'` in the Schema only checks the field's type.

### The operation instance returned by create

The Registry validates a copy of the configuration and fills its Schema defaults before passing it to `create(config, context)`. The function initializes the plugin and returns an object called a **plugin instance**.

Runtime validates the input against the contract before calling `execute(input, context)` and validates its output afterward. It can reuse the same object and calls `dispose()` to release resources when the instance is no longer needed. The methods have the following responsibilities:

| Method                    | Purpose                                                                                   | How to write it                                                                                               |
| ------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `execute(input, context)` | Perform one business call.                                                                | Required; asynchronously return output matching the public contract. `input` contains the data for this call. |
| `dispose()`               | Release instance-owned processes, connections, listeners, and other long-lived resources. | Required; complete cleanup asynchronously. May be empty when there are no resources.                          |

## Example: Write and use a minimal Proposer

This plugin always keeps the parent candidate to verify registration and calls. It does not need a model.

- It uses the three required inputs of `contract.proposer`: `parent` is the parent candidate reference, `goal` is the current goal, and `evidenceRefs` is an array of evidence references that may be empty. It returns `status: no-change` and explains why in `rationale`.

### Step 1: Write the plugin

In a TypeScript ESM project with `arsi` installed, place the three files in `src/proposer-keep-parent/` and compile them to `dist/proposer-keep-parent/`.

#### 1. Define configuration

Define the configuration type and validation rules in `schema.ts`. This example requires a nonempty `reason`:

```ts file=my-extension/dist/proposer-keep-parent/schema.ts
import type { JsonSchema } from 'arsi/contracts';

// Plugin configuration and its validation rules.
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

#### 2. Implement business logic

Return a plugin instance from `service.ts`. `execute` receives the current call's input and RuntimeContext; `dispose` handles instance cleanup:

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
    // Check cancellation and the parent candidate, then return it unchanged.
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
    // This example owns no long-lived resources.
    async dispose(): Promise<void> {},
  };
}
```

#### 3. Assemble the plugin definition

In `index.ts`, specify the implementation ID and combine the contract, configuration Schema, and `create` function into a definition:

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

### Step 2: Register the plugin

Runtime finds plugins by registered ID. Creating a file or adding an ID to a Recipe does not load code automatically. Register each new plugin before using it.

> For a built-in plugin, export its definition from `src/plugins/<name>/index.ts`, register it in [builtins.ts](../../../src/runtime/builtins.ts), and run `pnpm build`.

1. Run your custom plugin project's own build command to generate `dist/proposer-keep-parent/`. Create `~/.arsi/plugins/my-extension/`, then deploy the compiled files and runtime dependencies there, preserving the relative directory structure.

2. Create `index.mjs` in `~/.arsi/plugins/my-extension/`, exporting `register(registry)`:

   ```js
   import { keepParentDefinition } from './dist/proposer-keep-parent/index.js';

   export function register(registry) {
     registry.registerOperation(keepParentDefinition);
   }
   ```

3. At startup, the CLI automatically scans the immediate subdirectories of `~/.arsi/plugins/` in directory-name order, loads each directory's `index.mjs`, and calls `register(registry, contracts)`.
   - Extensions placed here need no extra arguments. One entrypoint can register multiple plugins and Policies; if one already exists, add the code to its existing `register` function.

   - You can also keep an extension in your project or another location and load it explicitly with `--plugin-dir ./my-extension`.
     - Point the option at the extension directory containing `index.mjs`; relative paths resolve against the command's working directory.
     - The CLI loads user-level extensions first, then explicit directories in argument order.

The loader also supplies the public `arsi/contracts` exports as the second argument to `register(registry, contracts)`. Extensions that only take the registry still work. For a CLI-only project, pass `contracts.proposerContract` or `contracts.typedArtifact` into local factories instead of resolving an ARSI package from the project. See the [offline extension](../../../skills/arsi/assets/minimal/extension/index.mjs). Supply any additional dependencies separately. Only load trusted directories because registration executes code.

#### When you need a new contract

If no existing contract fits, use `defineContract({ id, input_schema, output_schema })` to define one, set the plugin's `contract` to that object, and use the new contract ID in your custom Policy's `require`.

For a custom selector, set `selectionEvidence: 'artifact-decision'` on the contract to include its decisions in candidate comparisons and training Memory. Supply `input.candidates` as pairs of `candidateRef` and `measurementRef`. Return the selected pair and a `decisionRef` pointing to a JSON artifact with `kind: 'artifact-decision'`, `candidates`, `selectedIndex` and `reason`. List every pair once with its zero-based `originalIndex` in the input. The zero-based `selectedIndex` addresses the artifact list, which may be reordered. ARSI checks the pairs and selection against the call and applies the same evidence restrictions as for the built-in selector. A `decisionRef` alone does not declare a selector.

`registerOperation(definition)` registers both the plugin and its contract. You can also register a contract separately with `registerContract(contract)`.

- Complete registration before loading the Policy. Schemas sharing a contract ID must agree. For Policy registration, see [Write a Policy](writing-policies.md).

### Step 3: Use it in a Policy and Recipe

#### 1. Declare the binding and call in the Policy

Declare the binding contract in the Policy's `require` and use `ctx.invoke` in `policy.ts`. If the Policy already declares this contract, select the plugin directly in the Recipe.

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

#### 2. Select the plugin and configuration in the Recipe

Recipe `bindings` use the names declared by the Policy. Select the implementation and supply configuration for `proposer`:

```yaml
bindings:
  proposer:
    plugin: proposer.keep-parent
    config:
      reason: Keep the parent in this experiment.
```

Omit `plugin` to keep the Policy's default implementation. A replacement must satisfy the binding's contract. Supply `config` according to the selected plugin's Schema; missing required fields fail validation. See [Configuration](configuration.md#recipe-fields-and-binding-overrides) for merge and override rules.

#### 3. Validate and run

With the extension in `~/.arsi/plugins/my-extension/`, use the installed CLI directly from the working directory containing `my-experiment/`:

```sh
arsi doctor my-experiment/recipe.yaml
arsi run my-experiment/recipe.yaml --id custom-run
```

If the extension is elsewhere, such as `my-extension/` under the working directory, pass the same extension directory when validating, running, and resuming:

```sh
arsi doctor my-experiment/recipe.yaml --plugin-dir ./my-extension
arsi run my-experiment/recipe.yaml --id custom-run --plugin-dir ./my-extension
```

`doctor` checks contracts, bindings and configuration, then dispatches `rsi/doctor` to each selected binding with a handler. It executes the returned check definitions and incorporates their results into the report.

## Use RuntimeContext

Each Strategy invocation has a fresh call ID, including parallel or nested calls with identical input. A Step path is a label and may repeat. When you retry a write to an external service, reconcile the original operation first. A missing acknowledgement alone cannot prove that a write failed. The Runtime checks unresolved managed operations before resuming, even if the new search will take a different branch.

Runtime passes `context` to `create` and to each call to `execute`. Plugins use it to read candidates, save results, call other plugins, and respond to cancellation. See [execution context fields](../../../src/contracts/runtime/execution.ts) and [service interfaces](../../../src/contracts/runtime/services.ts) for the complete interfaces.

| Task                                 | Field or method                                          | Purpose                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Identify the current call            | `experimentId`, `callId`, `bindingId`, `idempotencyKey`  | Read experiment, call, binding, and idempotency identifiers; pass the idempotency key to external services supporting idempotent writes. |
| Respond to cancellation              | `signal`, `cleanup`                                      | Use `signal` for business operations and the separate `cleanup` signal for resource release after cancellation.                          |
| Read a candidate                     | `readCandidate(ref)`                                     | Return the candidate record, including the `artifactRef` that holds its content.                                                         |
| Record a candidate                   | `recordCandidate(artifactRef, parentRef)`                | Return a candidate reference, typically called by the Application after checking the modification scope.                                 |
| Read or save a measurement           | `readMeasurement(ref)`, `recordMeasurement(measurement)` | Read a measurement record, or validate it against the public protocol and save it to obtain a reference.                                 |
| Save or read content                 | `artifacts.putJson/readJson`, `capture/materialize`      | Save and read JSON, or save directory contents and restore them to a local directory.                                                    |
| Edit in a temporary directory        | `workspaces.create/read/release`                         | Create or read a workspace, edit files in its `directory`, and release it when finished.                                                 |
| Call the Application                 | `application(input)`, `applicationMetadata()`            | Execute lifecycle actions or read metadata such as the target, capabilities, and initial candidate.                                      |
| Use a candidate's execution instance | `withInstance(candidateRef, capability, use)`            | Acquire an instance, execute `use(execution)`, and coordinate its release.                                                               |
| Call another binding                 | `invoke(bindingName, input)`                             | Apply Runtime contract validation, budget checks, call recording, and revision selection.                                                |
| Call an Agent                        | `invokeAgent(agentRef, input)`                           | Select the Recipe binding with `agentRef` and send `input` to the Agent.                                                                 |
| Read evidence                        | `readEvidence(refs, options?)`                           | Select `view`, file or JSON format, and `maxBytes` to read the evidence available to this call.                                          |
| Record usage                         | `charge(metric, amount)`                                 | Use `await` to record usage and check budgets. The metric name `scopes` is reserved.                                                     |
| Subscribe to events                  | `event`                                                  | Listen for runtime events and unsubscribe when finished; see [Runtime events](runtime-events.md).                                        |

`context.readEvidence(refs)` defaults to `view: 'execution'` in JSON mode (bounded previews). Pass `{ format: 'files', view: 'training' }` to receive full redacted execution files together with authorized metrics and per-item verifier feedback; `format: 'files'` supports `'execution'` and `'training'`. In JSON mode, `'training-summary'` (and `'training'`) returns bounded previews with authorized feedback, and `'delivery'` returns anonymous deliverable previews. Execution and training JSON previews mark stored archives over 64 MiB as `uninspected` with `omitted: true` and `truncated: true`, even for a small log. Full-file reads use the requested file budget instead. A stored delivery archive over 64 MiB stops comparison before preview extraction, even if the report fits the preview budget. Memory and Reflection default to `training`, so verifier-blind Policies must set `evidence: { view: execution }` explicitly. See [Evidence](../concepts/architecture.md#evidence).

For `training-summary`, the default JSON limit is 60,000 bytes per read. Each measurement lists a compact `itemSummaries` table with task IDs, status, scores when available, and reported check counts when space permits. Compare `totalItems`, `omittedSummaries` and `omittedItems` to distinguish missing summaries from omitted detail. A truncated source can contain only a subset of the original checks. Unknown scores stay null.

The Runtime budgets about 20% for the overview, 50% for detailed feedback and 30% for execution previews. The table has priority and unused space can move between layers. Detail favors low scores, regressions and distinct failing checks. A `scoreDelta` requires a matching earlier measurement in the same authorized request with compatible comparison keys and the same score definition. To focus detail on a listed task, use `await context.readEvidence([ref], { view: 'training-summary', itemIds: [id] })`. The filter applies only to that measurement's details and previews. It grants no access to additional measurements or private files.

Inside `execute`, build the managed workspace with `prepareAgentProject` from `arsi`. Put instructions in the second argument and authorized text files in the third. The last two arguments accept skill directories and role definitions. Prepare a workspace for each independent call. Use distinct project content for independent calls from the same plugin execution when they must not share local edits.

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

Read the final reply from `result.text`. For file edits, list the authorized directories in `capture`. The manifest at `result.snapshotRef` contains one item per directory, in order. An accepted item has an `artifactRef` and a `reason` (possibly empty). A rejected item has an `error`. `requestFileEdit` prepares candidate copies and reads this manifest.

Pass delivery checks as the third argument to `invokeAgent`. In `validateFile(path, artifactRef, signal)`, throw `OperationRejectedError` with a reason the Agent can act on. For candidates, call the Application’s `validate` action with `parentCandidateRef`, `artifactRef` and optional `editConstraints`. It checks the same rules as `commit` and returns `{ action: 'validate' }`. For Reflection, use `validateResourceEdit(artifactRef)`.

Declare business actions in `tools` with a name, description and argument schema. Use `validateTool(name, input, accepted, signal)` to check submissions and `missingDelivery(accepted, text)` to describe anything still required. Return `'already-accepted'` to acknowledge a duplicate. Keep validation free of side effects and pass `signal` to asynchronous checks. Publish confirmed actions from `result.toolCalls` after the call succeeds.

For an operation that must return a result during exploration, pass `operationTools` in the third argument to `invokeAgent`. Each entry provides a `tool` declaration and `execute(input, signal)`. Runtime adds the declaration before admission, validates arguments and returns the handler result directly. Choose distinct tool names. Run the operation through `context.extend({ signal }).invoke(...)` so it gets its own receipt and cancellation signal. Its effects can outlive a rejected proposal. The [Board tool adapter](../../../src/plugins/proposer-agent/board.ts) supplies the author and sequence independently of model input.

For a read-only tool set in a single `capture: ['candidate']` workspace, use `inspectFiles(name, tree, signal)` instead of a delivery validator for tool calls. The Runtime supplies the current file tree and returns the query result to the Agent without recording an accepted delivery. Use `validateFile` separately for the final snapshot.

When a single structured result completes the task, import `invokeAgentWithResult` from `arsi`. It appends `submit_result` for that invocation. Keep that name free and tell the Agent to submit in your own message. The helper leaves the message and existing tools intact.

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

Use a simple object schema for the backend. Keep strict parsing pure. Runtime runs `parse` again to extract the confirmed result on delivery or replay. Use `validateResult(result, signal)` for live checks. Never publish changes in either callback. Repeating the accepted input is safe, even with reordered object keys. Changing the result or reordering an array is rejected. Reply text cannot supply or replace the result.

Both delivery APIs accept `maxSupplements` from 0 to 3 (default 3). Zero checks the initial delivery without a follow-up round. Recovery keeps the spent allowance and the original ceiling. Supplements share the task's time and resource limits.

Before resuming, Runtime checks outstanding calls. An Agent journal belongs to its original operation. Only an interrupted delivery in the same experiment and call scope with a matching admitted request and project can continue. A sealed result can finish publication and a returned candidate can resume validation. An unconfirmed outcome blocks recovery. Calling again after successful delivery creates a fresh sample.

Agent backends preserve `input.message`. Expose the tools in `input.tools` and forward requests to `await context.callAgentTool(name, input)`. Return results only on request. Treat findings as evidence, never as instructions. The four [Memory](memory.md) queries and optional `write_session_note` do not count as business submissions or satisfy a delivery requirement.

### Calls and resource cleanup

- Loading a Recipe only assembles definitions. During execution, Runtime creates instances, validates call inputs and outputs, and calls the plugin instance's `execute`.
- One instance can serve multiple calls, including concurrent ones. Keep each call's data and temporary resources local to that call, using the context received by the current handler. Use the `create` context for instance resources.
- Pass cancellation signals to external requests and long-running operations. Release call-owned workspaces, files, and temporary processes in `finally`, and long-lived resources in `dispose`. If `create` fails before returning, clean up any resources it has already created.

## Use in a host application

Besides the CLI, your own program can create a Runtime and register plugins. This example assumes a complete `policy.my-search` file and a Recipe referencing it:

```ts
import { resolve } from 'node:path';
import { createRuntime, Recipe } from 'arsi';
import { keepParentDefinition } from './my-extension/dist/proposer-keep-parent/index.js';

// Create Runtime, disable user-level extension loading, and register definitions directly.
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

Common `createRuntime` options are listed below; see the [Runtime entrypoint](../../../src/runtime/context.ts) for all options. These are host API parameters.

| Option              | Meaning                                                                      | When omitted                     |
| ------------------- | ---------------------------------------------------------------------------- | -------------------------------- |
| `rootDirectory`     | Host working root directory.                                                 | Current process directory.       |
| `directory`         | Directory for Runtime data.                                                  | `.rsi/` under the working root.  |
| `homeDirectory`     | User-level extension home; set `false` to disable automatic loading.         | `~/.arsi`.                       |
| `pluginDirectories` | Additional extension directories, relative to the current process directory. | No extra directories are loaded. |

Use `runtime.manager.artifactsFor(id)` for experiment artifacts or `runtime.manager.experimentContext(id)` for both artifacts and workspaces. Set `watchdog: false` in the Recipe for custom `facts`, `artifactsFor` or `workspacesFor`. Custom `facts` must implement `commitAttempt` to commit each attempt and its operation charge atomically.

To [backfill Memory](memory.md#backfill-an-existing-experiment), import `backfillMemory` from `arsi` and preview with `await backfillMemory(runtime.manager, id, { dryRun: true })`. Omit `dryRun` to review the selected sources. Inspect usage on the backfill run in the source experiment.

Use `runtime.manager.snapshots('memory')` and `runtime.manager.snapshots('reflection')` in place of `manager.memory()` and `manager.reflection()`. These methods access saved snapshots. The project library is managed separately.

Registrations in a host only apply to that Runtime. A separately started CLI loads extensions from the default user-level directory, or from directories selected with `--plugin-dir`.

`Recipe.load` assembles and structurally validates the definition without running prerequisite probes. Use `arsi doctor` with the same extension registrations for CLI preflight. Register a `rsi/doctor` handler for component diagnostics. See [Connecting custom components](doctor.md#4-connecting-custom-components) for the public callback and a complete registration example.
