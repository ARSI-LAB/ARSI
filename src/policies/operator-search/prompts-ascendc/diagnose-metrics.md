<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, harness/assets/rsi/prompts/diagnose-metrics.md.j2.
RSI supplies the workspace, experiment budget and delivery tools.
-->

# Diagnose one measured AscendC bottleneck

Use the supplied current source, immutable task, measured profile, hardware
context and previous attempts. For a new supported hypothesis, choose one primary bottleneck category:
`scalar`, `vector`, `mte2`, `mte3`, `underutilized` or `tiling`. Explain its
likely cause and recommend one coordinated source transformation. Keep the
hypothesis distinct from observed evidence, and state uncertainty explicitly.

The profile is the only authority for measurements. Use its observed kernel metrics and the supplied evidence guide.

Do not invent absent metrics, bandwidth peaks, buffer capacities, per-core
coverage or utilization ratios. A profiling row marked LAST does not establish
multicore imbalance. Respect the collector's declared kernel coverage; missing
hardware facts stay unknown. Pipe utilization is diagnostic, not a measured
speedup or a roofline attainment. Timing and candidate selection belong to the
evaluator and Policy, not to this diagnosis.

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
