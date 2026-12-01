# CI scope and required checks

### ci-documentation-only-classification

When the CI classifier changes, check both ends of renames in the event's actual diff. The documentation shortcut requires a nonempty diff entirely under `docs/` or in root-level Markdown files. A nested production prompt, a mixed diff or an empty diff takes the normal path. If scope moves between jobs, follow base and head SHAs and classification flags through job outputs to the consumers for PR and merge-group events. Job-local environment writes suffice for later steps of that same job.

### ci-required-job-results

When scope gates required jobs, trace a failed scope, a successful docs-only scope and a full run with one failed Windows shard. The required Windows aggregate must reflect scope and every required shard. A successful docs-only classification may skip heavy steps and still return a required success. Packaging can gate its steps separately. Check actual job and step conclusions for the reviewed head and event before crediting verification or suppressing an L1-covered finding.

### ci-review-gate-matchers

When CI jobs, steps or run titles change, trace discovery of the Linux gate and the executed docs, full-check or bridge step through the Worker's matcher and fixtures. Check the display-title fallback for fork PRs. A coordinated rename is valid when the Worker can still find the correct gate for the current head.

### ci-windows-shard-discovery

When a Windows matrix, runner invocation or test glob changes, compare the combined shard selections with the unsharded TypeScript and MJS test inventory. Check omissions and double execution. Individual shards can select disjoint subsets.
