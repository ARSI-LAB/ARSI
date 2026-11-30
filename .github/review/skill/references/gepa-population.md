# GEPA evaluation and population

### gepa-rollout-budget-per-task

When batching, reserving or reporting maxRollouts, count each newly evaluated task instance across baseline, feedback and selection. Check an exact fit and a batch larger than remaining capacity before launch. One SDK invocation can consume several rollouts. A replayed receipt or an unused selection reservation consumes zero new rollouts. Sources note-005, note-033, note-041.

### gepa-round-attempt-accounting

On round-loop or call-identity changes, trace a final-attempt crossover, an ordinary failure, no change, rejection and cancellation during evaluation. Each started attempt consumes maxRounds. Only a finished admission or rejection increments completedRounds. Persist cancellation and avoid starting a fallback mutation after the final attempt. Distinct rounds need distinct calls. Same-attempt recovery may reuse a matching receipt. Sources note-033, note-035, note-036, note-041.

### gepa-score-evidence-eligibility

When converting SDK results or selecting parents, trace executionStatus, measurement and item status, coverage and finite scores through the public adapter. Compare results from compatible tasks, conditions and metric definitions. Preserve an observed zero. A missing scalar, failed run or incomplete selection vector cannot become a measured zero or win a task. A completed evaluation may legitimately score poorly. Sources note-033, note-035, note-036, note-041, note-046.

### gepa-pareto-pruning-coverage

For mutation sampling, trace pruning in aggregate-score order. At each removal every task the candidate leads must still have a remaining leader. On ties use the order in which candidates first appear as task leaders. Several survivors can collectively cover the tasks. Crossover has its own pool and can use an accepted nondominated candidate with complementary edits that wins no individual task. Sources note-038, note-041, note-045.

### gepa-crossover-score-gates

When comparing a merge, identify the gate under review. In upstream-compatible screening, a tie with the stronger parent reaches selection evaluation. For a strict-improvement admission contract, compare against both genetic sources on the same feedback instances, including a reversal of their selection-set ranks. A common ancestor may supply workspace contents. Passing screening alone does not admit the child. Sources note-033, note-038, note-041, note-045.

### gepa-crossover-persist-both-parents

When a merge commits or future parents are chosen, follow both source IDs into the persisted DAG. Exclude a child paired with a direct or transitive ancestor on a later round. The application can construct the merge on a common ancestor, and a single-component Recipe can intentionally disable crossover. Sources note-041, note-056.

### gepa-reflection-evidence-delivery

On changes to reflection evidence, follow public task input, current prompt, Agent output, execution trace and feedback into the actual request for the corresponding task and attempt. Exclude private answers. Inline delivery needs no tool read. For a claim that the Agent retrieved an attachment, check the recorded read. Source archive retention alone establishes availability there. Sources note-033, note-036, note-041, note-042, note-046.
