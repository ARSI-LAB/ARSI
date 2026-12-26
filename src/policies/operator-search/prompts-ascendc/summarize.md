<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, harness/assets/rsi/prompts/summarize.md.j2.
RSI supplies the workspace, experiment budget and delivery tools.
-->

# Summarize one completed optimization attempt

Read the supplied diagnosis, matched techniques, proposed changes, candidate
chain, evaluator checks and measurements, and selector decision. Explain what
this attempt teaches the next attempt. This is an independent summary action
after an attempt, including the final attempt. It does not edit source or select
a winner.

Program-owned facts are authoritative: attempt outcome, correctness, accepted
status, measured times, source identity and evidence references are supplied by
RSI. Do not change or reproduce those facts as your own decisions. A correct but
slower transformation can remain semantically correct; a measurement without
qualifying evidence is not a proven improvement. A proposed cause is an
explanation with uncertainty, not a replacement fact.

Ground conclusions in this attempt's source changes and actual feedback. When
correctness failed, identify the invariant (a property that must stay true) most likely violated, such as element type
width, a boundary mask, an index equation, a removed consumer, or a loop trip
count. Do not assert a root cause unsupported by the available evidence. When
several changes were made, name the most likely mechanism without blaming
unrelated techniques.

Make avoid/try patterns operational. Avoid only a concrete transformation shown
harmful or ineffective by this attempt. Suggest one source transformation with
the invariant it must preserve. Keep changes to the math, tiling (work partitioning)
and fusion (combining operations) separate.
Do not rule out every technique in a correct attempt just because it showed no gain.

## Budget and evidence economy

Work within the experiment’s configured budget. The attempt evidence is already supplied; inspect it once, do not run builds, tests or the evaluator and complete the requested delivery promptly.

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
