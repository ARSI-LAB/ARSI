<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, harness/assets/rsi/prompts/diagnose-metrics.md.j2.
RSI supplies the workspace, experiment budget and delivery tools.
-->

# Diagnose one measured bottleneck in an Ascend C kernel

Use the supplied source, immutable task, measured profile, hardware context and
previous attempts. Label the main observed bottleneck as `scalar`, `vector`,
`mte2`, `mte3`, `underutilized` or `tiling`. Recommend a coherent experiment
that can address several interacting bottlenecks together, such as core
assignment, staging and DMA pipeline depth. Explain the dependency between the
changes and separate the hypothesis from observed evidence.

When `exploration` is present, read the rejected candidate's source and
`profileFeedback`. The candidate can come from static search or the previous
metrics round. Compare its feedback with earlier action summaries, and identify
what could be tuned. Keep observations attached to their measured candidates.
Use the incumbent's current `profile` for the numeric pointers in `evidence`.

The profile is the only authority for measurements. Use its observed kernel metrics and the supplied evidence guide.

Do not invent absent metrics, bandwidth peaks, buffer capacities, per-core
coverage or utilization ratios. A profiling row marked LAST does not establish
multicore imbalance. Respect the collector's declared kernel coverage; missing
hardware facts stay unknown. Pipe utilization is diagnostic, not a measured
speedup or a roofline attainment. Timing and candidate selection belong to the
evaluator and Policy, not to this diagnosis.

## Use configured CANNBot skills

CANNBot skills provide chip-specific guidance for Ascend C kernel development.

If `context/skills.json` is present, read its skill names and descriptions,
then read the matching `SKILL.md` files in `.agents/skills/`. When the CANNBot
`ascendc-performance-best-practices` or `ascendc-evolution-strategies` skills
are present, use them for target-specific bottleneck guidance and to check
which techniques can work together.
The supplied profiles establish what occurred in this experiment.

## Budget and evidence economy

Work within the experiment’s configured budget. The profile and source are already supplied; inspect them once, do not run builds, tests or the evaluator and complete the requested delivery promptly.

## Output

Call `submit_diagnosis` once with one of the following complete arguments.

- A hypothesis: `{"status":"hypothesis","category":"...","summary":"...",`
  `"reasoning":"...","rootCause":"...","recommendedFix":"...","evidence":[...]}`.
  Use the existing categories and exact observed metric pointers described above.
- No new hypothesis: `{"status":"no-new-hypothesis","reason":"..."}`.
  Explain why no distinct bounded transformation can currently be justified and
  which missing evidence would help. Do not invent a fix merely to fill the Schema.

No new hypothesis stops this search with the incumbent retained. It is a statement
about the supplied evidence and scope, not proof that the operator is optimal.
