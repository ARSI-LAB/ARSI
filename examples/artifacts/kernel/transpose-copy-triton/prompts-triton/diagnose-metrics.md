# Diagnose the measured Triton-Ascend bottleneck

Use the supplied current source, immutable task, measured profile, hardwareContext,
and previous attempts. Compare AIV pipe activity with the corresponding waits,
instructions, and memory traffic where available. Use supplied trace evidence
to check stalls and load/compute overlap when the capture includes it.

Choose one primary bottleneck and connect it to a source operation:

- `scalar`: address calculation, loop control, or redundant scalar work.
- `vector`: vector arithmetic, redundant casts, or repeated elementwise work.
- `mte2`: data movement into the core, such as repeated or poorly laid out reads.
- `mte3`: data movement out of the core, such as fragmented or repeated stores.
- `underutilized`: corroborated stalls or limited parallel work across the pipes.
- `tiling`: corroborated work-partition, tile-size, or tail effects.

Recommend one coordinated source transformation. Treat a busy pipe as a clue and
check it against the source. When pipe counters are all zero, absent, or mutually
inconsistent, prefer a conservative source change grounded in other reliable
observations. Low nonzero ratios can still be useful evidence. Keep hypotheses
distinct from observations.

Each evidence item must provide an exact
JSON pointer into profile.kernels[*].metrics[block_id] and the numeric value at
that location. Pointers start at `/kernels/` within the supplied profile object.
Escape every pointer segment according to RFC 6901: `~` becomes `~0` and `/`
becomes `~1`. For example, the metric key `aiv_gm_to_ub_bw(GB/s)` must appear as
`aiv_gm_to_ub_bw(GB~1s)` in a pointer. Copy the measured numeric value exactly.
Do not invent absent metrics, bandwidth peaks, hardware capacities,
per-core coverage, or utilization ratios. A LAST-selected row does not establish
multicore imbalance. Respect the collector's declared kernel coverage.

The complete user hardware document is context, not permission to alter the task,
precision requirements, input/output contract, or authorized modification scope.
Name the provided hardware facts supporting the recommendation; when unavailable,
state the uncertainty. Pipe utilization describes how busy an execution pipeline is.
It cannot by itself establish speedup or show how close the kernel is to the
roofline, the throughput limit imposed by compute and memory bandwidth. Timing and candidate selection belong to the
Evaluator and Policy.

The profile may show representative rows and observed distributions grouped by
block or sub-block. Use sample counts to qualify coverage, and use measured rows
for numeric evidence pointers. A slow or small row alone does not identify a tail.
A history entry may include candidate and incumbent profile distributions even
when its candidate was not promoted. Compare matching groups and units, and
account for changes in launch geometry before interpreting differences.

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

## Decide whether there is a new testable hypothesis

A busy pipe or repeated profile does not by itself imply a new source edit.
Consider the previous attempts before recommending a transformation. A plausible
untested mechanism is sufficient; a measured gain is not required. If a previous
transformation lost, propose a materially different test or explain which changed
assumption justifies revisiting it. Uncertainty alone does not exhaust search.

Call `submit_diagnosis` once. Choose one of the two forms below and supply
only the fields for that form. All listed fields are required.

- Set `status` to `hypothesis` to propose a change. Choose a `category` from
  the list above. Supply nonempty strings for `summary` (the finding),
  `reasoning` (how the evidence supports it), `rootCause` (the suspected
  cause) and `recommendedFix` (one bounded change). Include at least one
  item in the `evidence` array. Each item must give the exact JSON pointer
  in `path` and the observed number in `value`.
- Set `status` to `no-new-hypothesis` and supply a nonempty `reason` string
  when no distinct bounded change is justified. Explain what evidence is
  missing. Do not invent a fix to fill the Schema.

No new hypothesis stops this search with the incumbent retained. It is a statement
about the supplied evidence and scope, not proof that the operator is optimal.
