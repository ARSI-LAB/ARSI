# Reflection configuration and edit authority

### reflection-recipe-policy-precedence

When resolving Reflection settings, trace omission, `false`, `true` and a Recipe `configFile` against the Policy declaration. Omission can inherit the Policy file, false disables, and true requires an effective file. A Recipe file replaces the whole Policy configuration, including its edit grant, and can enable Reflection over a disabled Policy. With both declarations absent, an unchecked Doctor result and no Reflection-only Agent are valid. Memory has separate defaults.

### reflection-explicit-target-authorization

When discovering editable resources, resolve Recipe overrides first, then apply `targets.include` and exclusions to binding fields. Path annotations support resolution, preflight and locking. Edit permission needs an explicit grant. On fresh enablement, reject explicitly remote targets, a wildcard with no eligible local resource, and a selection emptied by exclusions. A named binding wildcard may cover eligible local resources. Operator Search limits edits to proposer prompts and the summarizer prompt, leaving evaluation inputs and scripts read-only. A supported historical empty-target lock may still resume.

### evolution-agent-binding-defaults

When changing the built-in Memory or Reflection Agent resolver, trace explicit and omitted `agentRef` through locking and reload. With one Policy-declared Agent binding, omission reuses it. With zero or several, check the internal Pi fallback and its required model configuration. An explicit reference to one of several declared Agent bindings changes the choice and can be necessary.

### learning-trigger-consumer

When a Policy moves a learning trigger or changes a Recipe's round count, trace executed iterations and the next consumer of the update. Include Operator Search's nested metrics loop when enabled. A disabled loop can emit completion without an iteration and count toward an explicit loop-end trigger. A single-round Recipe ending in holdout promotion can disable inherited Reflection that only edits inputs for a future proposal.
