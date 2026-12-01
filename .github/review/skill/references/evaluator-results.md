# Evaluator results and acceptance

### evaluator-sdk-execution-status

When adapting SDK item records, trace the native `executionStatus` to public item details and optimizer input. Preserve native status, map completed execution to succeeded and agent timeout or failure to failed, and let cancellation take precedence. Missing or unrecognized statuses stay unknown. A completed item can score zero or miss its task pass criterion and still have succeeded execution.

### evaluation-completion-evidence

When an acceptance gate changes how it recognizes an iteration, link the candidate's parent, Application commit, invocation receipts and native evaluations to the same attempt. For an unknown item, use a fallback only when that item's own record establishes execution, a valid score and any required cleanup. A loop owned by a helper can supply the evidence. A preflight concerned with execution and cleanup can proceed with a measured score and a false task pass flag.

### evaluation-split-coverage

When changing task selection or reporting a benchmark comparison, trace source enumeration before filtering and compare actual task IDs, split membership and denominator rules in the native records. A source-level expected count applies before selecting a subset. Account for missing results and timeouts under the stated scoring contract. A search-validation score can be reported separately from an independent final evaluation.
