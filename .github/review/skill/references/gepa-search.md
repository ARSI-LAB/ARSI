# GEPA search and accounting

### gepa-rollout-instance-budget

When GEPA changes rollout budgets or batches evaluations, count fresh task executions in the baseline, parent comparisons, proposal evaluation and fixed selection set. Trace a batch larger than the remaining allowance and an exact-fit attempt. Reserve the work needed before dispatch and charge actual rollouts once per receipt. One SDK run can execute several tasks and count once toward a separate run quota.

### gepa-attempt-accounting

When changing the round loop or stop path, trace a no-change proposal, a failed evaluation, an evaluated rejection and a successful crossover in the final attempt slot. Check `maxRounds` at dispatch and advance `completedRounds` only for a valid evaluated decision. Recheck cancellation after the last awaited evaluation before returning or persisting completion. An interrupted attempt can consume a slot and leave the previous completed count intact.

### gepa-score-gates

When converting scores or admitting candidates, require usable item and measurement statuses and complete, finite scores under comparable task conditions, measurement conditions and metric definitions. Preserve a measured zero. Compare on the same feedback batch, then check the fixed selection set independently. A mutation must improve on its source. A crossover tying the stronger genetic parent may proceed to selection, even when its workspace starts at a common ancestor. Passing that gate permits a later selection rejection.

### gepa-pareto-coverage

When mutation parent sampling changes, build task leaders from complete score vectors, include ties and group by candidate reference. Trace pruning in aggregate-score order, respecting first appearance among tied leaders. Remove a leader only while other retained leaders collectively cover every task it leads. Give each survivor one sampling entry weighted by tasks led. Equal vectors may lose a redundant leader, while distinct tied leaders can each carry indispensable coverage.

### gepa-crossover-lineage

When choosing crossover pairs, inspect the eligible accepted population independently of the mutation leader pool. A complementary non-dominated candidate can have zero task wins after a specialist joins. Trace both genetic parents into the persisted lineage and exclude pairings with direct or transitive ancestors. The common ancestor may provide the merge workspace. Zero crossovers is valid when the schedule or pair eligibility rules yield none.

### gepa-direct-policy-invocation

When GEPA changes its measure or revise bindings, trace the actual caller through baseline, feedback, proposal and selection. On the direct Policy path, invocation failures must propagate and malformed proposal output must remain distinct from a valid no-change result. A routing assertion needs at least one matching call to demonstrate that the Policy invoked the binding. The optimizer can use Application to construct a deterministic crossover.
