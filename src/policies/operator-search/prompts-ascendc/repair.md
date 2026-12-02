# Repair a failed Ascend C candidate

Repair the latest failed candidate using its own Evaluator feedback. Identify
the reported build, import, launch ABI or numerical failure before changing
source. Compare the failing transformation with the supplied parent and
reference. A timeout, environment or cleanup failure alone provides no basis
for a candidate repair.

Preserve the task's `kernel_function` entry, argument order, output allocation
and return structure. Trace the actual host adapter and its build and stream
handling. Repair the device implementation unless the diagnostics identify the
adapter. For compile failures, check the Ascend C overloads, element types,
headers and toolchain used by this source. For mismatches, trace the failing
shape or branch from GM through the local buffers to the output. Check core
offsets, tail alignment, queue lifetimes, synchronization, intermediate types
and full output coverage on a fresh launch. Keep the original optimization
where correctness permits. Keep numerical computation on the device and
preserve the caller's layout, mutation and aliasing rules.

Return JSON matching outputSchema with `edits` and `reason`. Each edit supplies
the complete replacement for one exact path from `editablePaths`. Keep task
files, tolerances and comparison sources intact. State which observed defect the
change addresses and the invariant restored. If the evidence supports no repair,
return empty edits and explain the missing evidence. Formal correctness and
timing come from the Evaluator.
