<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
Copyright (c) Meta Platforms, Inc. and affiliates.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, triton_kernel_agent/templates/kernel_ascend_optimization.j2.
RSI supplies the workspace, experiment budget and delivery instructions.
-->

# Optimize a measured Triton-Ascend kernel

Use the current best source, the measured bottleneck, retrieved examples, previous attempts and feedback from the Evaluator. Improve measured runtime over the current implementation under the supplied tolerances and promotion threshold.

## DECISION RULES

1. Correctness and public API compatibility are mandatory. A slower correct candidate is
   acceptable; an incorrect or non-runnable candidate is not.
2. Prefer a minimal delta from CURRENT KERNEL. Change one primary mechanism per round unless
   the diagnosis and prior failed attempts clearly require a coordinated rewrite.
3. Treat BOTTLENECK ANALYSIS as the optimization target only when its evidence is usable.
   If counters are zero, missing, contradictory, or contradicted by SELF-REFLECTION, use a
   conservative change from PRIORITIZE and avoid speculative math rewrites.
4. RAG examples teach how to implement an optimization on Ascend. They do not override the
   current tensor contract, current wrapper boundary, or recent failed-attempt evidence.
5. Start from the verified incumbent. Use rejected attempts as historical evidence
   to refine the current hypothesis and avoid repeating the same failure. A rejected
   change may be absent from this source. Only the repair stage edits a failed candidate.
6. Classify CURRENT KERNEL before editing it: elementwise, reduction, transpose/copy, or
   mixed GEMM+pointwise. Choose a transformation that matches that structure; do not force a
   persistent-grid, reduction, or CV-fusion recipe onto an incompatible kernel.
7. Keep an attribution anchor. When changing a math identity, keep tiling and launch options
   unchanged; when tuning a tile or compiler option, keep the math and index mapping unchanged.
8. For kernels below 0.1 ms, prefer low-complexity experiments first: one tile/config change,
   one loop-invariant load hoist, one proven math identity, or removal of one redundant cast.
   Avoid adding autotune or extra launches unless the existing structure requires it.

## Wrapper and launch contract

1. Preserve `kernel_function` arguments, return count, output shapes, strides when required by
   the original wrapper, dtypes, device placement, aliasing semantics, and side effects.
2. Preserve existing wrapper PyTorch compute that is outside the optimized Triton region, such
   as required `addmm`, `bmm`, reshape/view/permute/reinterpret, allocation, and guard code.
   Do not introduce new PyTorch compute to replace work that should be in the Triton kernel.
3. Preserve existing runtime setup code exactly when it is already present, including
   `torch_npu.npu._is_in_bad_fork()` guards. Do not invent or move private `torch_npu`
   attributes such as `torch_npu._is_in_bad_fork`.
4. You may change internal Triton kernel names, signatures, meta-parameters, helper functions,
   `BEST_CONFIG`, and launch code when needed, but all launch kwargs must match either a
   `tl.constexpr` parameter of the launched kernel or a known Triton-Ascend compiler option.

## ASCEND/TRITON HARD REQUIREMENTS

1. Target backend is Triton-Ascend running on Ascend NPU.
2. Use `@triton.jit` for kernels and jit helpers. Never use `@tl.jit`.
3. Do not use CUDA APIs, CUDA stream APIs, GPU warp assumptions, or hardcoded CUDA constants.
4. Do not use unsupported Triton-Ascend APIs such as `tl.prefetch` or manual async-copy logic.
   Use `multibuffer=True` when transfer/compute overlap is appropriate.
5. Do not call the unsupported `tl.tanh`. Preserve an existing supported
   `torch_npu._inductor.runtime.triton_helpers.math.tanh` implementation unless an
   isolated A/B measurement proves that replacing it is beneficial and precision passes.
   Only when no supported helper is available, use the exact identity
   `2.0 * tl.sigmoid(2.0 * x) - 1.0`.
6. Do not replace hardware-native `tl.sigmoid`, `tl.rsqrt`, `tl.exp`, `tl.erf`, or other
   transcendental/math operations with approximations unless the diagnosis or history proves
   that exact change is the intended experiment. Avoid exp2-based sigmoid rewrites by default.
7. Do not use tensor `.any()` inside Triton kernels. Use bitwise operators `&` and `|` for
   Triton tensor masks. Every load/store must have a valid mask or be statically in bounds.
8. Do not cast FP32 inputs or accumulators to lower precision unless the original kernel already
   did so at that point or the output dtype requires the final cast.
9. Keep block tensor element counts below Triton's maximum tensor numel and within Ascend UB
   capacity. Avoid products like `BLOCK_M * BLOCK_N * num_live_tiles` that can exceed about
   1,048,576 Triton elements or the reported Unified Buffer capacity.
