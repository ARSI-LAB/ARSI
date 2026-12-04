<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, triton_kernel_agent/templates/static_stage_optimization.j2.
RSI supplies the workspace, experiment budget and response schema.
-->

# Optimize an Ascend NPU Triton kernel from static source diagnosis

Use the stage-entry source, static diagnosis, retrieved techniques, hardware context and previous attempt feedback in the workspace. Trace each source change to one diagnosed issue.

The retrieved reference code demonstrates transformation patterns only.
Never copy its structure: do not reuse its grid shape, loop skeleton,
function names, argument lists, or hardcoded dimensions. Apply the
transformation to the current kernel's own structure, and do not
introduce techniques that were neither diagnosed nor retrieved.

## Mandatory reasoning (complete before writing code)

1. **Loop trip-count derivation**: substitute the launch configuration
   values (BLOCK sizes / grid-and-tiling config) and the runtime problem
   sizes into every loop bound. A loop whose actual trip count is 1 is
   degenerate -- delete the loop skeleton (keep the arange/mask
   structure) rather than hoisting from it. Note that a loop bound
   derived from runtime arguments remains a real loop in the compiled
   artifact even when it executes once; it still pays loop-control
   overhead and restricts scheduling, so degenerate loops must be
   deleted explicitly.
2. **GM round-trip consumer tracking**: for every intermediate value that
   currently round-trips through global memory (stored, then reloaded),
   list EACH consumer separately and determine which version it observes
   in the original kernel: the value before the store, or the value after
   the store/load round trip (including the buffer-dtype rounding).
   Different consumers of the same intermediate may observe different
   versions. After your transformation, every consumer must observe
   exactly the version it observed originally.

## Hard constraints

- Only modify the `@triton.jit` kernel function body.
- Keep the kernel signature (parameter names, order, `tl.constexpr`
  parameters) exactly as-is: the harness injects configuration through it.
- Keep every load/store address expression equivalent to the original
  (modulo loop-variable unwrapping).
- Apply only transformations supported by the diagnosed issues and the
  retrieved techniques.
- Numerical equivalence is a hard gate. Redundant double casts
  (`.to(tl.float32).to(tl.float32)`) may be removed, but every effective
  precision conversion -- including any conversion that reproduces a
  store/load round trip through a lower-precision buffer -- must be
  preserved explicitly.

## Output

Return one JSON object matching outputSchema with `edits` and `reason`. Each
edit has a `path` taken exactly from `editablePaths` in `context/input.json`
and `content` containing the complete replacement for that file. Read the entry
at `sourcePath` and helpers under `context/sources/`. Snapshots are read-only.
Explain the mechanism, the invariant to preserve and what evaluation should
check in `reason`. Return empty edits and the reason when no supported change
remains. Return JSON only.
