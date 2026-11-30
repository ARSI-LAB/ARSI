# Runtime hooks and cleanup

### call-admission-at-manager-boundary

When changing either built-in pre-Agent-call hook, trace a rejection-shaped result through generic Cordis dispatch to the Manager admission check. Either built-in hook can block execution. A custom waterfall may pass that shape intact to its own publisher. Sources note-174, note-182, note-206.

### call-hook-request-isolation

When exposing an Agent request to listeners, trace direct writes to goal and nested outputSchema.required through to caller and backend. Pass a detached recursively frozen request. A returned adjustment may change the effective Agent input while preserving the caller's original. Sources note-174, note-182, note-206.

### cleanup-historical-bindings-after-result-reuse

When same-ID resume or explicit cleanup changes, trace a fresh process that reuses every evaluation result. Enumerate current and archived binding/plugin pairs and use the newest saved configuration per pair, even if no evaluator instance was recreated. Dispatch each eligible owner once. Two configurations sharing an image ID need separate ownership evidence before inferring a collision. Sources note-163, note-165, note-170.

### cleanup-dispatch-targets-one-binding

For targeted cleanup dispatch, trace two bindings using one plugin. Address the specified binding, pass exactly its request, and keep a temporary instance in its isolated scope until its asynchronous handler settles. An empty array is a valid result. Ordinary broadcast events may supply RuntimeContext under their own contract. Source note-169.

### cleanup-preview-pin-evaluator-network-path

When preview or SDK cleanup resolves an explicit network config, follow that path into the operation even if it disappears after preflight. A missing file should leave cleanup pending without creating network config or cleanup records. An existing readable file can be used for a read-only preview. Source note-170.

### cleanup-custom-fact-store-enumeration

On cleanup enumeration changes, use filename IDs only for built-in FileFacts. Follow a custom FactStore through manager.list even if it happens to expose listIds for internal keys. FileFacts can enumerate filenames to report a malformed experiment and continue. Source note-170.
