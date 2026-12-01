# Review publication

### review-finding-location-validation

When validating or publishing findings, use the full PR hunk coordinates even on incremental rounds. Important anchors can use visible RIGHT context or additions and LEFT deletions. An invalid Important anchor blocks advancement of the round. Summary-only Nit and Pre-existing citations may be off-hunk in changed files. Drop an invalid advisory individually so a valid finding in the same result can publish.

### skipped-review-preserves-reviewed-head

When skip or sticky-summary handling changes, trace a completed review followed by a timeout, unavailable backend or rate-limit skip on a newer head. Keep the last completed findings, including summary-only entries, associated with their reviewed SHA alongside the skip notice. A first-round skip can stand alone.

### settled-review-thread-deduplication

When selecting open threads or publishing dispositions, check the marker's position, full commit ID, disposition and author. A prior fixed, accepted or disagree marker from the current Worker suppresses another disposition reply and later re-review of that settled thread. While GitHub still lists it as unresolved, it still blocks a duplicate finding of the same bug class. A similar marker from another account leaves the thread eligible.

### thread-resolution-retry

When a fixed or accepted disposition requires resolution, trace failure after the reply has posted. If every GraphQL error explicitly denies resolution permission, give a credential-free warning and manual resolution hint and publish the sticky summary for the reviewed head. Propagate mixed errors, throttling, transport and server failures. A same-commit retry can finish resolution using the existing reply.
