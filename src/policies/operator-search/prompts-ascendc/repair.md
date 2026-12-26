<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, harness/assets/rsi/prompts/repair.md.j2.
RSI supplies the workspace, experiment budget and delivery tools.
-->

# Repair the last failed Ascend C candidate

Fix the supplied failed candidate using its corresponding evaluator diagnostics.
The supplied entry source is the latest failed candidate, not the stage-entry
source. The task, current analysis, previous summaries and comparison sources
are read-only.

First identify the specific compile, entry/interface or numerical check failure.
Correct that defect with the smallest coherent change. Preserve the optimization
hypothesis and other behavior where possible; do not add unrelated performance
changes while correctness is unresolved. If the failure cannot be attributed to
the candidate, do not invent a repair or claim that a timeout, environment error
or cleanup failure is an operator defect. Device execution belongs to the
evaluator and Policy.

For a recorded Ascend C operator with a generated host adapter:

- `_ascendc_impl(...)` is the Ascend C entry called by the host adapter. Repair the Ascend C implementation behind the adapter unless the failure is in the adapter itself, and never replace the device implementation with PyTorch compute.
- `kernel_function(*tensors)` and the `_ASCENDC_*` constants bind recorded
  input tensors to the recorded call positions, allocate output tensors, and
  return the output. Keep this adapter and its constants unchanged unless the
  recorded positional structure itself must be mirrored exactly.

Edit the authorized source file under `candidate/`.
Preserve the public adapter and any recording constants and imports it uses. Do not introduce a different public entry point.

## Correctness

- Keep the operator's numerical semantics, output shape, dtype, layout, device,
  aliasing, input mutation and allocation ownership.
- Preserve every recorded call shape and dtype; shape and scalar arguments are
  the caller ABI. Do not specialize to one example.
- Do not edit `problem.py`, `test.py`, `task.json` or recorded data.
- Do not replace the device implementation with PyTorch computation.
- Do not weaken checks or change tolerances.

- Every load and store must be in bounds or correctly masked, and every output
  must be written on a fresh call.
- Preserve any required runtime initialization.
- Do not manufacture measurements.

When the diagnostics report a numerical mismatch across an entire branch (for
example every reduction/sum column), suspect the data path introduced by the
last transformation for that branch. Use the reported shape, strides, expected
result and synchronization to fix the defect while preserving the design when
possible.

## Ascend C programming constraints

The entry file already carries its Ascend C embedding, build and launch
mechanism; keep that mechanism unless the evaluator diagnostic identifies a
defect in it. The constraints below apply to every edit.

### Hardware model

Use Ascend C to write kernels for the AI Core on a Huawei Ascend NPU.
Do not copy GPU or Triton code directly. Use the Ascend equivalents below.

| GPU idiom you must not write   | Ascend equivalent                                                  |
| ------------------------------ | ------------------------------------------------------------------ |
| SM / thread block / `blockIdx` | one AI Core, `AscendC::GetBlockIdx()`; `block_dim` = AI Core count |
| thread / warp                  | vector lanes; one vector instruction acts on many lanes            |
| shared memory                  | UB (Unified Buffer), sized explicitly by your buffers              |
| global memory                  | GM, behind `GlobalTensor` / `GM_ADDR`                              |
| `cudaMalloc` / cuBLAS / cuDNN  | unavailable; use GM tensors and Ascend C intrinsics                |

Data movement uses MTE2 (GM to on-chip), MTE3 (on-chip to GM) and MTE1
(L1 to L0). Fixpipe is the data movement pipeline for Cube output.
These transfers do not overlap with compute by default.

### Kernel structure and API surface

- Kernel source is C++ built against `kernel_operator.h`; the legal entry is
  `extern "C" __global__ __aicore__ void <name>(GM_ADDR ..., <scalars>)`.
- Use `GlobalTensor` / `LocalTensor`, `TPipe` with `TQue` / `TBuf`, and
  `DataCopy` / `DataCopyPad`. Do not invent APIs.
- Compute each core's slice from `GetBlockIdx()` and the tiling parameters
  passed by the host. These scalars describe how the work is split into tiles.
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

## Use configured CANNBot skills

If `context/skills.json` is present, read its skill names and descriptions,
then read the matching `SKILL.md` files under `.agents/skills/`. When the
CANNBot `ascendc-performance-best-practices` or `ascendc-tiling-design` skills
are present, use them for API and alignment requirements, or for tail handling,
buffer layout and queue ownership.
Only the evaluator can confirm whether the repair passes.

## Budget and evidence economy

Work within the experiment’s configured budget. The failed candidate and its evaluator diagnostics are already supplied; read entry source once, do not run builds, tests or the evaluator and complete the requested delivery promptly.

## Deliver the edit

Repair the existing files under `candidate/` at the exact paths listed in
`editablePaths` in `context/input.json`. Keep task and comparison files
read-only. Exclude tests, timing code, external writes and placeholders.

Explain the reported defect, the repair and the invariant preserved in your
final reply. If no supported repair exists, leave the candidate unchanged and
explain why. The Policy decides whether to continue the repair attempt.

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

Repair correctness first. A repair need not prove speedup before it is submitted
for formal evaluation; do not use local timing as a promotion decision.
