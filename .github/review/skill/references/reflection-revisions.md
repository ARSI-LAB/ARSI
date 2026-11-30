# Reflection snapshots and writeback

### reflection-covering-root-selection

On covering-root changes, trace a selected directory and a separately selected nested file through Recipe load, Doctor, locking and run. Group by canonical source location, read contents from locked bindings, project the file once and preserve both owners' scopes. A link or junction above the root can resolve to one physical group. Conflicting file and directory declarations at the same canonical path may fail. Sources note-189, note-195, note-196.

### reflection-one-record-per-effective-round

When creating or reusing revisions, trace two effective rounds that edit different resources. The second begins at the active joint resourceRef and preserves the first edit. Each effective round creates one revision with its parent, snapshot and affected bindings. Multiple binding receipts may reference that same snapshot. Their count alone cannot establish independent activation. Sources note-188, note-189, note-195.

### reflection-initial-revision-rollback

For changed-root filtering, trace the initial revision after generated edits change live files. Preview against the current destination, restore original contents in place where permitted, and export the full baseline to a fresh directory, including declared empty directories. For a generated revision, skip unchanged protected roots and treat permission-only differences as changes. Reapplying a restored baseline may report no changes. Sources note-191, note-195, note-196, note-206.

### reflection-configured-publication-path

When path canonicalization or export changes, retain the configured path and its provenance for in-place checks. Verify that a revision captured under a linked ancestor refuses in-place writes both while the link exists and after an ordinary directory replaces it. The Recipe may still load and run, and CLI or Dashboard preview and export to a separate permitted directory should remain available. Sources note-178, note-184, note-191, note-206.
