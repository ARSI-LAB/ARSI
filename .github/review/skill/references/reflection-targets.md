# Reflection configuration and edit scope

### recipe-reflection-config-replacement

When resolving Reflection, trace Recipe omission and true through Policy inheritance, false through disablement, and a Recipe configFile through full replacement of the Policy file. A Recipe file can enable Reflection over a disabled Policy. Explicit enablement with no available file should fail at load. If both omit Reflection, Doctor can report it unchecked. Sources note-211, note-222.

### reflection-binding-scoped-edit-targets

On edit-target changes, resolve `targets.include` by binding and field, expand wildcards within that binding, and apply exclusions. Reject an explicitly selected URL, a wildcard with no local matches, or an empty final set in fresh enabled configs. `x-rsi-path` supports preflight and locking independently of write authorization. A historical empty-target lock may resume by skipping the Agent call. Sources note-211, note-214, note-222.

### reflection-recipe-resource-targets

For built-in target declarations, resolve a Parameter Agent Recipe's tuning prompt, roles and skills, plus Recipe-added guidance for WikiSkill or Gym RSI. Verify the intended resources remain editable. Operator Search deliberately selects only `proposer.promptsDirectory` and `summarizer.promptFile`, even when proposer and evaluator share a task directory. Its hardware context, retrieval scripts and evaluation data stay outside that write set. Sources note-178, note-203, note-212, note-223.
