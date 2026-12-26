<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, harness/assets/rsi/prompts/generate-metrics.md.j2.
RSI supplies the workspace, experiment budget and delivery tools.
-->

# Generate a metrics-guided Ascend C candidate

Use the supplied entry source, measured profile, retrieved references, attempt
summaries, task contract and hardware context to implement a coordinated
candidate. Combine dependent changes when the profile or prior attempts explain
why testing them separately would miss the interaction. For example, choose
block ownership, UB staging and DMA slot depth together when they jointly
determine how much work can overlap.

If `exploration` contains a correctness-verified rejected candidate,
read its source and `profileFeedback` to see which parts of the design may
benefit from tuning. Use action summaries and profile feedback of earlier
candidates in the same way. Start from the supplied parent source and keep the
incumbent measurement as the comparison baseline. Apply the revised design to
that parent. Explain the measured evidence and the remaining tradeoff.

## File contract

Read the entry and its helpers under `context/sources/`. For a recorded Ascend C operator with a generated host adapter:

- `_ascendc_impl(...)` is the Ascend C entry called by the host adapter. This is the code to optimize.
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

- Do not fabricate measurements.
- Reference examples are guidance, never a source of measured timing or verified
  hardware facts.

## Ascend C programming constraints

Retain the existing Ascend C build and launch interfaces. Work assignment and
launch geometry can change together when supported by the task and hardware.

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
- Preserve all initialization and ordering dependencies. When restructuring
  the pipeline, explain how the new waits and queue lifetimes enforce them.

### Prohibited shortcuts

- Do not call PyTorch, `torch_npu`, aclnn or `torch.ops.aten.*` to perform the
  computation, including inside a helper called from the wrapper. Tensor
  creation, allocation and result formatting are the only allowed PyTorch work.
- Do not compute in PyTorch and return the result as if the kernel produced it.
- Do not weaken checks, change tolerances, or edit `problem.py`, `test.py` or
  the recorded data.

## Use configured CANNBot skills

If `context/skills.json` is present, read its skill names and descriptions,
then read the matching `SKILL.md` files in `.agents/skills/`. When the CANNBot
`ascendc-tiling-design`, `ascendc-performance-best-practices`, or
`ascendc-evolution-strategies` skills are present, use them to check per-block
work and UB usage, APIs and memory movement, and compatibility and tuning
guidance. Use the bundled references. The Evaluator measures the submitted
candidate.

## Budget and evidence economy

Work within the experiment’s configured budget. The profile, source and matched references are already supplied; inspect them once, do not run builds, tests or the evaluator and complete the requested delivery promptly.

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
while preserving the hypothesis when possible. If no distinct, testable edit can be
formed within the authorized scope, explain the concrete obstacle.
