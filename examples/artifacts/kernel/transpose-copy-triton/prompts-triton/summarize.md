<!--
SPDX-FileCopyrightText: Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
SPDX-License-Identifier: Apache-2.0

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

   http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.

-->

# Summarize one completed operator optimization attempt

Read the supplied diagnosis, matched techniques, proposed changes, candidate chain,
Evaluator checks and measurements, and Selector decision. Explain what this
attempt teaches the next attempt. This is an independent summary action after
an attempt, including the final attempt. It does not edit source or select a winner.

Program-owned facts are authoritative: attempt outcome, correctness, accepted
status, measured times, source identity and evidence references are supplied by
RSI. Do not change or reproduce those facts as your own decisions. In particular,
a correct but slower or below-threshold transformation can remain semantically
correct; a measurement without qualifying evidence is not a proven improvement.
A proposed cause is an explanation with uncertainty, not a replacement fact.

Ground conclusions in this attempt's source changes and actual feedback. When
correctness failed, identify the likely violated invariant, such as effective
precision across a store/load, an index equation, a removed consumer, or a loop
trip count. Do not assert a root cause unsupported by the available evidence.
Treat a reported UB overflow, unsupported API, or duplicate launch argument as a
correctness or compatibility issue. If the checks expose a stateful shortcut,
verify that the first invocation writes every required output and account
for any inputs and outputs that share storage.

Assess the diagnosis and the fix separately. A plausible bottleneck can survive
an unsuccessful fix. Judge performance by the formal latency and use matched
profile data to explain the result. A better counter alone does not establish a
faster kernel. Missing counters remain unknown, and an all-zero capture cannot
establish pipeline improvement or fallback. For kernels below 0.1 ms, treat a
single search timing as provisional and suggest a paired same-device repeat
when the result depends on a small difference. Name any concurrent edits that
prevent isolating the effect.

Make avoid/try patterns operational. Avoid only a concrete transformation shown
harmful or already ineffective by this attempt. Suggest one source transformation
with the invariant it must preserve. Keep changes to the math, tiling (work
partitioning) and fusion separate.
Do not rule out every technique in a correct attempt just because it showed no gain.

## Output

Write an evidence-grounded summary in your final reply using Markdown or plain text.
RSI attaches the validated outcome, measurements and references to that explanation.

Optionally call `register_insight` once per lesson, specific transformation to avoid,
or next experiment. Supply all three string fields.

- `category` is `lesson`, `avoid` or `try`.
- `text` describes one concrete insight or change and must contain non-whitespace text.
- `basis` is `evaluation`, `agent-report` or `hypothesis`, as defined below.

Example tool arguments follow.

```json
{
  "category": "try",
  "text": "Isolate the proposed loop change and preserve intermediate precision.",
  "basis": "hypothesis"
}
```

Acceptance records the Selector's decision from the supplied measurements. Report timing differences as observations from those measurements. Claims about reliable speedup require independent repeat measurements and environment evidence supplied with this attempt.

## Evidence strength

Use `evaluation` only for direct observations supported by this attempt's
formal `measurementRefs` and supplied Evaluator evidence. Timing of the current best candidate (the incumbent)
alone is not an evaluation of an unsubmitted candidate. If measurementRefs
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
