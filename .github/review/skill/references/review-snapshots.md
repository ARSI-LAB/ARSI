# Review snapshots and inputs

### incremental-review-baseline

When patch selection changes, trace the last completed review through an append, an amend, a rebase with a fetchable old head, and a merge from the target. Reuse the previous SHA for a valid same-base append. If it is missing, outside the current ancestry, or would include upstream-only edits, use the current full PR merge-base diff and its line numbers.

### review-reference-routing

When preparing Worker or local inputs, trace the protocol, route table, guides and topics to one pinned trusted default-branch commit. Match routes against the full PR path list even on a tests-only follow-up to a source thread. A deleted optional reference may be skipped. A PR edit to a guide is eligible as review evidence.

### windows-review-snapshot-read

When Windows snapshot launch or sandbox settings change, check evidence of a read through the actual review subprocess, such as a harmless value unique to its assigned worktree. A schema-valid response establishes output formatting only. A command event returning the expected bytes establishes the read even if the response quotes them inaccurately.

### review-cli-options-all-passes

When launch options change, follow model and reasoning effort from Worker and local CLI through the main review and conditional verifier. Check validation and user-config isolation on both invocations. Omitted options may use Codex defaults, and a round without verification needs only the main invocation.

### learned-review-publish-preserves-native-skill

When learned routes are published, verify that the worker reads the evaluated `context-routes.json` and that every retained binding still loads its topic. Keep path bindings in that table. Merging equivalent checks must preserve their trigger and exceptions.
