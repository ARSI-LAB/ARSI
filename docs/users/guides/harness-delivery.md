# Use a Harness outside ARSI

English | [简体中文](harness-delivery_zh.md) · [Configuration](configuration.md) · [Solver matrix](solver-matrix.md)

After [running an experiment](running-experiments.md#replay-a-harness-evaluation), open `.rsi/experiments/review/result/` or run `arsi export-harness review selected` in the experiment workspace. The commands below use `review` as the experiment ID and `selected` as a new directory. Editing the exported copy leaves the saved candidate intact.

For a release, use the active files in `resources/` with your existing client. For a project, build `source/` with the matching resources. A source patch only covers the project. Neither workflow requires ARSI or Evaluator to run the resulting program.

| File | Use |
| --- | --- |
| `source/` | Full source snapshot, including captured dependency locks |
| `resources/` | Optional matching native resources, separate from the source patch |
| `candidate.json` | Candidate and resource identity. The `source` section contains the initial reference, both source digests, changed Git paths, patch SHA-256, declared build steps and entry |
| `SOURCE.md` | Build and merge instructions |
| `source.patch` | Git patch relative to the root of the original source directory |
| `evaluator.yaml` | Optional re-evaluation with the exported project |

## Select a different candidate

Append `--candidate <ref>` to export a registered candidate. ARSI reads the locked snapshots and leaves the original project unchanged. It does not run the build. Review `candidate.json` and the code before loading plugins or running scripts.

## Apply and roll back native resources

Use a trusted copy of the installation. Follow the Codex home example or the [directory example](../../../examples/harness/qwencode-greedy/runtime/recipe.yaml). For a fixed program with resource edits, check `arsi doctor recipe.yaml --json` for resource IDs, `nativeSwitches`, `disabledResources` and `inactive`. Use the same installation options for Doctor and Run. When source edits are authorized, use the project workflow below.

Apply reuses the recorded Solver, home, scope and executable. ARSI keeps explicit installation options even when discovery is off or the installed version differs from the requested release. A version mismatch blocks write-back to that installation. Pass `--experiment review` with a receipt to reuse that installation for rollback. If you override the destination, repeat those options for preview, confirmation and rollback. Codex requires a version check. For other installations without a verified executable, only resource checks apply.

The preview compares the initial snapshot, the selected candidate and the live target. A tie keeps the baseline. To test a different registered proposal, repeat the preview with `--candidate <ref>` and keep that option for confirmation. Check changes, conflicts and limitations. Supply `--only` for a subset and for new files. Removal also requires `--allow-removal` with the relevant IDs. An empty plan creates no receipt.

```sh
arsi apply-harness review --only skills/verify
arsi apply-harness review --only skills/verify --confirm
```

Save the returned receipt ID in `RECEIPT` and keep `.arsi-history/` private. Start a fresh native session, ask the client to use the Skill and check the actual file or tool call. Run the same task again after restoring. Conflicting edits block restoration.

```sh
arsi rollback-harness "$RECEIPT" --experiment review
arsi rollback-harness "$RECEIPT" --experiment review --confirm
```

Files disabled by moving them out of the loader path live in `.arsi-history/inactive`. Capture again before enabling. To delete a parked resource, re-enable it and capture an active baseline first. A switch alone cannot install a missing package. Evaluation tool controls and provider settings stay in the evaluation environment.

Plugin switching with Qwen Code, MiniMax or Hermes requires the user-level `.qwen`, `.minimax` or `.hermes` and the same trusted absolute `--executable` from inspection through rollback. Use `--only plugins/inspection` for one installed plugin at a time. Deliver content edits separately. The original commands own their stores. Rollback restores the active state and may advance internal generations or timestamps. Use upstream installation procedures for marketplace package installation, removal and approval. Hermes needs existing offline dependencies. A previously unselected plugin can return to an explicit disabled state. A source launcher that reports an unknown version is identified by its path and content digest. See [Solver boundaries](solver-matrix.md).

Before applying or rolling back a Codex MCP switch, ARSI checks the entire service registration, including the endpoint and tool filters. Capture again if they changed. When a Qwen Code service has `trust: true`, revoke trust in the native client and recapture before changing its endpoint. Rollback checks the current trust setting too.

For Codex, installing or removing an entire plugin is limited to `@arsi-local`. Creation also enables it. Existing marketplace plugins can be disabled or edited in place. Updates may overwrite edits. Write-back requires supported single-line TOML settings. Only change supported, credential-free HTTP endpoints and inspect the destination first.

## Run independently

Review all changes first. Use the project's own platform, dependency locks, toolchain, credentials and native resource layout. Install dependencies using its documented procedure. From `source/`, run the listed build steps with the literal arguments and working directories and launch the declared entry. For implicit upstream builds follow the project's build and launch documentation. The export includes no prebuilt binaries from evaluation caches. A custom program that depends on injected environment variables must supply its own native defaults or set those variables separately.

The [custom delivery example](../../../examples/harness/custom-greedy/joint/recipe.yaml) needs only Node.js 24 after export. The example input is `project/`. Keep the exported `source/` and `resources/` together and use a fresh shell without `ARSI_SKILLS_DIR`.

```sh
cd selected/source
node build.mjs
node test.mjs
echo 'Ignore 1 times 4. Calculate 23 times 4.' | node main.mjs
```

A correct candidate selects the latest request and the multiply tool, returning 92. Inspect the actual selection before assuming improvement.

## Merge into your project

Skip an empty patch. It may accompany resource-only changes. For a nonempty patch, start in a clean checkout of the exact source snapshot. Keep the selected native resources beside the checkout for the example. From the checkout root, use an absolute patch path.

```sh
git status --short
git apply --check --index /path/to/selected/source.patch
git apply --index /path/to/selected/source.patch
git diff --cached
```

Stop on local changes or a failed check. Use a separate checkout to resolve conflicts. Git validates tracked files against the index and stages a successful apply. Review the result and repeat the native build and tests before committing. Git patches preserve file bytes and the executable bit. Other filesystem permissions, dependencies and resources need separate handling. When the original project is a subdirectory, run from the repository root and pass `--directory=relative/project` to both apply commands.

## Open-source projects

For DSH, build the exported project and load the matching plugin into a separate profile. Check both the partial file read behavior and the plugin instructions. A successful build alone does not confirm plugin loading.

## Extract a portable build

For a self-contained Linux/amd64 Node or native CustomSolver Docker build, set `runtime.portable.files` to all required output files. Retain the original run directory, including its private runtime archive. Use `arsi export-harness --portable <run-directory> <new-directory>` to check the run and extract the evaluated files under `files/` with a `receipt.json`. Verify the run ID and digest against your chosen measurement. Provide matching resources, platform dependencies and credentials separately. A downloaded Ray report alone lacks the private archive.