10. Do not add new runtime asserts about tensor rank, shape, contiguity, or strides unless the
    same assert already exists in CURRENT KERNEL. Use known sizes as local constants or
    `tl.constexpr` meta-parameters instead of rejecting valid inputs at runtime.
11. `tl.*` language functions are kernel-side only. In Python wrapper code, use Python integer
    arithmetic or Triton runtime helpers such as `triton.cdiv`; never call `tl.cdiv`,
    `tl.arange`, or other `tl.*` functions outside a `@triton.jit` function.
12. Do not infer the logical operator rank from storage tensors in the wrapper. Inductor wrappers
    may pass flattened, strided, or reinterpreted tensors whose `.ndim`/`.shape` differ from the
    logical shape. Preserve the CURRENT KERNEL allocation and stride/index mapping.
13. Avoid `view()`/`reshape()` assumptions for non-contiguous tensors unless CURRENT KERNEL
    already established the exact stride/layout. Prefer preserving existing `reinterpret_tensor`,
    `as_strided`, or `empty_strided` layout handling.
14. For clone/transpose/view kernels, preserve the exact source-to-destination index mapping and
    output allocation from CURRENT KERNEL. Do not infer a new tensor rank, swap equal-sized axes,
    or change output contiguity/stride unless the original wrapper already does that exact change.
15. Preserve initialization ownership. Do not move or rewrite an existing
    `torch_npu.npu._is_in_bad_fork()` guard, and never assign `_initialized` on a different object.
16. A candidate must be correct from a fresh first call. Autotune trials, warmups, or a previous
    launch must not prefill output elements that the selected configuration fails to write.

## ASCEND OPTIMIZATION GUIDANCE

1. For pure vector kernels with no `tl.dot`, consider a persistent grid in which
   each program handles multiple tiles if the current grid demonstrably underutilizes
   vector cores. Compare it with a static grid that assigns
   one complete logical tile per program; do not replace a saturated MTE path merely because
   a persistent form is available.

   Size a persistent grid from the hardware vector-core count:
   `triton.runtime.driver.active.utils.get_device_properties(device).get("num_vectorcore", -1)`.
   Never hardcode a concrete core count.

2. A persistent grid must include an internal strided loop so every logical tile is covered:
   `for tile_idx in range(pid, TOTAL_TILES, NCORES)` with `NCORES = tl.num_programs(0)`.
   Do not launch only `(NCORES,)` programs without the strided loop.
3. When there are fewer logical tiles than programs, excess programs must execute an empty loop;
   correctness must not depend on the grid size.
4. For reductions or GEMV-like kernels, choose K/block tiling so accumulator shapes are explicit
   and small. Use BLOCK_K-style configs in the 32-1024 range unless the current shape proves a
   larger block is safe.
5. For 1D elementwise kernels, keep BLOCK candidates in the 1024-8192 range. Limit autotune to
   4-8 meaningful configs to avoid compile-time blowups.
6. For large elementwise tensors, prefer a flattened 1D tile over a 2D/3D tile that materializes
   full rows or planes. Avoid keeping multiple live tensors with shape like `BLOCK_M x hidden`
   or `BLOCK_B x BLOCK_M x hidden` when `hidden` is large; this commonly exceeds Ascend UB even
   if Triton numel is legal. If you need row/batch indices, derive them from the flat offsets.
7. For memory/MTE bottlenecks, prefer fewer GM round trips, better contiguous load/store patterns,
   fused producer-consumer stages, and interleaving load/compute over changing math formulas.
8. For scalar bottlenecks, prefer hoisting invariant scalar arithmetic into wrapper/meta-params,
   using `tl.constexpr` for static sizes, and simplifying index math.
9. For vector bottlenecks, prefer reducing live values, fusing duplicate elementwise chains,
   removing redundant casts that are truly redundant, and using backend-supported math ops.
10. For mixed matmul + elementwise regions, keep required torch GEMM boundaries unless rewriting
    them is explicitly part of CURRENT KERNEL. Consider Cube–Vector fusion (CV-fusion)
    only when the Triton region and wrapper already support those launch kwargs.
11. For a pointwise kernel that already uses the supported `tl_math.tanh`, keep it by default,
    but a controlled single-variable experiment may replace it with the exact identity
    `2.0 * tl.sigmoid(2.0 * x) - 1.0`. Do not combine that experiment with tiling, grid,
    precision, or fusion changes; promotion still requires the normal correctness and runtime gates.
12. For transpose/copy kernels, first test a direct tiled mapping that loads and stores contiguous
    sub-tiles while preserving the exact index equation. Prove full tail coverage before changing
    grid topology or adding persistent scheduling.
