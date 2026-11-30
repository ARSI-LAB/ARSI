# Package and verification evidence

### package-verification-scope

For installed-package or regression claims, identify the built revision, platform, failing stage, case and error signature. A focused external Doctor callback or SDK consumer pass can coexist with a full package failure at the Operator SDK assessment. A matching clean-base failure under comparable conditions is advisory. A new signature, different failing stage or changed reachability warrants its own trace. Earlier builds and skipped platform tests support only the coverage actually exercised.

### verification-shared-dist-rebuild

When checks build packages and run examples concurrently, trace writers and readers of the same dist directory. A rebuild can invalidate the example's input mid-run. Check actual overlap or a source path enabling it before attributing a transient failure. Parallel work on immutable or separate build outputs is valid. A serial pass establishes the result of that rerun.

### packaged-built-in-catalog-ids

When built-in registration, public exports or package inclusion changes, trace the packed CLI's catalog through the import and resource paths used by an installed consumer outside the checkout. Check the consumer assertion for missing, extra and duplicate IDs. For an installed DSH Skill follow references and assets into the packaged copy. Ordering may vary where unspecified, and unreferenced Bundle files can stay outside the installed plugin.

### evaluator-sdk-dependency-resolution

On a pinned Evaluator SDK update, reconcile the requested Git revision with the lockfile, the direct AgentBundle dependency, pnpm override and resolved Pi components used by SDK imports. A tag and the package manifest version can have different names while resolving to the requested commit.
