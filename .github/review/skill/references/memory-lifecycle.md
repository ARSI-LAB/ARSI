# Memory activation and delivery

### memory-seed-validation-parity

When seed validation changes, trace a valid directory containing an unsupported binary file through Doctor and Runtime startup. Both entry points must inspect content and reject the invalid seed. Their error wording and presentation may differ. A valid text seed should remain usable.

### memory-workspace-version-delivery

When Memory prepares or reuses an Agent workspace, pin the version at call start, verify cached files against it and trace it through materialization to the call receipt. Check a retry after the source changes. For a read-only plugin-provided instruction file, confine writes and permission changes to the private copy and restore its mode. An already writable copy can use the ordinary append path.

### memory-activation-event-lifecycle

When changing Memory startup, recovery or generated-version activation, trace the active pointer and `rsi/memory-activated` through to subscribers and both runtime event guides. Emit when a newly generated version takes effect. Initial seed loading and restoration of an already active version can update the pointer silently.

### nested-learning-failure-recovery

When Pi exhausts retries or a Memory or Reflection update times out, follow the error through Manager to the enclosing update handler. On a recoverable failure, record the failed or rejected outcome, retain the prior Memory reference or active guidance and let the Policy advance. A late result must not activate. Resume can reuse the same terminal receipt without rerunning the update. User cancellation and exhaustion of the experiment's total budget still take the stop path.

### experiment-log-redaction-config

When plugin logging or configuration lookup changes, trace a configured secret through initial and resumed runs and a query of a completed experiment. Use the resolved Memory and Reflection configurations on live paths and the experiment's locked configuration for historical output. Check that emitted logs mask the original value. A changed current configuration need not match the completed run's lock.

### dashboard-learning-run-status

When learning-run statuses or the Dashboard's no-snapshot branch change, trace the value forwarded by observation into the renderer. Runs in `started`, `evidence-prepared`, `prepared` or `validated` should show progress before a snapshot exists. An empty state is appropriate when both the active run and snapshot are absent. A client that normalizes all active stages may check its normalized value.
