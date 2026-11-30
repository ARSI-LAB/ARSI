# CI scope and required checks

### docs-only-ci-classification

When the scope classifier changes, compare a nonempty diff entirely under `docs/` or in repository-root Markdown with an empty diff, a mixed diff and a nested production prompt. Only the first takes the docs shortcut. Check both paths of a rename. A root README plus a guide qualifies. Trace the decision to Linux, Package and Windows steps. Sources note-225, note-231, note-234, note-263.

### ci-required-status-gating

When splitting jobs, trace scope flags and base/head SHAs through declared job outputs on both `pull_request` and `merge_group`. The Linux docs checker needs `RSI_CI_BASE_SHA` and `RSI_CI_HEAD_SHA`. Gate Package work at step level so its required status reports. On a noncancelled run the Windows summary fails on scope failure, passes on docs-only success and otherwise needs matrix success. Successful docs-only scope can skip every Windows shard. Sources note-234, note-252.

### ci-review-name-matching

On a job, step or run-title rename, check required status names, the Worker's current-head `CI / Check (Linux)` lookup, the `greenRules()` labels for Run documentation checks, Run full checks and Run bridge tests, and fork `display_title` matching. Verify each L1 suppression against a successful, executed step on the reviewed head. A passing job can contain skipped tests. An internal job-key rename can preserve every display-name match. Sources note-229, note-234, note-252.

### draft-ci-state-transitions

For readiness triggers and cancellation groups, trace a Draft PR, Ready without a push, and redrafting during CI. Skip jobs before runner allocation, run the normal checks on the same head when ready, and cancel active work on redraft. A skipped workflow record on a draft is expected. Sources note-244, note-261.

### windows-test-shard-membership

When Windows shard patterns or shell arguments change, trace TypeScript and JavaScript module test discovery on Windows. Every eligible test file should belong to exactly one shard. Platform-specific skips can change test totals while file membership stays complete. Sources note-005, note-234, note-246.

### bridge-checkpoint-tree-records

For bridge import_plan checkpoint changes, trace Windows tree records through Git serialization and restore. Check that newline conversion preserves entry names byte for byte. NUL-delimited Git records can satisfy the contract. When a native Windows failure is cited, compare the same symptom on the upstream Windows baseline. A Linux pass covers the Linux path. Sources note-227, note-259, note-262.
