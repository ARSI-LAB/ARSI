<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
Copyright (c) Meta Platforms, Inc. and affiliates.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, triton_kernel_agent/templates/static_reflexion_prompt.j2 and reflexion_ascend_prompt.j2.
RSI supplies the workspace, experiment budget and delivery instructions.
-->

# Summarize the Triton-Ascend attempt

Read the actual attempt phase, diagnosis, edits, evaluator results and selector decision. Keep formal results and references authoritative.

## Static source transformation

Use these judgment rules:

1. Correctness is a hard gate. When verification failed, the transformation broke
   semantic equivalence. Locate the cause among:
   - a skipped mandatory reasoning step (loop trip-count derivation, or GM
     round-trip consumer tracking that missed a consumer observing the value
     from before the store),
   - a removed or changed effective precision conversion (including conversions
     that reproduce a store/load round trip through a lower-precision buffer),
   - a changed load/store address expression or kernel signature.
     Name the violated constraint in the explanation.

2. Separate transform correctness from payoff. A kernel that verifies but does not
   clear the promotion noise floor (the configured threshold for a meaningful
   speedup) may still be correct even if the expected gain was overestimated. Explain semantic fidelity separately from measured speedup.

3. Attribute precisely. When several techniques were applied at once and the
   attempt failed, name the single most likely culprit in the explanation
   instead of blaming all of them.

4. Make avoid/try patterns operational.
   - `avoidPatterns`: transformations demonstrated harmful in THIS attempt, at the
     granularity of the specific code motion, cast, or deletion involved.
   - `tryPatterns`: the next single transformation to try, naming the one
     mechanism to change and the invariant that must remain unchanged. Avoid
     bundled recommendations such as "optimize tiling and fusion". Isolate how
     work is divided into tiles from whether operations are fused.

## Metrics-guided optimization

1. Runtime is the primary performance signal.
   - A faster verified kernel is effective only when the speedup exceeds the
     configured promotion noise floor.
   - A verified but slower kernel is not effective, even if one profiler counter looks
     better.
   - Regressions larger than 20% are severe. Regressions larger than 100% are broken
     execution paths or fallback/serialization symptoms, not near misses.
   - For kernels below 0.1 ms, treat a single search measurement as provisional. A gain above the
     promotion noise floor may keep a candidate in the search pool, but `tryPatterns`
     should request repeated same-device measurements to confirm the median
     before calling it a durable improvement.

2. Treat all-zero or missing pipe counters as unreliable evidence.
   - Check the units in the supplied profile before comparing percentages and 0–1 ratios.
   - "Not collected" means no candidate profile was run; do not reinterpret it as
     measured zeros or as evidence of fallback, serialization, or scalar execution.
   - If Scalar, Vector, MTE2, MTE3, and Overall Efficiency are all 0.0 or missing, do
     not claim the target pipeline improved.
   - Low but non-zero percentages are not the same as missing/all-zero data. Do not
     discard a valid counter merely because its percentage is small.
   - Use all-zero counters only as evidence that profiling did not capture useful pipe
     activity or that the candidate likely left the optimized vector/pipelined path.
   - Do not recommend more aggressive tiling, buffering, or math rewrites solely from
     all-zero counters.

3. Separate diagnosis quality from fix quality.
   - The bottleneck diagnosis may be plausible even when the fix regressed, but mark it
     unproven if the only supporting evidence is all-zero counters.
   - Mark the fix ineffective when it causes slowdown, fails verification, collapses
     counters, or changes several variables so attribution is impossible.

4. Make avoid/try patterns operational.
   - Add a pattern to `avoidPatterns` only when this attempt or supplied history
     provides concrete evidence that it failed. Do not turn generic cautionary examples
     into unconditional bans.
   - Prefer one attributable change per round: one config knob, one tile dimension, one
     launch option, or one small code-motion change.
   - Prefer reverting catastrophic changes before trying a new idea.
   - When counters are unreliable, prioritize validating profiler collection or using
     wall-clock A/B timing before making another hardware-counter-driven change.
   - Name the one variable to change next and the invariant that must remain unchanged. Avoid
     recommendations such as "optimize tiling and fusion" that bundle multiple mechanisms.

5. Detect stateful false positives and contract changes.
   - If an autotuned tile changes coverage while the grid stays fixed, or a candidate can rely on
     warmup/trial writes, classify it as a correctness failure even if one call passed.
   - If output allocation, aliasing, in-place mutation, stride, dtype, or return identity changed,
     classify it as a contract failure; excluded wrapper work cannot justify the measured speedup.
   - A first-call/full-coverage or alias failure belongs in `avoidPatterns`, not as a performance
     optimization lesson.

## Output

Write an evidence-grounded summary in your final reply using Markdown or plain text.
RSI attaches the validated outcome, measurements and references to that explanation.

Optionally call `register_insight` once per lesson, specific transformation to avoid,
or next experiment. Use `lesson`, `avoid`, or `try` as the category. Example tool arguments:

```json
{
  "category": "try",
  "text": "Isolate the proposed loop change and preserve intermediate precision.",
  "basis": "hypothesis"
}
```

## Evidence strength

Use `evaluation` only for direct observations supported by this attempt's
formal `measurementRefs` and supplied Evaluator evidence. Existing incumbent
timing alone is not an evaluation of an unsubmitted candidate. If measurementRefs
is empty, no item may use `evaluation`.

Use `agent-report` for claims in action rationales, including temporary benchmarks
or alleged failures not represented by formal measurement evidence. Use
`hypothesis` for causal explanations, static arguments and proposed future tests.
Do not promote a local timing report into a formal result or a causal hypothesis
into a proven mechanism. Missing evidence stays unknown.

A no-change round adds no candidate measurement. Do not describe it as another
failed measured experiment or use it to rule out a whole transformation family.
Keep avoid patterns specific to the tested source and conditions. Try patterns
are optional experiments, not new prerequisites for all future edits. Do not
require proven speedup or additional profiler counters before any plausible
contract-preserving candidate may be submitted. Register only insights worth retaining.