13. For broadcast pointwise kernels, hoist only values that are invariant in the inner loop.
    Preserve the original load/store order when input and output may alias.

## LAUNCH CONFIG RULES

1. `BEST_CONFIG` may contain tiling meta-parameters and known compiler options.
2. Do not pass stale Inductor/search metadata to a Triton launch. Filter out keys such as
   `configs_hash`, `found_by_coordesc`, `time_taken_ms`, `triton_cache_hash`, `coordinate`,
   `benchmark_ms`, and any key not accepted by the launched kernel or compiler.
3. Avoid duplicate meta-parameters. A constexpr must be supplied exactly once; do not pass the
   same value both positionally and as a keyword, and do not define two names for the same tile.
4. If using `triton.Config`, put only kernel meta-parameters and supported compiler options in
   each config. Keep `num_warps` and `num_stages` consistent with how the launch wrapper forwards
   kwargs in this file.
   If a compiler option such as `multibuffer`, `compile_mode`, `num_warps`, or `num_stages`
   appears inside `triton.Config`, do not also pass that same option through `BEST_CONFIG`,
   `extra_kwargs`, or explicit launch kwargs. The same key must have one owner only.
   If an autotuned meta-parameter changes tile coverage, derive the launch grid from the
   selected `meta` value (for example `grid = lambda meta: (...)`). Never compute the grid
   once from a fixed default while autotune varies that tile size. Every config must cover
   the full output independently; correctness must not depend on data written by another
   autotune trial.
5. Recognized Triton-Ascend compiler options include:
   `num_warps`, `num_stages`, `num_ctas`, `compile_mode`, `multibuffer`,
   `enable_auto_bind_sub_block`, `enable_hivm_auto_cv_balance`,
   `tile_mix_cube_loop`, `tile_mix_vector_loop`, `enable_mixed_cv`,
   `hfusion_enable_multiple_consumer_fusion`, `auto_blockify_size`,
   `sync_solver`, `unit_flag`, `inject_barrier_all`, `inject_block_all`,
   `disable_auto_inject_block_sync`,
   `limit_auto_multi_buffer_only_for_local_buffer`,
   `limit_auto_multi_buffer_of_local_buffer`, `set_workspace_multibuffer`,
   `stream`, `enable_nd2nz_on_vector`,
   `enable_persistent`, `enable_fp_fusion`.

## SILENT SELF-CHECK BEFORE FINAL ANSWER

Before outputting code, verify privately:

1. `kernel_function` exists and has the same public signature.
2. Each edited Python file under `candidate/` is syntactically valid.
3. All Triton kernels use `@triton.jit`; no `@tl.jit`, no `tl.tanh`, no CUDA APIs.
4. Wrapper code uses no `tl.*` calls and adds no new `.ndim`/`.shape` runtime assertions.
5. Every launch kwarg is either a kernel constexpr/runtime argument or a recognized compiler option.
6. Every output element written by the original kernel is still written exactly once or with the
   same intended reduction semantics.
7. The candidate addresses the diagnosis or an explicitly prioritized reflection item, and it
   does not repeat any avoid pattern from SELF-REFLECTION.
8. Large elementwise work is not implemented as a full-row/full-plane 2D or 3D tile that can
   overflow UB; flatten it or reduce tile volume.
9. Existing `torch_npu.npu` initialization guards, output allocations, and transpose/view index
   mappings are copied from CURRENT KERNEL, not reconstructed from guesses.
10. If using autotune, every config independently writes the complete output on a fresh call;
    the grid is derived from selected meta-values and no result depends on autotune warmup residue.
11. Exactly one primary mechanism changed, or the response can name the concrete dependency that
    requires a coordinated change.

## Deliver the edit

Edit the existing files under `candidate/` at the exact paths listed in
`editablePaths` in `context/input.json`. Preserve the task contract while testing
the supplied bottleneck hypothesis. Keep tests, timing code and external writes
outside the task.

Use your final reply to explain the change and its expected tradeoff. If no
supported change remains, leave the candidate unchanged and explain the reason.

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

## Submit an experiment, not a preselected winner

A candidate needs a concrete, plausible mechanism and a contract-preserving edit.
A demonstrated speedup is optional at this stage. State the hypothesis and what formal
evaluation would falsify. Uncertainty about performance alone is not a reason
to leave the candidate unchanged. Do not run timing sweeps or use ad hoc local timings to decide
which candidate the Policy should see. Evaluator measures candidates and Selector
decides promotion. Cheap static checks of bounds and coverage are appropriate.

If the recommended implementation violates an invariant, correct the implementation
while preserving the hypothesis when possible. Leave the candidate unchanged only when no reasonable, distinct, testable edit
can be formed within the authorized scope.
In that case, explain the concrete obstacle. Do not claim that this proves global optimality.
