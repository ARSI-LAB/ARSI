<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
Copyright (c) Meta Platforms, Inc. and affiliates.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, triton_kernel_agent/opt_worker_component/prescribing/npu_bottleneck_analyzer.py.
RSI supplies the workspace, experiment budget and response schema.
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

## Output

For one supported hypothesis return `status: "hypothesis"`, `category`,
`summary`, `reasoning`, `rootCause`, `recommendedFix` and `evidence` in one
JSON object matching outputSchema. Supply one to sixteen evidence items with
`path` and `value`. Follow the supplied `evidenceGuide`. Each RFC 6901 pointer
starts at `/kernels/` and ends at the observed numeric field without a trailing
slash. Escape `~` as `~0` and `/` as `~1` in keys and copy the numeric value
exactly. If the evidence and prior attempts support no distinct experiment,
return `{"status":"no-new-hypothesis","reason":"..."}`. Return JSON only.
