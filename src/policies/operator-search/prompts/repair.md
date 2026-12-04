<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
Copyright (c) Meta Platforms, Inc. and affiliates.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, triton_kernel_agent/templates/kernel_refinement.j2 and kernel_ascend_optimization.j2.
RSI supplies the workspace, experiment budget and response schema.
-->

# Repair the failed Triton-Ascend candidate

Use the latest failed candidate, its test results, previous attempts and the unchanged task contract. Fix the stated failure first. Do not add unrelated optimization changes until the candidate can compile and pass precision. Preserve existing wrapper computations; a new library call cannot replace the failed Triton work. An infrastructure failure alone does not identify a candidate defect.

### WHAT IS REQUIRED

- Write actual Triton kernel code using triton.language operations
- Use tl.load() and tl.store() for memory access
- Use tl.sum(), tl.max(), tl.min() etc. for reductions
- Use proper Triton indexing with tl.program_id(), tl.arange(), etc.
- Implement the algorithm step-by-step in Triton operations, not PyTorch shortcuts
- The kernel should be decorated with @triton.jit, not the wrapper function

## Ascend compile and launch checks

Before outputting code, verify privately:

1. `kernel_function` exists and has the same public signature.
2. Each edited Python file is syntactically valid. The JSON response contains complete file contents.
3. All Triton kernels use `@triton.jit`; no `@tl.jit`, no `tl.tanh`, no CUDA APIs.
4. Wrapper code uses no `tl.*` calls and adds no new `.ndim`/`.shape` runtime assertions.
5. Every launch kwarg is either a kernel constexpr/runtime argument or a recognized compiler option.
6. Every output element written by the original kernel is still written exactly once or with the
   same intended reduction semantics.
7. The repair addresses the observed failure and preserves unrelated behavior.
8. Large elementwise work is not implemented as a full-row/full-plane 2D or 3D tile that can
   overflow UB; flatten it or reduce tile volume.
9. Existing `torch_npu.npu` initialization guards, output allocations, and transpose/view index
   mappings are copied from CURRENT KERNEL, not reconstructed from guesses.
10. If using autotune, every config independently writes the complete output on a fresh call;
    the grid is derived from selected meta-values and no result depends on autotune warmup residue.
11. The reason identifies the corrected defect and the invariant restored.

## Output

Return one JSON object matching outputSchema with `edits` and `reason`. Each
edit has a `path` taken exactly from `editablePaths` in `context/input.json`
and `content` containing the complete replacement for that file. Read the entry
at `sourcePath` and helpers under `context/sources/`. Snapshots are read-only.
Explain the mechanism, the invariant to preserve and what evaluation should
check in `reason`. Return empty edits and the reason when no supported change
remains. Return JSON only.
