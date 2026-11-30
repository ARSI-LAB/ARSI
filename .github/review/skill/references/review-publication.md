# Review admission and publication

### external-pr-label-authorization

For admission edits, trace OWNER, MEMBER and COLLABORATOR through the automatic path. For other associations, check case-insensitive `ai-review` opt-in without collaborator-permission queries, label-event lookups or legacy comment authorization. A read-only collaborator can qualify by association. Label-before-summary timestamps alone do not establish the admission path. Sources note-257, note-262.

### label-on-first-review-activity

When automatic labeling changes, trace a ready PR past the current head's successful Linux gate to the first actual Codex review activity. Pending CI, snapshot preparation and a session that fails during startup should produce zero automatic writes. Repeated polls or verifier events reuse the label. A manual opt-in may already exist, and a failed automatic label write should still allow a completed review to publish. Sources note-244, note-261, note-262.

### draft-worker-publication-gate

When the Worker polls readiness, trace Draft to Ready and back to Draft on one SHA. Skip review and automatic labeling while Draft, check that head's Linux result on Ready, and recheck readiness before publication. An in-flight model can finish after redrafting if its output is withheld. An existing label may stay. Sources note-241, note-261.

### finding-location-validation-by-severity

For validator or publisher edits, trace a mixed result against full PR line numbers. Important can use RIGHT additions or visible context and LEFT deletions. A summary Nit or Pre-existing item may cite any valid line in a changed file. Drop an invalid summary path individually so a valid sibling still publishes. Sources note-225, note-229, note-252.

### thread-resolution-permission-fallback

When settling fixed or accepted threads, trace an explicit GraphQL permission denial through a credential-free warning, a manual resolution hint and the sticky summary for the reviewed head. Transport errors, throttling and server failures must propagate. If a reply succeeded before resolution failed, retry the resolution on that SHA without a second reply. Sources note-257, note-261, note-262.

### settled-unresolved-thread-across-heads

When filtering threads or suppressing duplicates, trace an unresolved thread across a push. A correctly placed fixed, accepted or disagree marker with a full commit ID from the current Worker suppresses re-review and a second disposition reply. Keep the unresolved thread in same-`bug_class` deduplication. A contributor-authored lookalike leaves the thread eligible. Sources note-257, note-261, note-262.

### skipped-round-summary

For timeout, rate-limit and skip paths, keep the last completed findings paired with their reviewed SHA. Preserve summary-only text and working inline links. A first-round skip may stand alone. Reprocessing the same PR and SHA should not consume another review round. Sources note-227, note-229, note-252.
