# Diagnose Harness rollouts

[中文](verifier_zh.md) · [Configuration](configuration.md)

Use `verifier.harness` between training evaluation and proposal. It reads successful training measurements, leaves scores and candidates unchanged, and returns a report artifact and a compact proposal observation. Enable it explicitly in a custom Policy.

## Bind a separate Agent

Add `reviewer: 'contract.agent'` and `verifier: 'contract.verifier'` to the Policy requirements. Merge these bindings into the Recipe. Choose an inexpensive model that supports tool calls. Only `agentRef` is required in the verifier configuration. The other values below are defaults.

```yaml
bindings:
  reviewer:
    plugin: agent.pi
    config:
      model: ${VERIFIER_MODEL_NAME}
      base_url: ${VERIFIER_MODEL_ENDPOINT}
      api_key: ${VERIFIER_MODEL_API_KEY}
  verifier:
    plugin: verifier.harness
    config:
      agentRef: reviewer
      rubric:
        enabled: true
        preset: harness-general
      rollout:
        concurrency: 2
        maxEvidenceBytes: 65536
        trajectory:
          toolResults: preview
          previewChars: 200
          allowEvidenceLookup: true
          maxToolResultBytes: 4096
      differential:
        enabled: true
        analysisMode: selective
        maxPairs: 10
        scoreDeltaThreshold: 0.05
      aggregation:
        topK: 5
        ranking: impact
```

## Configure the behavior rubric

The default `harness-general` preset rates requirement understanding, information gathering, planning, tool use, skill use, reasoning, verification, recovery, efficiency and delivery during the existing diagnosis call. Ratings leave native scores unchanged. Set `rubric: { enabled: false }` to disable them. To focus on fewer dimensions, replace the rubric configuration as shown below and create `office.yaml` beside the Recipe.

```yaml
rubric:
  dimensions: [verification, tool-use, skill-use]
  extensions: [./office.yaml]
```

```yaml
# office.yaml
dimensions:
  - id: formula-integrity
    criterion: Check that required formulas survive saving and that recalculated values match independently derived expectations.
```

Use up to five files with up to ten entries each and twenty dimensions in total. Extension IDs must be unique and cannot reuse built-in IDs.

- In `rollouts[].diagnosis.ratings`, `pass`, `partial` and `fail` require one to three displayed steps. The latter two may instead cite an evidence-backed issue by its one-based index. Both `unknown` (insufficient evidence) and `not-applicable` are excluded from assessed counts.
- Selected same-task pairs reuse the after ratings and rate the before trajectory during the existing comparison call. Only assessed grades on both sides establish changes in `differences[].behavior`. The report's `behavior` summarizes grade counts and pair changes by dimension. Selective review prioritizes regressions, so these counts cannot estimate a population regression rate.
- Routine status events are filtered and repeated logs and success receipts compacted. Under budget pressure, long arguments are shortened first, then errors, related calls, recovery and verification receive priority. Inspect `traceCoverage` for filtering, budget omissions and shortening. Short check IDs such as C1 are local to each trace. The report restores original IDs. The Proposer receives dimension statistics and leading recommendations, with full references retained in the report.

## Pass the analysis to the Proposer

For DSH, the SDK may store the start prompt in `trajectory.json` (ATIF v1.7). If neither `task-input` nor a start event supplies the prompt, the verifier uses the opening user message immediately after the session start for the matching task and attempt. It keeps native session step numbers and excludes later user turns from prompt selection.

Declare training IDs in `policy.config.dataset.trainTaskIds` and the Policy config schema, or supply the evaluation protocol's training split. Keep the held-out sets separate. Set `evaluation.includeTaskAnswer: true` in the AgentBench evaluator configuration to publish the question. The verifier reads the sanitized public task input or the DSH start event prompt. Missing prompts stop analysis before model calls. Private answers are excluded.

Use `evidenceView: training-summary` or `training` on `proposer.agent`. In the TypeScript Policy, pass measurement references in run order. Omit comparisons for an initial diagnosis. Forward the exact analysis and its references to the next proposal on the subject candidate.

```ts
import type { PolicyContext } from 'arsi/policy';

declare const ctx: PolicyContext<{
  verifier: 'contract.verifier';
  proposer: 'contract.proposer';
}>;
declare const goal: string;
declare const candidateRef: string, parentRef: string;
declare const currentRun: string, parentRun: string;

const { trainingAnalysis, reportRef } = await ctx.invoke('verifier', {
  goal,
  subject: { candidateRef, measurementRefs: [currentRun] },
  comparisons: {
    parent: { candidateRef: parentRef, measurementRefs: [parentRun] },
  },
  hypothesis: 'The new spreadsheet skill verifies the saved workbook.',
});
const proposal = await ctx.invoke('proposer', {
  parent: candidateRef,
  goal,
  evidenceRefs: trainingAnalysis.evidenceRefs,
  observations: { trainingAnalysis },
});
```

## Interpret the report and cost

- Each subject task in each run gets one diagnosis with the full public question, a compact trajectory, final response, native score, checks and diagnostics together. Missing scores remain unknown. The evidence budget controls trace and feedback excerpts, excluding the question and request framing. By default, previews include the first 200 Unicode code points of successful and failed tool results. Longer results carry a `truncated` flag. Set `previewChars` from 1 to 4096. Use `errors-only` for error previews alone or `omit` for none. The independent `allowEvidenceLookup` option allows on-demand diagnosis lookups bounded by `maxToolResultBytes` bytes each.
- Optional `parent`, `baseline`, `leader` and `previous` groups require matching task sets, prompts, comparison keys and score definitions. The parent must match the recorded lineage. Runs pair by list position. Unpaired runs are counted separately. One pair cannot establish stability. Repeated scores and paired differences include means and ranges.
- All pairs receive numeric comparisons. Selective model review prioritizes regressions among pass changes or absolute score changes reaching the threshold. It sees both trajectories and changed paths. Use `all` to consider every pair under the same cap, or `maxPairs: 0` to skip extra reviews. Tool-call deltas measure activity, not monetary cost.
- With multiple issues, one additional Agent call groups them. The plugin counts each rollout once per group. Rank by `frequency`, `regression` or `impact`. For scores in [0, 1], impact sums affected score gaps from 1 and divides by all subject rollouts. Groups may overlap. This association does not establish causation. The report retains all groups and the top 1–20. The 8192-byte proposal summary prioritizes major regressions, improvements and leading groups. Inspect `reportRef` for details.
