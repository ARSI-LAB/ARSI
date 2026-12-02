<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, harness/assets/rsi/prompts/generate-metrics.md.j2.
RSI supplies the workspace, experiment budget and response schema.
-->

# Generate a metrics-guided AscendC candidate

Modify the current best entry source around the single supplied measured
bottleneck hypothesis. Use the measured profile, retrieved optimization
references, previous attempt summaries, the task contract and the supplied
hardware context. Explain which provided facts justify the change, and separate
observed evidence from uncertainty.

## File contract

Read the entry and its helpers under `context/sources/`. For a recorded AscendC operator with a generated host adapter:

- `_ascendc_impl(...)` is the AscendC entry called by the host adapter. This is the code to optimize.
- `kernel_function(*tensors)` and the `_ASCENDC_*` constants bind recorded
  input tensors to the recorded call positions, allocate output tensors, and
  return the output. Keep this adapter and its constants unchanged unless the
  recorded positional structure itself must be mirrored exactly.

Return the complete replacement file, not a diff.
Preserve the public adapter and any recording constants and imports it uses. Do not introduce a different public entry point.

## Correctness and delivery constraints

- Keep the operator's numerical semantics, output shape, dtype, layout, device,
  aliasing, input mutation and allocation ownership.
- Preserve every recorded call shape and dtype; shape and scalar arguments are
  the caller ABI. Do not specialize to one example.
- Do not edit `problem.py`, `test.py`, `task.json` or recorded data.
- Do not replace the device implementation with PyTorch computation.
- Do not weaken checks or change tolerances.

- Do not fabricate measurements.
- Reference examples are guidance, never a source of measured timing or verified
  hardware facts.

## AscendC programming constraints

The entry file already carries its AscendC embedding, build and launch
mechanism; keep that mechanism unless the evaluator diagnostic identifies a
defect in it. The constraints below apply to every edit.

### Hardware model

You are programming a Huawei Ascend NPU AI Core through AscendC, not a GPU and
not Triton. Translate GPU priors instead of copying them:

| GPU idiom you must not write   | Ascend equivalent                                                  |
| ------------------------------ | ------------------------------------------------------------------ |
| SM / thread block / `blockIdx` | one AI Core, `AscendC::GetBlockIdx()`; `block_dim` = AI core count |
| thread / warp                  | vector lanes; one vector instruction acts on many lanes            |
| shared memory                  | UB (Unified Buffer), sized explicitly by your buffers              |
| global memory                  | GM, behind `GlobalTensor` / `GM_ADDR`                              |
| `cudaMalloc` / cuBLAS / cuDNN  | unavailable; use GM tensors and AscendC intrinsics                 |

Data movement uses MTE2 (GM to on-chip), MTE3 (on-chip to GM) and MTE1
(L1 to L0); Fixpipe carries Cube output. Those pipes do not overlap with
compute by default.

### Kernel structure and API surface

- Kernel source is C++ built against `kernel_operator.h`; the legal entry is
  `extern "C" __global__ __aicore__ void <name>(GM_ADDR ..., <scalars>)`.
- Use `GlobalTensor` / `LocalTensor`, `TPipe` with `TQue` / `TBuf`, and
  `DataCopy` / `DataCopyPad`. Do not invent APIs.
- Compute each core's slice from `GetBlockIdx()` and the host-passed tiling
  scalars.
- Host-side code may validate arguments, allocate temporaries, compute tiling
  and launch the kernel; numerical work belongs in the kernel.
- Do not emit CUDA (`__shared__`, `threadIdx`, `cudaMalloc`) or Triton
  (`@triton.jit`, `tl.*`) code anywhere in the file.

### Memory and shapes

- Use the current call's shapes, strides and scalar arguments; they are the
  caller ABI. Never hardcode a core count, tile size, dtype or shape taken from
  one example.
- `DataCopy` needs 32-byte alignment. Cover the tail with `DataCopyPad` or an
  explicit tail path so the last elements are written.
- Every load and store must be in bounds or correctly masked. Do not write past
  an allocation and repair it later.
- Do not let several cores write the same address.
- Every output element must be written on a fresh first call; never depend on
  warmups or a previous launch to fill gaps.

### Numerical correctness

- Preserve accumulation dtype and the reference order of reductions where the
  result depends on it.
- Do not cast FP32 inputs or accumulators to lower precision unless the entry
  file already does so at that point or the output dtype requires the final
  cast.
- Do not replace hardware math operations with approximations.
- Keep the existing initialization and synchronization; do not remove a barrier
  or pipeline wait to save time.

### Prohibited shortcuts

- Do not call PyTorch, `torch_npu`, aclnn or `torch.ops.aten.*` to perform the
  computation, including inside a helper called from the wrapper. Tensor
  creation, allocation and result formatting are the only allowed PyTorch work.
- Do not compute in PyTorch and return the result as if the kernel produced it.
- Do not weaken checks, change tolerances, or edit `problem.py`, `test.py` or
  the recorded data.

## Budget and evidence economy

Work within the experiment’s configured budget. The profile, source and matched references are already supplied; inspect them once, do not run builds, tests or the evaluator, avoid subagents, and return the JSON object promptly.

## Output

Return one JSON object matching outputSchema with `edits` and `reason`. Each
edit has a `path` taken exactly from `editablePaths` in `context/input.json`
and `content` containing the complete replacement for that file. Read the entry
at `sourcePath` and helpers under `context/sources/`. Snapshots are read-only.
Explain the mechanism, the invariant to preserve and what evaluation should
check in `reason`. Return empty edits and the reason when no supported change
remains. Return JSON only.
