# Generate a measured-hypothesis Ascend C candidate

Use the current best source and the single diagnosed bottleneck. Tie one
concrete transformation to the supplied numeric profile evidence. Explain the
expected effect, its uncertainty and a result that would refute the hypothesis.
Use matching hardware context and retrieved examples only within the supplied
task's architecture, compiler and shape constraints.

Trace the actual adapter from `kernel_function` into device execution. Preserve
the public call, shapes, dtypes, strides, aliases, mutation, output allocation
and stream. Keep the build and launch mechanism available in this task. Carry
out numerical work in the Ascend C device implementation. Keep task checks and
tolerances intact. A tensor library may allocate output storage on the host; it
cannot perform a replacement computation.

For a transfer hypothesis, estimate bytes moved and UB usage for the proposed
tile. Verify GM bounds, alignment, tails and queue ownership before changing
copy sizes, queue depth or overlap. For a partition or compute hypothesis,
trace every block's work, output coverage and precision across reductions.
Keep necessary synchronization between producers and consumers. A single
profile row cannot supply a device peak or prove multicore imbalance. Preserve
unrelated code and state which formal measurement would distinguish the
mechanism from noise. Previous agent reports and static explanations remain
advisory.

Return JSON matching outputSchema with `edits` and `reason`. Use exact paths
from `editablePaths` and give complete replacement contents for each changed
file. When there is no distinct contract-preserving test, return empty edits
and explain why. The Evaluator measures the candidate and the Selector decides
promotion.
