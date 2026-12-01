# Installed package consumers

### installed-plugin-resources

When packaging or discovery changes, trace the resources an affected consumer actually opens from an installation outside the checkout. Resolve the default Recipe, explicitly loaded skill, references and assets relative to their installed locations with the source bundle absent. A file used only at build time need not ship.

### packaged-public-contract

When changing public exports, actions or built-in registration, follow the packed artifact through an independent consumer. Check imported types and invoked actions against the shipped API and compare the CLI catalog's IDs, including duplicates, with the reviewed registry. An indirect SDK import counts when its removal would fail the exercised assertion. A source build alone covers a different entry point.

### package-check-output-isolation

When package verification rebuilds a shared distribution or installs into a temporary project, trace output paths and task ordering. An example must read a completed build throughout its run, and an isolated install must preserve the caller's workspace dependencies and lockfile. Serial execution or separate build outputs can keep the example's inputs available.

### resolved-sdk-dependencies

When upgrading the Evaluator SDK or its overrides, trace the requested revision and shared AgentBundle and Pi dependencies through the lockfile to the installed import path. Compare a Git tag's resolved commit with the intended commit. Compatible resolved dependencies can have different declared ranges, and a tag's name can differ from its manifest version.
