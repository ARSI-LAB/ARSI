# Write and revise an ARSI TypeScript Policy

## Initial authoring in the user's workspace

For an improvement target, complete the [required web research](policy-design.md#research-strategies) and summarize the design decisions before writing code, or state the applicable [exception](../SKILL.md#design-the-search-autonomously).

For a new comparison write a single `policy.ts` alongside `recipe.yaml`. The user's Agent authors it before launch. The CLI loads and checks TypeScript directly. There is no need for a local Node project, package installation or separate transpilation.

1. Translate the request into a decision rule. State the baseline, which alternatives are worth measuring, what disqualifies one, and when to stop. Encode these choices in `run`. An exported YAML starter or an unused TypeScript file leaves the job unfinished.
2. Inspect `arsi list plugins` with the intended trusted extensions. Declare `require` as a map from your binding names to **contract IDs**. Map the same names in Recipe `bindings` to **plugin IDs** and settings. Include supporting Agent bindings when needed. A local Policy inherits no defaults from a registered Policy of a similar name. Supply required prompts and other resources explicitly.
3. [Design the search](policy-design.md) from the objective and budget. Write it from scratch or adapt relevant mechanisms from the domain examples. The [minimal Policy](../assets/minimal/policy.ts) and [matching Recipe](../assets/minimal/recipe-ts.yaml) illustrate syntax for the [Quickstart](quickstart.md) smoke test. Use the following top-level fields in the actual Recipe. Remove any previous `policy.id`. Keep secrets in environment references. Review the Policy and all executable extensions before trusting them. Cooperative execution runs inside ARSI without security isolation.

```yaml
policy: { file: ./policy.ts }
policyExecution: { trust: cooperative }
```

4. Run `arsi policy check policy.ts --recipe recipe.yaml` and `arsi recipe inspect recipe.yaml` in the same workspace. Repeat each `--plugin-dir` on both commands and on launch. Compare `digest` and `policyDigest`. For compiler diagnostics alone run `arsi policy check policy.ts`. Static checks do not execute the decision branches or establish service readiness. Correct errors in the saved files and recheck after edits.

5. [Check decision branches](#check-decision-branches) against independent expectations. Fix the saved Policy and Recipe and repeat the checks before presenting the launch review.
6. For a required held-out comparison, add `baselineMeasurementRef: /baselineMeasurementRef` to the Recipe's `delivery` alongside the candidate and measurement pointers. Return the original's measurement on that same held-out workload. Treat different scores from the same candidate as a repeat measurement.

## Check decision branches

Write expected outcomes from the user’s rule before reading the generated decisions. Include these cases where applicable.

- The original already qualifies. A first-hit search must stop before proposing anything and report success.
- All settings fail. Distinguish a required fallback from no recommendation. For a valid empty recommendation return null winning references, retain the baseline measurement and omit mandatory `delivery`.
- Two settings qualify. Make the constraint and the objective favor different winners. For example, set `metric: recall` with a precision floor of 0.98. An ineligible original cannot block a lower-recall eligible trial.
- Measurements land just below, exactly at and just beyond the cutoff. For a strict gain over 3%, a drop from 100 to 97 fails and 96 passes. Keep development selection and confirmation in separate bindings when their thresholds differ.
- A later trial ties or loses to the incumbent. Keep the earlier winner and its own measurement.

Adapt the [example cases](../assets/minimal/policy-cases.yaml) and run `arsi policy check policy.ts --recipe recipe.yaml --cases policy-cases.yaml` with the same plugin directories. Give each case a name, initial candidate, ordered calls, count of returned checkpoints (default zero) and expected result fields. Include the actual binding and exact input on every call. Script non-selector outputs. Add scalar `metrics` for AgentBench and InferenceBench replies, including each constraint. Supply only binding and input for `selector.metric`. ARSI runs the configured comparison and rejects scripted selector replies.

This executes the trusted Policy with synthetic evidence. It covers single comparisons on top-level scalar metrics. It cannot verify plugin effects, actual scores or recovery. For other decision types, test the branches separately and report coverage gaps.

## Compose the calls

Inspect the chosen operation's `input_schema` and `output_schema`. Pass only the declared fields. Configuration belongs in the Recipe. The Policy can invoke bindings and work with their returned data. It cannot read files, use the Manager or invoke another registered Policy.

- Measure `ctx.application.initialCandidate` first. `contract.agentbench` needs a `candidateRef` and `taskIds`. `contract.inferencebench` needs a `candidateRef`. Both return a `measurementRef`. Use comparable workloads and keep each candidate paired with its measurement.
- For fixed JSON settings use `proposer.grid` with `contract.proposer-grid`. Start with `{ parent: ctx.application.initialCandidate, cursor: 0 }`, advance to `nextCursor`, stop at `exhausted` or the agreed cap. Reuse an identical baseline reference on the same workload. Pass only `parent` and `cursor`. Put `path` and `searchSpace` on the Recipe binding. When `point.status === 'exhausted'`, finish the search even when no point qualified. Returning the unchanged checkpoint after only this call stops the run.

- For edits via `contract.proposer`, supply `parent`, `goal` and `evidenceRefs`. Handle `created`, `no-change` and any requested `batch`. Bound the number of evaluations including every candidate in a batch.
- With `selector.metric`, pass `incumbentMeasurementRef` and `candidateMeasurementRef`. For hard constraints compare the baseline to itself to check `candidateFeasible`. If it fails, keep the best feasible pair empty. The first feasible candidate can win even if its objective trails an infeasible baseline. Thereafter require `accepted`. If none qualify, return an explicit outcome with null winning references. Keep rollback to a known baseline separate from recommending it.
- For held-out confirmation, freeze the finalist, measure it and the original on the same reserved set, then apply the agreed release rule. Keep development and confirmation scores separate. Return top-level `candidateRef` and `measurementRef` for the actual winner, the baseline references and a useful decision reason. Retain the measurement matching the returned candidate even after a veto or tie.

## Authoring rules

Import only `arsi/policy`. Default-export `definePolicy` with an async `run`. Inline metadata as JSON literals. Helper functions and type declarations are fine in the algorithm. Use `require` once and let the SDK infer binding types. Use scalar `config` defaults or a `configSchema` with explicit constraints such as a positive integer for concurrency. Declare Recipe inputs with `inputSchema`.

Write `run(ctx)` for a single segment. For longer algorithms use `run(ctx, state?: Progress)` or a typed default parameter. The compiler infers state and output schemas from JSON-compatible types, plus checkpoint names from returned tokens. Prefer concrete types. Narrow custom plugin results. Use explicit `stateSchema` or `outputSchema` for additional constraints or ambiguous types. Keep explicit declarations in locked experiments intact.

This example takes a second sample if the Recipe sets `policy.config.repeat` to `true`. Substitute the actual plugin contracts and algorithm.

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

- Keep local work deterministic and under one second between calls. Route effects through `ctx.invoke`. Node and browser APIs such as `fetch` and `setTimeout` are unavailable. Avoid time, randomness, mutable module state and unbounded loops. Narrow custom contract results before reading fields.
- Bound concurrency to actual plugin capacity. Native `Promise.race` and `Promise.any` leave other calls running. Keep their promises and join every call before returning a result or checkpoint. Only confirmed business rejections are catchable.
- Return the checkpoint token immediately. The shorthand `ctx.checkpoint(state)` uses `round-end`. Use `ctx.checkpoint('after-propose', state)` for another fixed name. The next call gets an owned copy as its second argument. Use `ctx.resume?.name` to distinguish stages. Preserve pending work, candidate/measurement pairs, counts and termination conditions. Plan checkpoints before work that should benefit from Reflection. Configure `targets: { policy: true }` and an `after-step` trigger naming a checkpoint in the Reflection configuration when requested.

## Session Memory

A checkpoint preserves the current Session. Use `await ctx.session.start('round-4')` and `await ctx.session.end()` to label rounds, or leave the whole run in the default Session. Await concurrent work before a marker. Use `await ctx.memory.write({ id: 'baseline', text: 'Use the retained parent.', refs: [parentRef, measurementRef] })` for a fixed Policy note. References must identify committed objects in this experiment. Replays retain the same IDs.

## Online Reflection

This section applies inside a running experiment. Work only within the authorized draft. Read `context/input.json`, `candidate/policy/inspect.json`, the current `candidate/policy/policy.ts` and the evidence. The inspection file lists the checkpoint and binding contracts. When the TS file is editable, directly revise its remaining algorithm in place. Leave it unchanged if the evidence is insufficient. Keep the Policy identity, all declarations, bindings, checkpoint names, state schema and state meaning intact. Start from the saved state without repeating completed work. Leave the user's original files and Recipe untouched.

Use `policy_validate` and `policy_diff` with `{}` when available. Keep `candidate/policy/typescript-policy.md` read-only. Validation previews the edited code from the current checkpoint up to its first plugin requests or return. No calls are dispatched during preview. Check the remaining logic yourself and fix invalid edits before finishing. Summarize the evidence and intended effect. Runtime owns validation, activation and recovery. A draft alone does not prove subsequent execution.
