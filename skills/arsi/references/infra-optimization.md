# Infra optimization

Use this guide when the candidate changes how a model is served or how an operator runs. An Agent can generate code or drive the workload while the target remains Infra. For changes to the Agent's decisions, use [Harness](harness-optimization.md). Apply the [shared design rules](policy-design.md) and check [installed plugin contracts](plugin-selection.md).

## Choose the measurement boundary

| Target             | What changes                                                                      | What decides acceptance                                                                             |
| ------------------ | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Inference service  | Engine configuration, scheduling, batching or an authorized implementation change | Correct outputs and service constraints at the specified workload, then throughput, latency or cost |
| Kernel or operator | Authorized source, tiling or implementation choices                               | Compilation and numerical agreement on required cases, then repeated device timings                 |

Use the [inference guide](inference-experiments.md) for engine lifecycle, endpoints and hardware preflight. For operators, check the [Evaluator setup](sdk-evaluators.md), task directory, kernel format, case identity and replay inputs. Establish how the selected Application builds or loads the candidate. Verify the measured endpoint or binary actually changed.

## Select feedback and search

For [improvement research](policy-design.md#research-strategies), use the engine version, workload and limiting metric for serving, or the operator, shape, data type and device architecture for kernels. Check that published gains use comparable baselines, precision and load.

For serving, fix the model, precision, hardware allocation, workload distribution and load protocol. Identify the bottleneck from available measurements such as queue time, time to first token, time per output token, throughput, memory pressure or failed requests. Record units, percentiles and denominators. A shorter request mix or a lower offered load can make latency look better without improving the engine.

For kernels, distinguish build failures, numerical mismatches, resource limits and timing regressions. Fix shapes, data types, reference implementation, tolerances, device and synchronization method. Inspect permitted compiler diagnostics and profiles when available. A fast incorrect kernel is ineligible. Report kernel and end-to-end effects separately.

Match the search to the editable surface. A small discrete parameter space may need only a grid and a feasibility check. For an adaptive search, feed back valid observations and track infeasible points separately. For code proposals, supply the relevant parent configuration or source and comparable diagnostics through the selected contract. Apply the [Agent evidence options](policy-design.md#choose-proposal-evidence) only to bindings that support them. A benchmark score cannot establish a profiler finding.

## Confirm performance

Budget for building, deployment, warmup, measurement, recovery and resource release. State whether cold start is part of the objective. Avoid contention between trials sharing a device. Alternate baseline and finalist on matched loads or cases, record noise and failures, and confirm the result on representative workloads outside tuning. For a mixed change, compare the original, each isolated change and the combination when feasible. Report any effects that remain confounded.

For example, to improve serving throughput under a p95 latency limit, reject configurations that violate the limit or quality requirement before ranking throughput. If no configuration is feasible, report that outcome and preserve the original for rollback.
