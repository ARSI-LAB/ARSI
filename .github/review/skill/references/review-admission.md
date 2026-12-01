# Review admission and activity

### review-admission-policy

When eligibility changes, trace the target repository's author association and the configured opt-in policy before review history is loaded. Under label-only opt-in, OWNER, MEMBER and COLLABORATOR qualify automatically. Other authors need the current case-insensitive `ai-review` label. A legacy command alone grants no access under that policy. A fork author can qualify as a collaborator, and label-only admission requires no lookup of who added the label. Apply an actor check only where the configured policy requires one.

### draft-transitions-on-same-head

When Draft gating or workflow events change, trace Draft to Ready and back on a single commit. Draft-gated work should skip runner allocation, readiness should start CI without a push, and redrafting should cancel active gated CI. Check the current head and Ready state again before publishing comments or the summary. A completed CI run or an existing label may stay visible after redrafting.

### review-label-on-first-activity

When the Worker applies `ai-review` as an activity signal, trace an unlabeled eligible head through a passing Linux CI gate to the first substantive model event. Polling, snapshot preparation and a failed model launch must leave it unlabeled. Later events and polls should produce no additional label writes. A label supplied earlier to authorize review is valid. A failed activity-label write by itself need not discard an eligible review.
