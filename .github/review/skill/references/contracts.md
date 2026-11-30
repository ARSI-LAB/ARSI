# Scope and contract reuse

### smallest-supported-extension

Before changing `src/` or adding a public contract, trace the requested behavior through the existing plugin, Policy and Recipe. For example, a new evaluator can implement an existing contract and be selected in a Recipe. Show which binding accepts its inputs and which caller consumes its result. If that path works, identify the core edits or contract declaration the author can remove. If it fails, name the operation or result the current contract cannot express. That gap defines the smallest justified core change.

### remove-speculative-identity-fields

For a field such as `implementationIdentity`, trace its producer to the first consumer that makes a different decision because of its value. Check the existing source of identity. For example, the measurement manager already has the registered plugin identity. If the extra field merely copies that value or anticipates a future check, remove the field, its calculation and its pass-through schema entries. If a stored measurement ID or cache key depends on a distinct implementation digest, show which two implementations would otherwise collide before proposing removal.
