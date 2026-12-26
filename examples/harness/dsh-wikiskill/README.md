# DSH WikiSkill on Terminal-Bench 4.0

Use WikiSkill to improve a DSH plugin on separate Terminal-Bench training and validation tasks, then evaluate the selected version on independent test tasks. The baseline starts with an empty prompt and no skills.

This example uses ten distinct, explicit Terminal-Bench 4.0 task IDs: six for training, two for validation and two for final independent testing. Edit the three task ID lists in recipe.yaml to change the split. WikiSkill checks for duplicates across the lists before evaluation. Repeated rounds evaluate the same selected tasks; ten is the number of distinct tasks, not the number of task attempts.

Task IDs follow the task.name values at the [Evaluator profile's pinned source commit](https://github.com/harbor-framework/terminal-bench/tree/452bf305c6daa62fc59061d22133a7cbc7c1572e/tasks). The split is a small workflow example, not a representative random sample.

Each of three rounds evaluates the current best candidate (the incumbent) on training tasks, updates Wiki Memory from training scores and execution evidence, proposes one skill change, and gates that candidate on the same validation tasks. Ties retain the incumbent. Only the selected final candidate is evaluated on the independent test split after the final round. Memory and Reflection exclude this test step from their evidence. Runtime does not enforce task-ID-based evidence restrictions. This is a small workflow example, not a representative benchmark estimate.

The Target permits changes only to skill Markdown. The plugin's base instructions, loader and metadata remain protected. Agent and Memory use the WikiSkill Policy defaults. The Recipe supplies the benchmark-dependent evaluator binding. The success-rate metric selector is a WikiSkill Policy default; override its Recipe binding only when a different selection rule is needed. Memory runs after the serial training step. The Proposer suggests skill changes. Reflection selects all of its configured local resources with `proposer: '*'`. The example inherits the Policy's Proposer prompt. Any local skills or subagent prompts added to the binding are also editable. Both configurations exclude the validation baseline, validation evaluation, and test evaluation.

Prepare Node 24, project dependencies, DSH/Harness, a working Docker Engine and access to the task archive/images. The official Terminal-Bench 4.0 images use linux/amd64; ARM64 hosts need working emulation. The selected task metadata request up to 8 CPUs and 8 GiB RAM per task; configure the Docker VM accordingly. Set the following variables in the shell that will launch the experiment. Pass all three as strings and keep the key out of the repository.

- `MODEL_NAME` identifies the model served by the endpoint.
- `MODEL_ENDPOINT` specifies the service's API base URL.
- `MODEL_API_KEY` supplies the credential for that service.

During evaluation, Harness provisions the candidate for each task. The Recipe allows 3,600 seconds per evaluator task and 48 hours for the experiment. Pi uses a 30-minute request timeout and 60-minute execution timeout. Output-token ceilings are omitted, while native task limits may stop a task earlier. There are eight evaluation runs (baseline, training/validation for three rounds, final test), executing 28 task attempts before infrastructure retries.

From the repository root:

```bash
arsi doctor examples/harness/dsh-wikiskill/recipe.yaml
arsi run examples/harness/dsh-wikiskill/recipe.yaml
```

Inspect `.rsi/` for call receipts, checkpoints, candidates, measurements and Wiki Memory artifacts. Runtime data are ignored by Git. Creating/validating this Recipe does not execute the ten-task experiment.

## Export a native plugin

The Recipe evaluates DSH 0.2.2-rc.1 with a native `plugins/terminal-base` directory under the default resource root. Find the selected result under `.rsi/experiments/<experiment-id>/result/`. Use a registered candidate reference to export a particular proposal.

```sh
arsi export-harness <experiment-id> ./selected --candidate <candidate-ref>
```

Review `selected/resources/plugins/terminal-base` before installing it in an isolated DSH profile. Keep the existing DSH installation. For an independent evaluation keep the exported `evaluator.yaml` beside `resources/` and supply the same service and benchmark settings.

## Verify the plugin in a disposable profile

On Linux or WSL with Node 24, installed ARSI dependencies, pnpm and the official DSH 0.2.2-rc.1 CLI, run this command at the repository root.

```sh
ARSI_TEST_DSH_CLI=/absolute/path/to/dsh node --import tsx --test tests/integration/dsh-native.test.mjs
```

Without this variable the test skips. Evaluator may need its runtime cache or access to the package registry for the pinned DSH release. The standalone CLI uses a fresh home and installs only a local copy of this example's plugin. A loopback HTTP service observes the policy in system messages and returns a unique receipt for each direct invocation. The test checks disabling, enabling and restoring the plugin, runs one controlled proposal through ARSI on a single local GPQA-format question, replays the exported YAML after moving the input, then checks native application and byte-exact rollback. This exercises the plugin at the protocol boundary. The controlled replies do not measure model quality or the Terminal-Bench score.
