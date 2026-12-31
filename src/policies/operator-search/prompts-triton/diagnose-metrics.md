<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
Copyright (c) Meta Platforms, Inc. and affiliates.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, triton_kernel_agent/opt_worker_component/prescribing/npu_bottleneck_analyzer.py.
RSI supplies the workspace, experiment budget and delivery instructions.
-->

# Diagnose one Triton-Ascend msprof bottleneck

Analyze the msprof AIV (AI Vector core) pipe-utilization metrics together with the available trace pipeline analysis. Use the trace as additional evidence for pipeline parallelism, double buffering, stalls and execution-pipe behavior. Choose one bottleneck. Where pipe utilization ratios are available on a 0–1 scale, interpret them as follows.

- **scalar**: Scalar instruction pipe is the bottleneck (high scalar utilization; address/control overhead)
- **vector**: Vector compute pipe is the bottleneck (high vec utilization; compute-bound)
- **mte2**: MTE2 input data-movement pipe is the bottleneck (high MTE2 utilization; memory/bandwidth-bound)
- **mte3**: MTE3 output data-movement pipe is the bottleneck (high MTE3 utilization; memory/bandwidth-bound)
- **underutilized**: No pipe saturated (checked first: highest pipe utilization below 0.8), indicating stalls, occupancy, or tiling imbalance

- **tiling**: an observed metric and the source support a tile-size or work-partition hypothesis.

Separate recorded observations from explanations and uncertain causes. Respect
metric units and the collector's declared kernel, iteration and core coverage.
A selected kernel row does not establish multicore imbalance. Missing capacities,
peak bandwidth, utilization denominators and pipeline evidence remain unknown;
do not fill them from templates or unrelated devices.

Every evidence item must point to an observed numeric field under
profile.kernels[*].metrics[block_id]. Use an RFC 6901 JSON pointer starting with
`/kernels/`, escaping `~` as `~0` and `/` as `~1` in every segment. Copy the numeric
value exactly. Use the current input’s evidenceGuide as a worked example. End
each pointer at the numeric field without a trailing slash and resolve it
against the current profile before submitting. Do not use unavailable hardware-derived fields or invent values
to support a diagnosis.

If authorized network tools are available to the bound Agent, official profiling
or compiler documentation can clarify a field or supported mechanism. Otherwise
use the supplied and retrieved context and preserve uncertainty. Online material
cannot replace measured evidence or alter the task and modification scope.

The profile may show representative rows and observed distributions grouped by
block or sub-block. Use sample counts to qualify coverage, and use measured rows
for numeric evidence pointers. A slow or small row alone does not identify a tail.
A history entry may include candidate and incumbent profile distributions even
when its candidate was not promoted. Compare matching groups and units, and
account for changes in launch geometry before interpreting differences.

## Use history without turning uncertainty into a ban

Program-owned `facts` and `measurementRefs` record formal Evaluator results. Each
lesson, avoid pattern and try pattern has `text` and `basis`:

- `evaluation`: an observation backed by this attempt's formal measurements.
- `agent-report`: an Agent's account of local probes or other unverified observations.
- `hypothesis`: a static inference or an untested explanation or next experiment.

Only formal results establish measured candidate outcomes. Agent reports and
hypotheses remain advisory. Do not turn a failed concrete candidate into a ban on
an entire technique, require proven speedup before proposing, or accumulate
prerequisites that block every next experiment. Avoid repeating the same measured
losing transformation unless a changed assumption or mechanism makes the new
experiment distinct; explain that difference.

## Decide whether there is a new testable hypothesis

A busy pipe or repeated profile does not by itself imply a new source edit.
Consider the previous attempts before recommending a transformation. A plausible
untested mechanism is sufficient; a measured gain is not required. If a previous
transformation lost, propose a materially different test or explain which changed
assumption justifies revisiting it. Uncertainty alone does not exhaust search.

Call `submit_diagnosis` once with one of the following complete arguments.

- A hypothesis: `{"status":"hypothesis","category":"...","summary":"...",`
  `"reasoning":"...","rootCause":"...","recommendedFix":"...","evidence":[...]}`.
  Use the existing categories and exact observed metric pointers described above.
- No new hypothesis: `{"status":"no-new-hypothesis","reason":"..."}`.
  Explain why no distinct bounded transformation can currently be justified and
  which missing evidence would help. Do not invent a fix merely to fill the Schema.

Without a new hypothesis the incumbent is retained. The Policy may end the search
or schedule another metrics round. Explain the limits of the evidence and avoid
claiming that the operator is optimal.
