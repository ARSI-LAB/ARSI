# Doctor preflight and dispatch

### cli-first-launch-directory-creation

For changes to shared CLI startup or Doctor dispatch, trace an ordinary command from an empty CLI home. Ensure its runtime and output directories exist before first use. Help and diagnostics that only use temporary storage can defer initialization.

### doctor-cross-binding-field-location

When GEPA baseline validation changes, trace the unresolved baseline through the referring binding to the configuration field the user must edit. A diagnostic can name the component reporting the problem as well as the binding owning that field.

### doctor-static-and-invalid-paths

On preflight dispatch edits, follow static mode through Recipe, Policy, binding and declared-path validation. Missing required inputs get field diagnostics. Skipped probes remain unchecked, and static mode invokes no component diagnostics. In full mode, an invalid required path must prevent the affected factory from starting while independent bindings still run. A deferred task-image build or an absent optional cache can legitimately be unchecked.

### doctor-operation-registration

For component dispatch changes, trace an installed external definition through ordinary registration to its diagnostic with effective binding config. Keep component probes with their plugins, and preserve getter-backed plugin identity when wrapping definitions. A component with no dedicated handler still receives the generic checks. A shared plugin adapter can serve several evaluators.

### doctor-probe-timeout-and-cancellation

When changing Doctor-managed checks, follow the per-probe 60-second default into instance preparation and container startup, including any old phase caps. Trace cancellation before result finalization and await cleanup of the cancelled probe. An already finalized result may stand. Delegated SDK deadlines can differ.

### doctor-result-aggregation-contract

On DoctorResult or report assembly changes, follow local check IDs, statuses, explanations and missing resources through binding and plugin attribution, redaction and exit status. Prefix IDs once. Map completed SDK checks directly. An optional missingResources collection can be omitted when empty.
