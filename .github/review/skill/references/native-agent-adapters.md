# Native agent adapters and fixtures

### timeout-fixture-preaborted-signal

When fake launcher timing or abort handling changes, trace delayed startup after the deadline. Before waiting for an event, handle a signal already aborted at entry and settle with its reason, as production does. A live signal can wait for a later abort. The last passing test printed by a stalled shard does not identify the pending launcher.

### claude-code-rendered-message-literal-delivery

When the Claude Code adapter changes task-text transport, trace command-shaped text through native parsing to the model and verify structured output still works. A documented literal-input path that preserves the rendered task satisfies the check.

### opencode-config-expansion-before-parsing

When adding OpenCode config preprocessing, compare the adapter's order with native placeholder expansion, including an unquoted environment placeholder in instructions. A config that remains invalid after native expansion can fail normally.

### dsh-resume-preserves-execution-directory

When generated schema files contribute to the DSH workspace key, trace an existing session resumed with unchanged workspace content and a revised output schema. Preserve its original execution directory. New sessions may use schema-specific directories.

### doctor-probes-settle-before-cleanup

When Claude Code Doctor runs help and version probes in parallel, trace either failure order. Ensure both processes have exited before removing their shared temporary directory and preserve the original failure. A supervisor that stops and awaits the sibling before cleanup satisfies the requirement.
