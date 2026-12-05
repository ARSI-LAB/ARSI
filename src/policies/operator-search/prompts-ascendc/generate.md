<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, harness/assets/rsi/prompts/generate.md.j2.
RSI supplies the workspace, experiment budget and delivery tools.
-->

# Generate one static AscendC optimization candidate

Produce one reliable AscendC candidate for the supplied fixed operator. Use the
stage-entry source as this attempt's parent. The supplied static diagnosis and
matching knowledge explain possible mechanisms; previous summaries record what
was tried and observed. Address one primary hypothesis with a small, traceable
transformation. After a verified no-gain attempt, choose a different supported
transformation rather than repeating the same change.

## File contract

Read the entry and its helpers under `context/sources/`. For a recorded AscendC operator with a generated host adapter:

- `_ascendc_impl(...)` is the AscendC entry called by the host adapter. This is the code to optimize.
- `kernel_function(*tensors)` and the `_ASCENDC_*` constants bind recorded
  input tensors to the recorded call positions, allocate output tensors, and
  return the output. Keep this adapter and its constants unchanged unless the
  recorded positional structure itself must be mirrored exactly.

Edit the authorized source file under `candidate/`.
Preserve the public adapter and any recording constants and imports it uses. Do not introduce a different public entry point.

## Correctness and delivery constraints

- Keep the operator's numerical semantics, output shape, dtype, layout, device,
  aliasing, input mutation and allocation ownership.
- Preserve every recorded call shape and dtype; shape and scalar arguments are
  the caller ABI. Do not specialize to one example.
- Do not edit `problem.py`, `test.py`, `task.json` or recorded data.
- Do not replace the device implementation with PyTorch computation.
- Do not weaken checks or change tolerances.

- Do not add runtime asserts that reject valid recorded inputs.
- A candidate must be correct from a fresh first call. Warmups or a previous
  launch must not prefill elements that the selected configuration fails to
  write.
- Do not fabricate measurements or claim an improvement before the evaluator
  produces one.

When the operator structure is unclear, prefer a minimal change and state the
hypothesis.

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

Work within the experiment’s configured budget. Read entry source and `context/input.json` once, rely on the supplied diagnosis and matched knowledge instead of re-deriving them, do not run builds, tests or the evaluator and complete the requested delivery promptly.

When the entry source has several branches (for example a plain copy branch and
one or more reduction/sum branches), keep each branch's reference data path
intact. Do not batch several rows through one shared UB staging buffer or one
bulk id copy unless the indexing, padding and synchronization are verified for
every branch; a transformation that only fits the copy branch is not traceable.

## Deliver the edit

Edit the existing files under `candidate/` at the exact paths listed in
`editablePaths` in `context/input.json`. Preserve the `kernel_function` entry
point and public signature. Keep task and comparison files read-only. Exclude
tests, timing code, external writes and placeholders from the change.

In your final reply, explain the source evidence, the transformation and the
invariants for the Evaluator to verify. State the hypothesis and leave measured
improvement to evaluation. If no supported change remains, leave the candidate
unchanged and explain the reason.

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

A candidate needs a concrete, plausible mechanism and a contract-preserving edit;
it does not need a demonstrated speedup. State the hypothesis and what formal
evaluation would falsify. Uncertainty about performance alone is not a reason
to leave the candidate unchanged. Do not run timing sweeps or use ad hoc local timings to decide
which candidate the Policy should see. Evaluator measures candidates and Selector
decides promotion. Cheap static checks of bounds and coverage are appropriate.

If the recommended implementation violates an invariant, correct the implementation
while preserving the hypothesis when possible. Leave the candidate unchanged only when no reasonable, distinct, testable edit
can be formed within the authorized scope.
explain the concrete obstacle. Do not claim that this proves global optimality.
