# Native and evaluator diagnostics

### codex-doctor-proposal-working-directory

When the native diagnostic or proposal launcher changes, compare the effective child working directories and the project config each resolves. Check the isolated proposal directory even if the host launched Doctor from the repository root. An explicit config path or shared launcher that demonstrably selects the same project configuration satisfies the check. Sources note-080, note-093, note-105.

### doctor-native-probe-coverage

When mapping a native report, preserve each probe's result. Check applicable network children before accepting a passing summary and map SDK `not-checked` to unchecked. A successful native Codex health check may leave model visibility unchecked. A Pi visibility pass requires HTTP 200 and a valid model list containing the configured model from Pi's own endpoint and credential context. A separate disk check can be unchecked alongside a passing network report. Sources note-077, note-095, note-112.

### evaluator-network-config-launch-directory

For SDK configuration handoff, trace an explicit relative network path from the CLI launch directory through any temporary child working directory. Check network and proxy settings in the evaluator's execution context. A deterministic fixture should supply its own config. A live diagnostic can correctly report malformed user configuration, and an absolute path needs no rebasing. Sources note-064, note-068, note-077, note-093.

### evaluator-doctor-sdk-side-effects

On SDK diagnostic delegation or changes to its documented guarantees, trace the pinned entry point through temporary downloads, image pulls and builds, cache updates and default network file creation. Check both language guides against the mode actually invoked. Full mode can permit image-cache changes while protecting experiment inputs. Static mode can make a narrower read-only guarantee. Sources note-080, note-093, note-095, note-112.

### doctor-disk-capacity-partial-results

When an RSI-owned disk preflight estimates capacity, resolve daemon-side backing filesystems, including linked Docker paths and any separate content store. Estimate derived-image build demand independently of task-image cache presence. Under a no-fetch contract, a cached helper that can fetch layers on startup is insufficient for a container-based probe. Preserve completed readings on later failure. Report a proven shortfall or explicit ENOSPC, and leave unresolved capacity unchecked. A metadata-only probe can still run. Sources note-064, note-068, note-081.
