# Write and revise an ARSI TypeScript Policy

## Initial authoring in the user's workspace

When a custom Policy is needed, write a single `policy.ts` and wire it into the user's YAML Recipe before running ARSI. The user's Agent does this work. The Runtime requires a Policy selection and does not call a model to create one.

- Inspect `arsi list plugins` and `arsi list policies` in the executing installation. Include the same global `--plugin-dir` options used by the Recipe. Use available TS or YAML Policies supplied by the user as examples. Match binding names and contract IDs to the actual installation. Keep credentials in the Recipe's environment references.
- Use the Recipe's `policy.file` relative to its directory. Preserve its application, bindings, budgets and other user settings. Include supporting bindings such as the Reflection Agent in `require` when declared in the Recipe. Only use `policyExecution: { trust: cooperative }` for trusted code, including online revisions. TS executes in the Runtime process without a security sandbox.
- Check the file with `arsi policy check policy.ts` and its wiring with `arsi policy check policy.ts --recipe recipe.yaml`. Resolve diagnostics before an authorized run. Static checks do not establish that a plugin or model can run. Do not start an experiment just to generate the file.

```yaml
policy: { file: ./policy.ts }
policyExecution: { trust: cooperative }
```

## Authoring rules

Import only `arsi/policy`. Use a default export and an async `run(ctx)`. Inline every other field of `definePolicy` as a JSON literal, including nested schemas. For example, write `items: { type: 'object' }` directly. The static reader rejects `items: trialSchema`, shorthand properties, spreads and computed values. Helper functions and constants are fine in the algorithm. Declare `configSchema` and `inputSchema` for any Recipe settings you consume. The following example measures the initial candidate once and returns the saved measurement on the next segment. Substitute the task's actual plugin contracts and algorithm.

```ts
import { definePolicy } from 'arsi/policy';

export default definePolicy({
  id: 'policy.measure',
  require: { evaluator: 'contract.inferencebench' },
  checkpoints: ['measured'],
  stateSchema: {
    type: 'object',
    properties: { ref: { type: 'string' } },
    required: ['ref'],
  },
  outputSchema: { type: 'object', required: ['measurementRef'] },
  async run(ctx) {
    if (ctx.resume) return { measurementRef: ctx.resume.state.ref };
    const result = await ctx.invoke('evaluator', {
      candidateRef: ctx.application.initialCandidate,
    });
    return ctx.checkpoint('measured', { ref: result.measurementRef });
  },
});
```

- Keep local work deterministic and under one second between calls. Route effects through `ctx.invoke`. Node and browser APIs such as `fetch` and `setTimeout` are unavailable. Avoid time, randomness, mutable module state and unbounded loops. Narrow custom contract results before reading fields.
- Bound concurrency to actual plugin capacity. Native `Promise.race` and `Promise.any` leave other calls running. Keep their promises and join every call before returning a result or checkpoint. Only confirmed business rejections are catchable.
- Return the checkpoint token immediately. A new module receives `ctx.resume.name` and JSON `ctx.resume.state`. Preserve pending work, candidate/measurement pairs, counts and termination conditions. Plan checkpoints before work that should benefit from Reflection. Configure `targets: { policy: true }` and an `after-step` trigger naming a checkpoint in the Reflection configuration when requested.

## Online Reflection

This section applies inside a running experiment. Work only within the authorized draft. Read `context/input.json`, `candidate/policy/inspect.json`, the current `candidate/policy/policy.ts` and the evidence. The inspection file lists the checkpoint and binding contracts. When the TS file is editable, directly revise its remaining algorithm in place. Leave it unchanged if the evidence is insufficient. Keep the Policy identity, all declarations, bindings, checkpoint names, state schema and state meaning intact. Start from the saved state without repeating completed work. Leave the user's original files and Recipe untouched.

Use `policy_validate` and `policy_diff` with `{}` when available. Keep `candidate/policy/typescript-policy.md` read-only. Validation previews the edited code from the current checkpoint up to its first plugin requests or return. No calls are dispatched during preview. Check the remaining logic yourself and fix invalid edits before finishing. Summarize the evidence and intended effect. Runtime owns validation, activation and recovery. A draft alone does not prove subsequent execution.
