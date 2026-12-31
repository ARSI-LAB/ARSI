# Write and revise an ARSI TypeScript Policy

## Initial authoring in the user's workspace

1. [Design the search](policy-design.md) and select plugins by contract. Write `policy/policy.ts` or adapt the [minimal Policy](../assets/minimal/policy/policy.ts). Its [Recipe](../assets/minimal/recipe.yaml) uses an extension to register the directory. To select your own local directory, set `policy: { path: ./policy }` in `recipe.yaml`.
2. Review the code, dependencies and resource paths first. Checking a directory, inspecting a Recipe and running diagnostics can execute module initialization code with the host process's permissions.
3. Run `arsi policy check policy --recipe recipe.yaml` and `arsi recipe inspect recipe.yaml`. Supply the same plugin directories on both commands and on launch. To check the directory alone, run `arsi policy check policy`.
4. Check ties, infeasible candidates and stopping rules using the [example cases](../assets/minimal/policy-cases.yaml). Run `arsi policy check policy --recipe recipe.yaml --cases policy-cases.yaml` with the same plugin directories. Match replies by binding and input. Supply scalar metrics and comparable workload keys so the configured metric selector can compute each decision. Cases test the orchestration under controlled inputs.

## Compose the calls

Inspect the chosen operation's `input_schema` and `output_schema`. Pass only the declared fields. Supply experiment settings in the Recipe. Policies can use TypeScript and Node.js APIs with the host process's permissions. The separate `permissions.dependencies` setting controls dependency installation and defaults to `locked`. Invoke business plugins through their declared bindings and let the Runtime manage experiment records.

- Measure `ctx.application.initialCandidate` first. `contract.agentbench` needs a `candidateRef` and `taskIds`. `contract.inferencebench` needs a `candidateRef`. Both return a `measurementRef`. Use comparable workloads and keep each candidate paired with its measurement.
- For fixed JSON settings use `proposer.grid` with `contract.proposer-grid`. Configure `path` and `searchSpace` on the binding. Start with `{ parent: ctx.application.initialCandidate, cursor: 0 }`, advance to `nextCursor` and stop at `exhausted` or the agreed cap, even if no point qualified. Reuse an identical baseline reference on the same workload.

- For edits via `contract.proposer`, supply `parent`, `goal` and `evidenceRefs`. Handle `created`, `no-change` and any requested `batch`. Bound the number of evaluations including every candidate in a batch.
- With `selector.metric`, pass `incumbentMeasurementRef` and `candidateMeasurementRef`. For hard constraints compare the baseline to itself to check `candidateFeasible`. If it fails, keep the best feasible pair empty. The first feasible candidate can win even if its objective trails an infeasible baseline. Thereafter require `accepted`. If none qualify, return an explicit outcome with null winning references. Keep rollback to a known baseline separate from recommending it.
- For held-out confirmation, freeze the finalist, measure it and the original on the same reserved set, then apply the agreed release rule. Keep development and confirmation scores separate. For required comparisons, set `delivery.baselineMeasurementRef` to the output pointer for the original’s held-out measurement. Return top-level `candidateRef` and `measurementRef` for the actual winner, the baseline references and a useful decision reason. Retain the measurement matching the returned candidate even after a veto or tie.

## Authoring rules

In `policy.ts`, import `definePolicy` from `arsi/policy` and export its result as the default. Declare the Policy's `id`, `description`, `inputSchema`, `outputSchema`, `configSchema` and initial `defaults` as needed. List the contracts used by direct and indirect calls in `require`. Use ordinary TypeScript functions and local modules for control flow. Use `bindings.ts` to configure business plugins.

```ts
import { definePolicy } from 'arsi/policy';

export default definePolicy({
  id: 'policy.measure-baseline',
  require: { evaluator: 'contract.agentbench' },
  state: { measurementRef: '' },
  async run(ctx) {
    const candidateRef = ctx.application.initialCandidate;
    if (!ctx.state.measurementRef) {
      await ctx.session.run('baseline', async () => {
        const result = await ctx.invoke(
          'evaluator',
          { candidateRef, taskIds: ['prompt-check'] },
          { step: 'evaluate' },
        );
        ctx.state.measurementRef = result.measurementRef;
      });
    }
    return { candidateRef, measurementRef: ctx.state.measurementRef };
  },
});
```

A Session groups related work and reaches a safe point when it finishes normally. Before the callback returns, write the cursor, incumbent and other continuation data into JSON state. Algorithm rounds belong to the Policy. Optional Steps label calls for inspection and evidence filters. Use the `step` option for a single call or `ctx.step` to group several operations. Nested Steps form a slash-separated path.

Use `await ctx.checkpoint('label')` to commit intermediate state. Recovery re-enters `run(ctx)` using the last committed version and state. Uncommitted work can run again. Use `ctx.once(key, initialize)` for expensive initialization with a JSON result. Use bounded concurrency and await every operation. Propagate cancellation and keep file cleanup in a `finally` block.

## Session Memory

The Runtime groups observations by Session. Write an explicit note with `await ctx.memory.write({ id, text, refs })` where configured. Keep information from held-out measurements out of training notes. See [Memory and Reflection](advanced.md).

## Online Reflection

The Runtime resolves initial settings from the Strategy and Recipe into `config.json` beside `policy.ts`. Edit `config.json` directly to change a draft's Policy settings or plugin bindings. Defaults only apply at initialization.

Enabling Reflection allows it to propose changes to the Strategy, including business plugins and their bindings. The Runtime can check and run generated code with the experiment worker's permissions. Inspect the actual entry path in the candidate. A local Strategy might expose `candidate/policy/policy.ts` while a built-in may have another relative path. Use `checkStrategy` before `submitStrategy`. If the checked draft has Node tests in `tests/**/*.test.ts` next to the entry, request `testStrategy` to run them in a temporary directory. Check again after editing the draft. The Runtime coordinates activation at a safe point. A proposed change alone does not prove that subsequent work used the new version. Inspect the revision on later calls and their outputs.
