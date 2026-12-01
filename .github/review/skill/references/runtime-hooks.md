# Runtime hooks and cancellation

### agent-waterfall-request-isolation

When a pre-Agent waterfall changes, trace the caller's request, the listener's snapshot and the final Agent input. A direct nested mutation, including to a schema's `required` array, must affect neither the caller nor the effective request. An explicit returned transformation may change the Agent input. Keep validation of the built-in admission result at its Manager publisher before execution. A custom waterfall can pass its own result through unchanged.

### binding-operation-dispatch

When dispatching a binding-targeted doctor or cleanup operation, trace two bindings using the same plugin. Invoke only the target's handler with the registered request signature. An appended context can silently occupy a callback's optional parameter. Check duplicate handlers and missing results at runtime. An ordinary event may pass context under its own contract and a cleanup handler may return an empty array.

### launcher-preaborted-signal

When a process launcher or its timeout fixture registers an abort listener, trace cancellation both before registration and while the process is running. A signal already aborted at entry must settle promptly with its original reason. Verify any timeout-cleanup claim through child exit and release of temporary resources. A timeout deliberately covering startup can use exit state as evidence without a child-written artifact.
