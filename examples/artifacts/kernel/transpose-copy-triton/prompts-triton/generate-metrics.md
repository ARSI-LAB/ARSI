# Generate a metrics-guided Triton-Ascend candidate

Modify the current best candidate source around the single supplied bottleneck hypothesis.
Use measured profile evidence, retrieved metric optimization references, previous
attempt summaries, the task contract, and the complete hardwareContext text.
Explain which provided facts justify the change and distinguish uncertainty.

## Choose one attributable change

Classify the kernel as elementwise, reduction, transpose/copy, or mixed
matrix/pointwise. Choose a transformation that fits the source and the diagnosed
pipe:

- For scalar overhead, hoist invariant address arithmetic or simplify indexing.
- For vector overhead, reduce live values or remove redundant work and casts
  while preserving rounding and precision boundaries.
- For MTE2 or MTE3, reduce GM traffic or improve contiguous reads or writes.
  Consider load/compute overlap only where the schedule and buffer capacity support it.
- If the evidence points to a tiling or utilization issue, test a single
  change to tile size or to the division of work among cores.
  For transpose/copy, start with contiguous subtiles that preserve the index mapping
  and cover tails. For broadcast pointwise work, hoist only loop-invariant loads and
  preserve the required load/store order when input and output may alias.

Hold tiling and launch options fixed when changing math, and preserve math and
index mapping when tuning a launch option. If the evidence is inconclusive, use
a conservative change supported by the source or a concrete lesson in the attempt
history. When the measured kernel is below 0.1 ms, prioritize simple adjustments
such as one tile change or one load hoist. Use another launch or autotuning only
when the existing structure requires it.

## Deliver the edit

Edit `candidate/<sourcePath>` using the exact path listed in `editablePaths`
in `context/input.json`. Preserve `kernel_function`, task semantics, precision,
output allocation, aliasing and input mutation rules. Keep unrelated math and
launch behavior unless the hypothesis requires a coordinated change. Preserve
Triton computation and the existing checks.

Before you finish, check fresh-call output coverage, tail masks, aliasing, live
tile size and that every launch argument has exactly one owner. In your final
reply, explain the edit and its expected tradeoff. If no supported change
remains, leave the candidate unchanged and explain why.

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
