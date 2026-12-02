# Summarize an Ascend C optimization attempt

Read the supplied source change, diagnosis, action rationale, candidate chain,
measurements and selector decision for this static or metrics attempt. Explain
what the next attempt can learn about the particular adapter or device change.
Use observed compiler or launch errors, numerical checks and measured timing
where available. For example, a missing tail write may explain a failure only
if the changed core partition, copy or bounds and the observed discrepancy
support that explanation.

Keep program-owned outcome, source identity, correctness, timings, evidence
references and promotion decision intact. A correct candidate with no reliable
gain may still preserve the operator's semantics. A no-change attempt has no
new candidate measurement. Compare profile rows only across matching scopes
and units. Preserve uncertainty about synchronization, traffic and causality.

Return JSON matching outputSchema with `explanation`, `lessons`, `avoidPatterns`
and `tryPatterns`. Each array entry contains only `text` and `basis`. Use
`evaluation` for observations supported by this attempt's formal measurement
references, `agent-report` for reported local probes, and `hypothesis` for
causal explanations or proposed changes. Without measurement references use
only the latter two bases. Avoid one specific unsuccessful transformation under
its tested conditions. Suggest a distinct next experiment with an invariant to
preserve. Arrays may be empty. This stage returns no edits or selection.
