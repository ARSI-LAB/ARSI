# Gym evaluation and candidate reporting

### gym-runtime-instance-identity

When a runtime service contract used by Gym adds an instance key alongside a candidate reference, trace both values through the callers and lookups. Flag the added key only if the candidate reference already distinguishes every instance in that lookup scope and callers have no independent use for the key. A separate key can be necessary when independently managed instances share a candidate reference in that scope.

Source arsi-lab/arsi#44.

### gym-example-initial-request-contract

When a Gym evaluator client change affects the example's first evaluation request, compare the serialized payload with the formats accepted by the receiving evaluator for the supported pairing. Report a mismatch only when source evidence establishes it. An explicitly accepted newer format is valid for that pairing.

Source arsi-lab/arsi#44.

### gym-policy-effective-candidate-measurement

When a Gym RSI policy change affects candidate selection or measurement reporting and the effective candidate can differ from the search winner, trace the reported result to the effective candidate's measurement. Report the search winner's measurement separately when it is exposed. Both fields can use the same measurement when the selection contract guarantees that the effective candidate is the search winner.

Source arsi-lab/arsi#44.
