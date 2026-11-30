# Changes to plugin integration

### preserve-working-plugin-entrypoints

When a PR changes how an existing plugin registers, binds to a Policy or receives configuration, follow one previously valid plugin and Recipe through the proposed loader. Identify the first call or setting an adopter would have to change. Then try the same feature through the current extension points. For example, a plugin that already exports `register(registry)` can register another implementation, and a Recipe can select it for an existing binding. If that serves both existing callers and the new use case, request that change. If a break is necessary, name the failing case and the migration step.
