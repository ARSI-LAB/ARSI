# Review snapshots and inputs

### incremental-review-baseline

When patch selection changes, trace the last completed review through an append, an amend, a rebase with a fetchable old head, and a merge from the target. Reuse the previous SHA for a valid same-base append. If it is missing, outside the current ancestry, or would include upstream-only edits, use the current full PR merge-base diff and its line numbers. Sources note-229, note-252, note-263.

### review-reference-routing

When preparing Worker or local inputs, trace the protocol, route table, guides and topics to one pinned trusted default-branch commit. Match routes against the full PR path list even on a tests-only follow-up to a source thread. A deleted optional reference may be skipped. A PR edit to a guide is eligible as review evidence. Sources note-229, note-237, note-260.

### windows-review-snapshot-read

When Windows snapshot launch or sandbox settings change, check evidence of a read through the actual review subprocess, such as a harmless value unique to its assigned worktree. A schema-valid response establishes output formatting only. A command event returning the expected bytes establishes the read even if the response quotes them inaccurately. Sources note-225, note-229, note-232.

### review-cli-options-all-passes

When launch options change, follow model and reasoning effort from Worker and local CLI through the main review and conditional verifier. Check validation and user-config isolation on both invocations. Omitted options may use Codex defaults, and a round without verification needs only the main invocation. Source note-257.

### learned-review-publish-preserves-native-skill

When learned routes are published, trace the write and deletion set against the trusted protocol, incumbent routes and native route table. Preserve a topic reached only through `context-routes.json`. An existing routed topic can be updated, and equivalent checks can merge when their scope, exceptions, provenance and routing survive. Sources note-255, note-260, note-263.
