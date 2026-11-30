# Operator Search rounds and recovery

### operator-search-learning-trigger-coverage

When rearranging static and metrics loops, follow each completed iteration through the default learning trigger in both phases. Static runs first. With metrics disabled, the metrics loop may emit loop-completed with zero iterations and no per-iteration learning update. Sources note-171, note-184.

### operator-search-persisted-step-paths

When a loop moves, trace its persisted step path through checkpoint lookup and report readers. Verify resume can reuse confirmed results on the new layout and reports can read historical records. A display-label change can preserve the existing step key. Source note-206.

### operator-diagnosis-template-invalidates-saved-analysis

When making a diagnosis template configurable, trace the selected template into the rendered message and saved-analysis reuse on resume or repair. A changed message must invalidate stale analysis. A separate content check can protect reuse even if the resource digest stays the same. Source note-230.

### operator-repair-lock-failure-attribution

When a heartbeat reports ENOENT on repair-ceiling.lock, trace the changed lock lifetime before attributing a regression. A same-revision isolated or full rerun that passes leaves causation open. A changed cleanup path that removes the lock before the heartbeat stops is actionable even if a rerun passes. Sources note-236, note-242, note-260.
