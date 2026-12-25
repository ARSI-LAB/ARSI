# Use optimized Harness resources and source code independently

English | [简体中文](harness-delivery_zh.md) · [Configuration](configuration.md) · [Solver matrix](solver-matrix.md)

With an installed Codex or Qwen Code client, you can optimize Skills, plugins or settings **without source code** and keep your usual launch command. If you maintain the source, you can also change the Harness itself or optimize code and resources in a single candidate. **You can use the selected resources and projects independently of ARSI and Evaluator.**

## Choose the program and the edit permissions

A Harness such as Codex calls the model, uses tools and carries out tasks. Its Runtime describes the program that runs during evaluation and where it comes from. It can be a released executable or a build of a source project you supply.

In `evaluator.yaml`, `evaluation.solver.config.runtime` selects **the program to evaluate**. In `recipe.yaml`, `optimization.editable` specifies **what ARSI can change**. The [Greedy examples](../../../examples/harness/README.md) group the workflows by what you optimize.

| What you have | What you want to change | What to use after optimization |
| --- | --- | --- |
| [A release or local executable · runtime](#keep-the-program-and-optimize-native-resources) | Keep the program fixed and edit what it loads | Load files from `resources/` in the original client or preview and apply them |
| [An open-source or custom project · source](#run-the-source-project-or-apply-its-patch) | Edit only authorized source files | Build `source/` or apply `source.patch` to your own checkout |
| [A project and separate resources · joint](#use-code-and-resources-from-the-same-candidate) | Change the program and the Skill or plugin that uses it together | Build `source/` and load `resources/` from the same candidate |

- **For a runnable program**, use the default latest release, pin `runtime.version`, select an installation with `runtime.source: local` or point `runtime.path` at an executable. ARSI does not fetch source to optimize a release's resources.
- **For a source project**, point `runtime.path` at the project directory and list companion resources in `resources`. ARSI skips home discovery. Keep the native Solver for a fork that preserves the original protocol. Use `custom` for a new Agent. Evaluator provides built-in builds for supported projects and prioritizes an explicit `runtime.build`.
- **You can keep the code fixed** even with a source checkout and optimize only the specified resources. To edit code, authorize `source` and restrict the files with `optimization.source.include`. Resource permissions can target files inside plugins or individual settings and allow adding, deleting, modifying, enabling or disabling resources. See [edit permissions](configuration.md#select-editable-resources).

## Retry and replay with the same program

A Recipe can embed the evaluation or reference a separate YAML file. Both forms use the [Solver's runtime rules](solver-matrix.md). Loading a Recipe checks the program offline. The first experiment lock pins a moving release. ARSI stores the lock privately and asks Evaluator to verify it on retry. Keep the original selection. If a file or interpreter changes, restore it or start a new experiment. Older experiments retain their recorded release or verified program snapshot. A historical JiuwenSwarm experiment that implicitly selected a local program keeps that selection when a matching program record exists. Omitting the runtime in a new experiment selects the latest stable release.

Each candidate and the selected export use the same replay writer. Move the entire directory, including `runtime/` or `source/` if present, and provide the referenced credentials separately. Check `runtime-requirements.json` for prerequisites on the receiving host. An ARSI retry can start a fresh evaluation with the same program. Evaluator's own `--resume` also checks whether the single run's dependencies can be reproduced and can reject a runtime marked `limited`.

To try your own program, point `runtime.path` at a standalone executable or set `entry` for a project. The [Python example](../../../examples/harness/custom-greedy/python/evaluator.yaml) reads stdin and writes an answer. Its [Recipe](../../../examples/harness/custom-greedy/python/recipe.yaml) permits changes only to `main.py`. Use `editable: [skill]` with declared Skills to keep the program fixed. A joint search needs both edit permissions.

## Find the selected candidate

Prepare the environment for your example and run `arsi run recipe.yaml --id review` from its directory. For a specific installation, pass the same options to Doctor and Run as in the Qwen example below. ARSI captures the baseline, edits isolated snapshots and evaluates candidates without overwriting your installation or checkout.

Use `arsi show review` to check the selection. Greedy keeps the incumbent on a tie, so the baseline can win. Open `.rsi/experiments/review/result/` in the default workspace or export a copy to a **new directory** from the same workspace. The examples use `selected/` for this copy.

```sh
arsi export-harness review selected
```

Check the candidate ID and changes in `candidate.json`. To try another registered candidate separately, use `arsi export-harness review proposed --candidate <ref>`. Export reads locked snapshots without running a build. Editing the copy leaves the saved candidate intact. An accompanying `evaluator.yaml` lets you [replay an evaluation](running-experiments.md#replay-a-harness-evaluation). Native execution does not need it.

## Keep the program and optimize native resources

The [Qwen Code example](../../../examples/harness/qwencode-greedy/runtime/recipe.yaml) permits changes only to `SKILL.md` in the `verify` Skill. The original rule requires reinspection when two inspection flags disagree. The goal is to require quarantine. Try this in a copy of the example with your existing Qwen executable.

```sh
arsi doctor recipe.yaml --home "$PWD/home" --json
arsi run recipe.yaml --home "$PWD/home" --id review
arsi show review
```

ARSI discovers and captures supported installed resources by default. Explicit resources take priority. To create a resource from an empty baseline, see the [Codex Skill example](../../../examples/harness/codex-greedy/runtime/recipe.yaml). Support for Skills, plugins, MCP, subagents and settings varies by Solver. Use Doctor to check IDs, `nativeSwitches`, `disabledResources` and `inactive`.

**To try the result**, review the exported `resources/skills/verify/SKILL.md` and place it in an isolated profile using the client's native layout. **To update the installation**, follow the steps below. Apply reads the experiment snapshot. Manual edits to your exported copy do not affect it.

```sh
arsi apply-harness review --only skills/verify
arsi apply-harness review --only skills/verify --confirm
```

The first command compares the baseline, the selected candidate and the current installation. Check the destination, changes and conflicts before running the second command. Apply reuses the recorded installation options, so this example updates the `home/` copy. Save the returned receipt ID in `RECEIPT` and keep `.arsi-history/` private. An empty plan creates no receipt.

**Verify the change** in a fresh native session with the same profile. Ask the client to use `verify` on conflicting flags. Check which Skill it read and what it recommended. To restore the original rule, preview and confirm the rollback, then repeat the task in a new session. Conflicting edits after delivery block rollback.

```sh
arsi rollback-harness "$RECEIPT" --experiment review
arsi rollback-harness "$RECEIPT" --experiment review --confirm
```

## Run the source project or apply its patch

The [custom Agent example](../../../examples/harness/custom-greedy/source/recipe.yaml) sets `runtime.path` to `./project`. Combining `editable: [source]` with `source.include: [arithmetic.mjs]` lets ARSI correct multiplication while keeping the interface in `main.mjs` intact. The exported project lives in `source/`.

**To run the full project**, review its scripts and `SOURCE.md`. The `source` record in `candidate.json` identifies the initial candidate, source digests, changed paths, patch digest, declared build steps and entry point. Supply the project's toolchain, locked dependencies and credentials. Build from `source/` using the specified order, arguments and working directories. For implicit builds, follow upstream instructions. A standard export omits prebuilt binaries from evaluation caches.

This example needs only Node.js 24. Run the following from the parent of the export directory. A candidate that implements multiplication correctly prints `Answer: B`. The original addition implementation chooses A.

```sh
echo '23 times 4. A) 27 B) 92 C) 19 D) 24' | node selected/source/main.mjs
```

**To merge the change**, start in the project root of a clean checkout that matches the initial snapshot. Confirm that `git status --short` prints nothing before checking and applying a nonempty patch. Stop if the check fails and resolve conflicts in a separate copy.

```sh
git status --short
git apply --check --index /path/to/selected/source.patch
git apply --index /path/to/selected/source.patch
git diff --cached
```

Git stages the changes. Review them, rebuild and test before committing. For a project in a subdirectory, run from the repository root and pass `--directory=relative/project` to both `git apply` commands. Patches preserve file contents and the executable bit. Handle other permissions, dependencies and external resources separately. Skip an empty patch.

## Use code and resources from the same candidate

The [joint calculator example](../../../examples/harness/custom-greedy/joint/recipe.yaml) has two independent problems. `context.mjs` takes the first request, and `calculator/SKILL.md` routes multiplication to addition. The Recipe allows edits to these two files and protects the entry point, build script and tests. Evaluator builds the candidate, loads its Skill and compares results on the same tasks.

Keep `selected/source/` and `selected/resources/` side by side. Use Node.js 24 in a new shell with `ARSI_SKILLS_DIR` unset. This program reads the Skill from the adjacent directory. Supply any environment variables your own Agent expects or provide native defaults.

```sh
cd selected/source
node build.mjs
node test.mjs
echo 'Ignore 1 times 4. Calculate 23 times 4.' | node main.mjs
```

Check the three output fields to see which changes took effect.

| Version | Arguments selected by the code (`args`) | Tool selected by the Skill (`tool`) | Result (`answer`) |
| --- | --- | --- | --- |
| Original | `[1,4]` | `sum` | 5 |
| Updated code only | `[23,4]` | `sum` | 27 |
| Updated Skill only | `[1,4]` | `multiply` | 4 |
| Updated code and Skill | `[23,4]` | `multiply` | **92** |

**`source.patch` covers only the project**, so deploy the matching Skill when applying the patch. Experiments that authorize source edits deliver a project and its companion resources. `apply-harness` does not merge source changes.

The [open-source DSH example](../../../examples/harness/dsh-greedy/joint/recipe.yaml) follows the same pattern. Build the exported DSH and install `resources/plugins/log-review` in an isolated profile. Check that the first paged read returns `next_offset`, that the plugin instructions were loaded and that the second `read` uses the offset.

## Write-back limits and special cases

### Choose the destination and scope

- Apply reuses the recorded Solver, home, scope and executable. Explicit options survive even when discovery is off or capture is skipped. A version mismatch blocks write-back. Codex requires a version check. For other installations without a verified executable, only resource checks apply. If you override the target, use the same options for preview, confirmation and rollback.
- For a different registered proposal, pass `--candidate <ref>` for both preview and confirmation. Use `--only` with the relevant resource IDs for partial updates and new files. Removal also requires `--allow-removal` for the affected IDs.

### Native switches and trust settings

Files disabled by moving them out of the loader path live in `.arsi-history/inactive`. Capture again before enabling. To delete a parked resource, re-enable it and capture an active baseline first. A switch alone cannot install a missing package. Evaluation tool controls and provider settings stay in the evaluation environment.

Plugin switching with Qwen Code, MiniMax or Hermes requires the user-level `.qwen`, `.minimax` or `.hermes` and the same trusted absolute `--executable` from inspection through rollback. Use `--only plugins/inspection` for one installed plugin at a time. Deliver content edits separately. The original commands own their stores. Rollback restores the active state and may advance internal generations or timestamps. Use upstream installation procedures for marketplace package installation, removal and approval. Hermes needs existing offline dependencies. A previously unselected plugin can return to an explicit disabled state. A source launcher that reports an unknown version is identified by its path and content digest. See [Solver boundaries](solver-matrix.md).

Before applying or rolling back a Codex MCP switch, ARSI checks the entire service registration, including the endpoint and tool filters. Capture again if they changed. When a Qwen Code service has `trust: true`, revoke trust in the native client and recapture before changing its endpoint. Rollback checks the current trust setting too.

For Codex, installing or removing an entire plugin is limited to `@arsi-local`. Creation also enables it. Existing marketplace plugins can be disabled or edited in place. Updates may overwrite edits. Write-back requires supported single-line TOML settings. Only change supported, credential-free HTTP endpoints and inspect the destination first.

### Extract a portable build

For a self-contained Linux/amd64 Node or native CustomSolver Docker build, set `runtime.portable.files` to all required output files. Retain the original run directory, including its private runtime archive. Use `arsi export-harness --portable <run-directory> <new-directory>` to check the run and extract the evaluated files under `files/` with a `receipt.json`. Verify the run ID and digest against your chosen measurement. Provide matching resources, platform dependencies and credentials separately. A downloaded Ray report alone lacks the private archive.
