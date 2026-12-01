# Reflection revisions and writeback

### reflection-covering-root-ownership

When grouping selected resources, trace a selected directory and a separately selected nested file through load, locking, staging and publication. Group canonical original source paths, read initial contents from locked copies and preserve each declaration and owner. Publish the covering tree once, retaining required nested files and declared empty directories. Disjoint roots may publish separately. Separate locked copies can represent one shared source tree.

### reflection-linked-resource-writeback

When path resolution changes, trace a Recipe under a symlinked ancestor or junction through load, Doctor and run. Preserve the configured destination and recorded link provenance across canonical grouping. Check in-place refusal both for a captured linked path later replaced by an ordinary directory and for a destination switched to a link after validation. A linked input may load and its revision may export to a permitted destination.

### reflection-joint-revision-lineage

When joint revision generation, activation or history changes, trace two effective rounds touching different bindings. The second starts from the active joint snapshot and carries the first edit forward. Check one generated history record per effective round, its parent and affected bindings. Several per-binding activation IDs can legitimately refer to the same snapshot. An unchanged binding need not reload.

### reflection-initial-revision-destinations

When preview, apply or export selection changes, compare the initial revision with the current destination after a later edit. CLI and Dashboard preview should show the pending restore, apply should restore writable baseline files, and export to an empty directory should include the full baseline. Reapplying can then be a no-op. A generated revision may skip roots unchanged from baseline, including protected roots. A changed protected root blocks in-place apply and can still export elsewhere.

### snapshot-writeback-recovery

When Memory or Reflection replaces several resources, trace staging of all targets, failure after the first replacement and the next lock acquisition. Verify rollback of already published targets under the resource lock and protection of intervening external edits. Runtime readers sharing a two-rename publication path must synchronize across the interval when the destination is absent. A failure before publication only requires staging cleanup.

### reflection-shared-artifact-compatibility

When shared-root artifact naming changes, follow the complete paths for a multi-owner root and a binding named `shared` through collision checks and lookup. Check preview, apply and export of revisions using the former `resources/shared/` layout as well as the separate `_shared` namespace. A common text prefix alone leaves a collision unproven, and a fallback reader can preserve a supported revision.
