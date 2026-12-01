# Experiment recovery and cleanup

### windows-checkpoint-replace-retry

When replacing a checkpoint or fact on Windows, distinguish writing the temporary file from renaming it over the destination. For a transient `EPERM` at replacement, check a finite retry of the same rename with a bounded wait. Surface persistent and unrelated errors. A held destination handle can exercise this path. A save failure after a valid evaluation belongs to persistence unless evidence ties it to the candidate.

### definition-lock-reader-compatibility

When changing definition locks, implementation identities or their readers, trace cleanup and recovery for both supported legacy records and current Memory or Reflection locks. Include resume with unchanged default configuration after adding a template option. A resumed experiment may use locked resources and evidence settings that differ from today's defaults. A writer can emit only the current format while its readers continue to accept supported old ones.

### resume-cleanup-binding-history

When cleanup selection or resume changes, trace a fresh process that reuses every evaluation receipt after a binding changed plugins. Follow archived Recipe definitions to each distinct binding and plugin pair, using its latest saved configuration. Reach earlier owners even when no new instance was created, and release temporary instances after callbacks settle. An empty result from the replacement plugin can be valid. A prior complete report may serve as diagnostics.

### workspace-cleanup-enumeration

When listing experiments for workspace-wide cleanup, check how a malformed FileFacts record is identified and reported while later valid experiments are processed. Use filename enumeration only for the built-in store whose filenames are experiment IDs. A custom store may expose a similarly named method returning different keys. ID-targeted cleanup already knows its experiment.

### cleanup-resource-ownership

When teardown removes evaluator data or images, trace durable per-task results, the candidate and their index before scratch removal. For images, follow release of run-owned leases through eligibility for deletion, accounting for active consumers and configuration fingerprints. Releasing a lease and deleting an image are distinct operations. A durable receipt or an image still referenced by another run is a valid survivor.

### cleanup-execution-scope

When experiment cleanup calls the config-scoped Evaluator wrapper, trace the command's execute or dry-run choice through to the SDK. The command can default to execution while the public wrapper defaults to preview and requires boolean `true` for deletion. Keep preview scoped to the chosen configuration and check for writes if its network file disappears after preflight. An internal administrative cleanup can have a separate bulk contract.
