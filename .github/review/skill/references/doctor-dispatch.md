# Doctor dispatch and startup

### cli-first-run-directory-creation

When Doctor adds an early CLI path or startup initialization moves, trace an ordinary command with its runtime and output directories absent. Check that each required directory is created before its first use. Help and commands that use only a temporary workspace may legitimately avoid creating persistent directories.

### doctor-preflight-isolation

When Doctor changes mode or binding dispatch, follow readable, missing and invalid declared inputs. Static mode must still perform structural checks and leave callback-dependent probes unchecked without invoking callbacks. In full mode, report a prerequisite failure at the binding and field the user can fix, including a baseline referenced across bindings. An invalid Memory seed blocks its dependent initialization while an independently valid Reflection binding can continue. A component with no specialized callback can still pass generic checks.

### doctor-definition-callback

When component diagnostics move to registered definitions, trace a custom optional doctor method through the public types and dispatch. Check its effective configuration, binding context and result validation, including omitted or explicitly undefined optional fields where the public type allows both. A callback failure must allow independent checks and temporary cleanup to finish. A component may omit the callback and use generic preflight.

### doctor-probe-cancellation

When probe timeouts or teardown change, trace the effective deadline to the stage that owns it. Check cancellation immediately before a pass is committed, and ensure all launched probes using a shared temporary directory exit before removal, including when the first probe rejects. Independently timed SDK work can have its own cleanup grace period. A result committed before cancellation is valid.
