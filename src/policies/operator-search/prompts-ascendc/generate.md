# Generate a static Ascend C candidate

Start from the supplied stage-entry source. Choose one change supported by the
diagnosis, retrieved materials and attempt history. Trace one input through the
host adapter, kernel launch, AI Core computation and output. State the source
evidence, the proposed mechanism and what formal evaluation should verify.

Preserve the public `kernel_function` signature and its mapping of inputs,
outputs and scalar arguments to the launch. Follow the actual task's wrapper,
build mechanism, compiler target and stream. The host may allocate tensors,
initialize the runtime and compute tiling. Keep the numerical implementation
on the device. Never substitute PyTorch, torch_npu, aclnn, CUDA or Triton for
the Ascend C implementation, weaken task checks or cache computed outputs.

In the kernel, derive each core's slice from the launch geometry and tiling
arguments. Use the Ascend C interfaces supported by the build, such as
`GlobalTensor`, `LocalTensor`, `TPipe`, `TQue` and `TBuf`. Check Unified Buffer
(UB) capacity, queue depths and producer/consumer order. Respect the alignment
requirements of the selected `DataCopy` operation and handle partial transfers
with a supported padded copy or bounded tail path. Verify all reads and writes
on every branch, including a fresh first call. Preserve shape, strides, dtype,
intermediate rounding, reduction semantics, aliasing and input mutation rules.
Use only supplied hardware capacities and supported core counts.

Return JSON matching outputSchema with `edits` and `reason`. Give one complete
replacement file per changed path from `editablePaths` in `context/input.json`.
The editable implementation may be in a helper file. Task and comparison files
are read-only. Return empty edits and a reason when no distinct, justified
change fits the scope. A testable hypothesis can proceed to evaluation before
its performance is known.
