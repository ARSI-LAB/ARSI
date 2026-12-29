# First successful experiment

## Environment and copy

Use Node 24.22.1 or later in the 24.x line and the supplied `arsi` CLI. Start from a clean working directory. Neither an ARSI checkout nor a local Node project is required for the CLI steps. Read the [Policy](../examples/minimal/policy.ts) and [Recipe](../examples/minimal/recipe-ts.yaml) locally. To run the demo, set `SKILL_DIR` to the absolute directory containing this Skill’s `SKILL.md`. Copy the entire example into a fresh directory and review the Policy and extension before running.

```sh
mkdir -p .rsi && mkdir .rsi/skill-demo && cp -R "${SKILL_DIR:?}/examples/minimal/." .rsi/skill-demo/
arsi policy check .rsi/skill-demo/policy.ts --recipe .rsi/skill-demo/recipe-ts.yaml --plugin-dir .rsi/skill-demo/extension
arsi recipe inspect .rsi/skill-demo/recipe-ts.yaml --plugin-dir .rsi/skill-demo/extension
arsi doctor .rsi/skill-demo/recipe-ts.yaml --plugin-dir .rsi/skill-demo/extension --json
arsi run .rsi/skill-demo/recipe-ts.yaml --plugin-dir .rsi/skill-demo/extension --id skill-demo-01
arsi show skill-demo-01 --summary
arsi measurements skill-demo-01
```

CLI records live in the working directory's `.rsi/`. Use a fresh ID for each new experiment. Only the optional SDK check `node .rsi/skill-demo/run.mjs` requires an installed package resolvable from the script. It uses the YAML variant and independent storage inside the copied starter.

Doctor checks Recipe assembly and dispatches `rsi/doctor` to the handlers registered by the bound plugins. The starter's custom proposer and evaluator have no handlers, so their plugin-specific checks are `unchecked`. The report still covers registration and configuration. Review every failed or unchecked result before interpreting the report.

## Expected observations

The CLI measurements should show checkPhrase values 0 and 1. The optional `run.mjs` asserts success, two candidates with baseline/child lineage, two measurements with scores `[0,1]`, two released instances, and no duplicate measurements after resuming a succeeded experiment. The first proposal changes `plugins/instructions/prompt.md`; the second reports no-change. It uses the real `application.harness`, artifact capture, candidate commit, instance leases, measurement validation and `selector.metric`. There are zero model calls and no Docker or network requirements.

The evaluator reads `plugins/instructions/prompt.md` and checks for the exact phrase `Check the answer`. It does not launch DSH or prove that an agent follows that instruction. The complete DSH plugin passes Application verification; running a real DSH benchmark additionally requires the benchmark environment and SDK service configuration.

## Adapt one boundary at a time

- Change allowed files in Target and include them in baseline. Preserve bundle integrity.
- Change deterministic behavior in `extension/operations.mjs`, preserving its contract inputs/outputs and cleanup.
- Write the business rules in [policy.ts](typescript-policy.md), retaining a valid zero-round baseline result and the selected candidate/measurement pair.
- Replace the proposer with `proposer.agent` and configure an Agent binding for real model editing; see [advanced](advanced.md).
- Replace the demonstration evaluator with a real evaluator before making quality/performance claims; see [SDK evaluators](sdk-evaluators.md).

Do not run the model variant as part of a credential-free smoke check.
