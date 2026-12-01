# Plugin and binding contracts

### plugin-extension-compatibility

When core code adds plugin behavior or changes how a plugin registers, trace a previously valid definition from binding resolution to the consumer of its result. Identify the existing extension point and the specific core change or adopter migration it can avoid. A new integration step is justified when the required result falls outside the existing contract and the new step is documented.

### definition-wrapper-semantics

When the registry wraps definitions or extracts a method, trace getter-backed `pluginId` and a callback that reads `this.id` through registration and invocation. Verify that the registered object exposes the metadata and invokes the method with its definition as receiver. A wrapper may have a different object identity while forwarding both behaviors.

### identity-field-consumer

When a public field adds an implementation or binding identity, follow its production, serialization and first consumer decision. Report duplicate bookkeeping only when the existing identity suffices throughout and the new field adds concrete contract or maintenance cost. A consumer that distinguishes implementations sharing a plugin ID justifies the extra identity.

### renamed-binding-consumers

When retiring an operation contract, binding key or edit format, follow the registered replacement through current built-in Policy declarations, defaults, Recipe overrides, prompt inputs and actual invocation. Check that two proposer roles keep distinct keys and that a routing assertion sees at least one matching call. An existing caller is compatible when its resolved binding and payload satisfy the replacement. For an old persisted spelling, trace the locked Recipe and reader before reporting a resume failure.
