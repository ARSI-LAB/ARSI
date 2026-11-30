# Evidence delivered to learning agents

### evidence-view-defaults-by-consumer

When changing a view or its inheritance, inspect the resolved Recipe and the actual Agent payload. Memory and Reflection default to training. `context.readEvidence` and `proposer.agent` default to execution. Parameter Agent's inherited Proposer needs training-summary for throughput and latency. Harness² keeps blind execution for its learning hooks, Operator Search needs benchmark metrics and correctness diagnostics, and GEPA distinguishes Proposer summaries from training for Memory and Reflection. A full Runtime archive is compatible with a restricted model payload. Sources note-042, note-209, note-214, note-222.

### holdout-filter-derived-evidence

On step exclusion or evidence projection edits, follow an excluded measurement through selector input and output references, comparison values, compact and full call records, diagnostic logs and descendant Agent workspaces. Check GEPA validation and Pareto-selection paths and WikiSkill validation and test trajectories. Authorized training comparisons and independent eligible branches remain visible. Holdout records stored only for evaluation are valid. Sources note-168, note-178, note-212, note-222.

### training-summary-budget-retention

When changing byte allocation, inspect the score summary, comparisons and index in a workspace whose budget fits those files but not the whole trace. Preserve readable `training-summary.json`, `comparisons.json` and `index.json` before optional traces. The reported 8 KiB case is a fixture, and optional files may be shortened. Sources note-212, note-222.

### reflection-step-filter-memory-receipts

When Reflection filters call evidence, trace the synthetic `_memory` update receipt through a Policy-step allowlist. Preserve it when its binding is eligible while continuing to filter ordinary Policy calls by step. An explicit Memory binding exclusion may remove the receipt. Sources note-178, note-206.

### agent-prompts-match-workspace-artifacts

For changes to prompt text or staging, trace each named input to the files delivered to that caller. Parameter Agent receives Memory through project instructions and the read-only `context/memory/` mount. WikiSkill Memory receives comparisons at `context/evolution/comparisons.json`. A prompt may still use `context/input.json` for ordinary run inputs. Sources note-176, note-203, note-212, note-223.

### resume-uses-locked-evidence-view

When changing defaults, lock format or resume, follow an old experiment whose recorded view differs from today's default. Cleanup and recovery must read supported legacy locks with omitted learning fields as well as current locks. Resume uses the recorded view where present. A fresh experiment resolves current configuration. Sources note-176, note-184, note-214, note-222.
