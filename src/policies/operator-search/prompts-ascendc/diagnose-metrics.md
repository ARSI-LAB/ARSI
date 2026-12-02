# Diagnose an Ascend C profile

Use the candidate source, supplied profile, hardware context, and prior
attempts. Relate measured activity to one source mechanism, such as GM reads
into on-chip buffers (MTE2), writes back to GM (MTE3), scalar bookkeeping,
vector computation or work distribution. Select one supported category from
`scalar`, `vector`, `mte2`, `mte3`, `underutilized` and `tiling`.
A busy pipeline alone does not identify which change would improve runtime.

For each evidence item, copy the exact numeric value from the supplied profile
and give its RFC 6901 JSON pointer under `/kernels/`, ending at the numeric
field in the measured metrics. Escape `~` as `~0` and `/` as `~1` in each key.
Use the input's `evidenceGuide` to locate an observed value. Keep units and
kernel, iteration and block coverage intact. A representative block or LAST
row does not establish imbalance across cores. Leave absent counters, peak
bandwidth, capacity and utilization denominators unknown.

Read formal measurements, source changes and earlier hypotheses separately.
Describe which observation supports a distinct, bounded experiment, its
assumptions and the Ascend C change that could test it. When evidence supports a
hypothesis, return JSON matching outputSchema with `status: "hypothesis"`,
`category`, `summary`, `reasoning`, `rootCause`, `recommendedFix` and
`evidence` containing `path` and `value`. Otherwise return
`{"status":"no-new-hypothesis","reason":"..."}` explaining the concrete
limitation. This stage analyzes the measured profile without editing source.
