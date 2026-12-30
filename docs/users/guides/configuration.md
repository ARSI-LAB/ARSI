# Configure an experiment

English | [简体中文](configuration_zh.md) · [Getting started](../getting-started.md)

## Optimize a release or a source checkout

Use [Codex with a Skill](../../../examples/harness/codex-greedy/runtime/recipe.yaml) to start. Set the task, model, Solver, `runtime`, `capabilities` and `resources` in `evaluator.yaml`. Reference it from `recipe.yaml` and choose the algorithm, worker, iterations and edit permissions. Check the [Solver matrix](solver-matrix.md) before choosing a resource format.

When you omit `environment`, Evaluator applies the benchmark profile during inspection, locking and execution. For example, GPQA and TerminalBench default to Docker. Set `environment: local` when using a local-only installation on a benchmark that supports it.

For a managed release, omit `evaluation.solver.config.runtime` or set `runtime.version: latest`. Evaluator resolves the release when ARSI first locks the experiment. Subsequent rounds and retries reuse the pinned version. To choose a specific release, set `runtime.version` explicitly. If the lookup fails, retry with the same experiment ID and `--resume`.

- Use `runtime.source: local` for a supported installation or `runtime.path` for an executable or project. Include the full project if the program needs companion files.
- ARSI snapshots supported user resources, including read-only evaluation inputs. Use trusted installations because plugins can execute code. A pinned release skips a known mismatched local installation. With no resources the run starts from an empty tree or packaged defaults.
- Set `optimization.discovery: false` in a short Recipe for a clean start. Explicit baselines, artifacts and Evaluator `resources` take precedence. Source projects use only supplied paths. Editing code also requires a source grant and `source.include`. Resume reuses the locked automatic snapshot.
- Override an installation with the same `--home`, `--scope` and `--executable` on Doctor and Run. DSH uses the headless profile by default. Pass another profile directory directly. Custom has no conventional home. Supply resource paths or select its installation explicitly.

Keep official installations on their release path, with no automatic source checkout. Use `runtime.path` for a supplied tree and keep the native Solver when its protocol still matches. Evaluator detects supported standard workspaces. A supplied `runtime.build` takes precedence. CLI adapters can use `runtime.entry` for a changed layout. Python and SDK adapters retain their native layout. Use `custom` for a new Agent protocol.

The [custom program example](../../../examples/harness/custom-greedy/source/recipe.yaml) uses `name: custom` and `runtime.path` without an Evaluator plugin. Use `runtime.entry` for a directory and optional `runtime.build` steps for compilation. The program receives prompts on stdin and prints an answer on stdout by default. `invocation.args: ["--task", "{task}"]` passes one argument instead. Programs can read skills under `ARSI_SKILLS_DIR`.

Use `algorithm: greedy` in a short recipe. Its built-in Policy, `policy.greedy`, compares each proposal with the current best on the same tasks. The default metric is `successRate`. A tie keeps the incumbent. Choose what may change with `optimization.editable`.

Greedy shorthand accepts the same top-level `memory` setting as a full Recipe. [Memory](memory.md) defaults to on for workers with tools and off for text-only Pi. Set `memory: false` to disable recording, queries and final Dreaming.

| Editable selection | Allowed edits                                                                                                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[skill]`          | Create or update a Skill Markdown file. A supplied project stays fixed.                                                                                                 |
| `[source]`         | Edit only files matching `optimization.source.include` in a supplied project.                                                                                           |
| `[source, skill]`  | Edit both within one candidate, as in the configuration below.                                                                                                          |
| Named resources    | Select individual files, fields and operations. Add `source: true` and a source scope for [joint optimization](../../../examples/harness/dsh-greedy/joint/recipe.yaml). |

```yaml
algorithm: greedy
evaluation: ./evaluator.yaml
iterations: 1
worker: agent.codex
optimization:
  editable: [source, skill]
  source:
    include: ['src/**/*.ts']
    protected: ['src/auth/**']
    changes: [modify]
```

When source edits are allowed, the Portable artifact digest can vary by candidate. The build recipe and target platform remain fixed for comparison. Resource-only optimization also requires an unchanged runtime artifact.

The [calculator](../../../examples/harness/custom-greedy/joint/recipe.yaml) edits a module in `project/` and a Skill in `resources/` together. Limit edits to the intended modules. Protect tests, dependency locks and access controls. Remove credentials and private files before capture.

A full Recipe also supports an existing Policy such as [WikiSkill](../../../examples/harness/dsh-wikiskill/recipe.yaml). With a standard Evaluator binding, omit `application.config.harness` and the default `root: resources`. Gym still needs a Harness name. Use `root: source` for a source-only tree or `root: project` for a source tree with separate resources. `plugins/` is a directory inside the native resources. Put edits under the Target and keep the plugin manifest protected unless you intend to change it.

In a full Recipe, the Target determines whether a project can change source code. When the Evaluator supplies a source directory through `runtime.path`, omit `application.config.baseline`. With `root: project`, you can still supply `application.config.resources`. An empty resource directory contributes no files to a merge. With a resource or project baseline, ARSI combines its resources with files explicitly selected in the Evaluator binding before capturing the first candidate. Duplicate resource IDs stop the run, even if the files differ. Remove the duplicate from one input. Adding a resource does not extend the Target. For a source-only baseline, the binding's resources remain fixed. Greedy uses the same explicit `unitIds` for preflight and evaluation.

[Gym](../../../examples/harness/dsh-gym-gaia/README.md) manages its runtime and accepts DSH plugins only. Its temporary transport manifest stays out of exports.

The [SWE-bench Pro example](../../../examples/harness/README.md#swe-bench-pro) runs one Ansible task in Docker with a Codex release and a Pi worker.

## Select editable resources

Use literal names from the snapshot. The [plugin example](../../../examples/harness/codex-greedy/runtime/plugin/recipe.yaml) selects one Skill inside one plugin. Unselected paths stay protected.

Use the following scope with a Codex capture that already has these resources and explicit `enabled` settings. The worker can change one plugin file, disable the plugin, enable the MCP server and adjust one setting. It cannot change the MCP address or re-enable the plugin.

```yaml
optimization:
  editable:
    plugins:
      - name: arithmetic
        include: [skills/check-product/SKILL.md]
        operations: [modify, disable]
    mcpServers:
      - name: proof
        operations: [enable]
    nativeConfig:
      fields:
        /agents/max_threads: { type: integer, min: 1, max: 3 }
```

- `create`, `modify` and `delete` act on individual files. Limit plugin internals with literal `include` paths. Whole-directory grants also cover the Solver's recognized hidden manifests. `protected` always wins. Each round checks the parent and the original baseline, so deleting then recreating a file cannot bypass a missing `modify` grant.
- `enable` and `disable` grant one direction each. Codex uses unambiguous captured TOML registrations for plugins and MCP. Other Harnesses use `activation.json` for named candidate resources. Every round checks the affected IDs and directions. A switch grants no content permissions. With explicit operations, select `nativeConfig.fields` instead of granting the whole settings file.

Use `plugins: [arithmetic]` for the full package. An `include` list selects existing literal paths inside the package. By default, files allow modification and directories allow creation and modification below them. Unselected paths, including plugin manifests, hooks and executable files, stay fixed. Relative paths cannot contain wildcards, links or traversal. Duplicate or overlapping selections are rejected. Whole-plugin access can change code that runs with the solver’s permissions.

For a whole resource, grant `operations: [delete]` without `include` and remove the matching registration with the last file. To create a missing resource, grant `create` by name.

To create a local Skill and plugin from an empty baseline, select `worker: agent.pi` and grant access by name.

```yaml
optimization:
  discovery: false
  editable:
    skills: [{ name: verification, operations: [create, modify] }]
    plugins: [{ name: engineering, operations: [create, modify] }]
```

To retire the [Qwen Code verify Skill](../../../examples/harness/qwencode-greedy/runtime/recipe.yaml), change the goal to disabling the Skill and replace `optimization.editable.skills` with `[{ name: verify, operations: [disable] }]`. Omit the file-level `include` to preserve the original content.

The multi-file preset defaults to 8 changed files and 256 KiB per step. The single-skill preset defaults to 1 file and 64 KiB. Use positive integer budgets. Source code defaults to modification. Restrict actions with `changes` on a named resource or `optimization.source.changes`. Grant `delete` explicitly. Inspect the diff even after the automated checks.

Choose either `resources.activation` in the evaluation file or a directory containing `activation.json` to specify initial state. Entries default to enabled. For example, a candidate can contain `{"skills/verify":false,"plugins/inspection":true}`. Use canonical IDs such as `extensions/review` on Pi. A plugin switch covers its whole package. `include` limits content edits. Evaluation, replay and standalone export include only active files. If all are disabled an export can have no runnable resources. Review the operations in `candidate.json`.

### Limit configuration fields

Use slash-separated paths to existing scalar fields in TOML, JSON or YAML. Dots inside names stay literal. Types are `boolean`, `integer`, `number` and `string`. Use `values` to restrict the allowed set. Numeric rules also accept `min` and `max`. A named `mcpServers` entry may carry `fields` for its JSON file. Other parsed values must stay unchanged. The Solver still validates the result. Use whole-file access only if you trust edits to all settings.

For a named directory such as a plugin or subagent, use `include` with `fields` to select one existing configuration file for modification only. For string lists, `type: array` requires explicit complete alternatives. This example lets the proposer edit reviewer instructions and choose between two MCP tool sets. No other combination or empty list is authorized here.

```yaml
optimization:
  editable:
    subagents:
      - name: reviewer
        include: [agent.toml]
        fields:
          /developer_instructions: { type: string }
    nativeConfig:
      fields:
        /mcp_servers/proof/enabled_tools:
          type: array
          values: [[verify_receipt], [verify_receipt, optional_audit]]
```

Use `mcp/<name>.json` for an editable MCP descriptor. Other servers stay fixed. For DSH select supported fields of `cordis.patch.yml` with `nativeConfig.fields`.

### Authorship and research

The initial Evaluator YAML can declare local files or explicit HTTPS Git entries. For example, set `resources.skills` to `[{ git: https://github.com/your-org/your-repo.git, ref: v1.0, path: skills/product }]`. The Evaluator SDK checks out this input and ARSI captures the files and resolved commit in the experiment. Use a commit SHA for repeatable launches. Candidate edits operate on the captured files. They cannot add Git sources to the Evaluator template. Creating a Skill or plugin authors local content.

Explicit operations, the test source strategy and optional research use a text-only `agent.pi` worker within `policy.greedy`. The target Solver can differ. The worker receives bounded editable text, the goal and summary feedback. It has no shell, filesystem tools or delegated agents. The Application validates every full-file replacement against scope and budgets. It compares the candidate with the original tree. New files are marked `arsi-authored` on this path. Changed and deleted originals are `user-provided`. A creation through an unclassified editor is `candidate-created`. Read `resourceChanges` in the exported `candidate.json`. The preview also lists actual installation changes.

Search is off by default. To request public ideas, place `research: { endpoint: "https://search.example.org/find", query: "inspection checklist design" }` under `optimization`, replacing the endpoint with a trusted HTTPS service. Only the explicit query is sent as `q`. The service must return JSON with `results[].snippet`. The reader rejects redirects, attachments and responses over 64 KiB. At most five 600-character snippets reach the worker. Links are never followed. Review generated code before use. The worker restriction does not sandbox the Harness, upstream package installation, user build commands or trusted custom recipes.

## Recipe fields and binding overrides

The following table lists the top-level Recipe fields. For a complete Recipe example, see [Getting started](../getting-started.md#2-write-the-recipe-and-choose-a-built-in-policy).

| Field                | Required                                | Responsibility                                                                       | How to fill it                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`      | Yes                                     | Specify the Recipe format version.                                                   | Specify the Recipe protocol version identifier, for example `rsi.recipe/v1` (currently the only supported version).                                                                                                                                                                                                                                                                |
| `id`                 | Yes                                     | Name this experiment configuration.                                                  | For example, `my-terminal-skills`; use the CLI's `--id` to specify the experiment ID for a particular run.                                                                                                                                                                                                                                                                         |
| `description`        | No                                      | Explain the purpose of this configuration.                                           | Write a short description.                                                                                                                                                                                                                                                                                                                                                         |
| `application`        | Yes                                     | Specify what to optimize and how it is managed.                                      | Set `plugin` to an Application ID, such as `application.harness`; fill `config` with the implementation's parameters, such as `target` and `baseline`. See [Application](built-in-components.md#application).                                                                                                                                                                      |
| `policy`             | Yes                                     | Select a Strategy and provide settings.                                              | Use a registered `id` or a directory `path` relative to the Recipe. Supply `config` and `input` as needed.                                                                                                                                                                                                                                                                         |
| `policyExecution`    | Required for a local path or Reflection | Authorize [TypeScript Policy](writing-policies.md) execution in the Runtime process. | Set `{ trust: strategy }` only for trusted Strategies and their future revisions.                                                                                                                                                                                                                                                                                                  |
| `permissions`        | No                                      | Limit managed dependency installation.                                               | `dependencies` defaults to `locked`. Explicitly enable `registry` or `unrestricted` when needed.                                                                                                                                                                                                                                                                                   |
| `bindings`           | No                                      | Configure business plugins.                                                          | For each existing binding name, provide `plugin` and/or `config`.                                                                                                                                                                                                                                                                                                                  |
| `delivery`           | No                                      | Require a measured final candidate.                                                  | Use output JSON pointers, e.g. `{ candidateRef: /candidateRef, measurementRef: /measurementRef }`. Add `baselineMeasurementRef` to require a complete, successful measurement of the initial candidate with the same nonempty `comparisonKey`. With standard pointers or no `delivery`, ARSI checks the baseline when a TS Policy returns all three nonempty top-level references. |
| `budget`             | No                                      | Limit experiment calls, execution time, and other resources.                         | For example, `evaluationRuns: 20` or `elapsedWallMs: 21600000`; see [Limits and budgets](#limits-and-budgets) for the fields.                                                                                                                                                                                                                                                      |
| `memory`             | No                                      | Control Session recording, queries and Dreaming.                                     | Omit to inherit Policy settings. Use `false` to disable, `true` to enable or `{ configFile: ./memory.yaml }` to replace the settings. See [Memory](memory.md).                                                                                                                                                                                                                     |
| `watchdog`           | No                                      | Handle experiment failures automatically.                                            | Defaults to `basic`. Set `false` to turn it off or `{ mode: repair }` to let the Agent adjust this run’s settings. See the [Watchdog guide](watchdog.md).                                                                                                                                                                                                                          |
| `reflection`         | No                                      | Allow [Reflection](reflection.md) to improve the Strategy.                           | Off by default. Use `true` or `{ configFile: ./reflection.yaml }` and explicitly authorize execution.                                                                                                                                                                                                                                                                              |
| `evaluationProtocol` | No                                      | Configure independent acceptance.                                                    | Specify the locked evaluator, task splits, scoring, coverage and optional schedule and feedback.                                                                                                                                                                                                                                                                                   |

This Recipe fragment selects a local directory. Inspect its sources and dependencies first. Trust covers module initialization, checking, testing, execution, migration and any revisions generated by Reflection. An older Recipe with `reflection: true` alone does not authorize execution.

```yaml
policy:
  path: ./search
  include: [../shared-search]
  exclude: [scratch]
policyExecution: { trust: strategy }
permissions: { dependencies: locked }
```

Only `policy.ts` is required. Declare metadata, Schemas and defaults in `definePolicy`. Use `bindings.ts` for business plugins. Use `include` to add shared files or directories and `exclude` for path patterns. The loader ignores `.gitignore` and skips version control data, installed packages, build output and common credential files. Keep experiment data and credentials outside the directory and reference secrets via environment variables. Symbolic links are rejected.

Recipe overrides are applied once to the initial revision. Plain objects merge recursively. Arrays, scalars and `null` replace previous values. Switching plugins drops the old configuration. Resource paths are relative to their declarations. With shared directories, `strategy.layout.json` locates the entry point.

The Runtime writes the full effective settings to `config.json` beside `policy.ts`. Its `policy` field holds the Policy configuration. Each entry under `bindings` contains a `plugin` and a `config` object. Use `local.<id>` for a local implementation, or the registered plugin ID. When editing an exported Strategy or a Reflection draft, update `config.json` directly. A removed setting stays absent. TypeScript and Schema defaults only initialize new Strategies. Changing an implementation requires updating the binding and its configuration together. Keep all local resources in the exported tree.

Declare npm imports in the Strategy’s own `package.json`. Built-in Node modules and `arsi/policy` need no declaration. The default `locked` mode installs from a frozen `pnpm-lock.yaml`. Revisions can reformat `package.json` and edit metadata such as the description and license. Dependency declarations, sources, resolution settings, scripts and the lockfile must stay unchanged. Choose `registry` to update dependencies from configured registries. Choose `unrestricted` to allow additional sources and lifecycle scripts. Installation is separate for each revision. These settings do not restrict native Node.js file, network or subprocess access.

### Independent acceptance

Omit `evaluationProtocol` to disable acceptance. When configured, Runtime checks the candidate selected by the Policy at completion. The following example assumes the host has registered `grader.reference`. Use disjoint splits and give business evaluators public tasks. Business calls cannot request the validation or test tasks reserved for acceptance.

```yaml
evaluationProtocol:
  evaluator: { plugin: grader.reference, config: {} }
  dataset: { id: review, version: '1' }
  splits:
    train: [public-1]
    validation: [held-out-1, held-out-2]
    test: [final-1]
  scoring: { rule: mean, metric: score, range: [0, 1] }
  coverage: { repeats: 1, missing: block }
  schedule: { every: 5 }
  feedback: [score]
```

Use `schedule: final` for a single check at completion. The example also validates every fifth distinct published candidate, counting the initial one. Final acceptance reuses verified validation results for the same candidate. Only the final check uses the test split. Runtime locks the grader, configuration and scoring resources, and verifies each assignment and item score. For local files and directories declared by the grader’s Schema or `evaluationResources`, Runtime saves a separate copy with the experiment. Grading checks the copy before and after each call. Resume can restore missing copies without reading the original files and rejects modified copies. The original protocol digest stays the same. Missing scores or mismatched evidence fail the assessment while preserving the business selection and measurement references.

Strategy receives no acceptance feedback by default. Grant access to `score`, `candidateRef` or both in `feedback`. Call `await ctx.facts.list('acceptance')` for authorized, successful validation results. Test scores, hidden tasks and raw grading artifacts stay private.

## Agent and environment variables

Configure the optimization Agent and the evaluated system's Evaluator separately. Choose Pi to configure the Agent model in the Recipe, or use an installed CLI such as Codex, Claude Code, DSH, OpenCode or TRAE CLI.

Watchdog uses the Policy’s sole Agent by default. With zero or multiple Agents, it uses `agent.pi`. To choose one yourself, set `watchdog.agentRef` to its binding name in the Policy.

### Environment variables

RSI does not automatically load `.env` files. Export variables in the process that launches the CLI. Native Agent CLIs may additionally load their own configuration or environment files according to their own rules.

- **Model environment variables depend on the selected components and their configuration; the framework has no single set of required model environment variables.**

### Evaluator

When installing ARSI from source, check `pnpm store path`. If it points inside `node_modules`, set `PNPM_CONFIG_STORE_DIR` to a directory outside `node_modules` before running `pnpm install --frozen-lockfile`. Otherwise, the Evaluator SDK's generated type declarations can import temporary source files and break the ARSI build.

Evaluator plugins use the installed Evaluator SDK's configuration types and parser. RSI binds the candidate, selected tasks, and per-call output directory, then writes the SDK-parsed configuration before charging the evaluation budget. Use environment references for credentials. The SDK applies defaults and validates benchmark-specific options when evaluation starts. An error at that stage consumes one `evaluationRuns` charge.

When `application.harness` uses `evaluator.agentbench`, ARSI checks the Evaluator configuration before saving recovery settings or exporting a replay. Reference an API key as `${MODEL_API_KEY}` or use native login if the Solver supports it. Watchdog cannot override these credential variables during recovery. The Policy, optimization Agent and other plugins validate their own settings.

`evaluator.agentbench` uses `services` to configure the model services used by the evaluated Agent in benchmark tasks, separately from the optimization flow's `agent` binding. This example uses TerminalBench 4.0:

```yaml
# Recipe excerpt
bindings:
  evaluator:
    plugin: evaluator.agentbench
    config:
      protocol: harness
      services:
        default:
          model: ${EVALUATOR_MODEL_NAME}
          base_url: ${MODEL_ENDPOINT}
          api_key: ${MODEL_API_KEY}
      evaluation:
        solver:
          name: dsh
          config: { runtime: { version: 0.2.2-rc.1 } }
      benchmark:
        name: terminalbench
        version: '4.0'
```

The `model`, `base_url`, and `api_key` fields in `services.default` specify the model name, service endpoint, and credential environment-variable reference.

The AgentBench Binding preserves fixed evaluation conditions and binds complete candidate trees at `evaluation.solver.config.resources.path` and `evaluation.solver.config.runtime.path` when present. Each call records a [standalone replay](running-experiments.md#replay-a-harness-evaluation) with the selected task IDs. The original template stays unchanged.

When the optimizer needs the public task prompt, set `evaluation.includeTaskAnswer: true` in the Evaluator configuration so the SDK records task data. RSI publishes the public prompt as `task-input` execution evidence for later plugins; reference answers remain in private native records.

To review each question alongside its trajectory and grading feedback before proposing edits, [configure the Harness verifier](verifier.md) with a separate Agent.

InferenceBench takes the workload in `evaluation.workload`, concurrency points in `evaluation.concurrency`, and load-generator settings in `evaluation.target.load`. ARSI supplies the model, endpoint and credential reference in `evaluation.target.service` from the active Application instance. The AISBench load generator is reached over SSH. Put additional service options in `evaluation.target.service` and configure the credential reference under `application.config.credentials.apiKeyEnv`. The [grid Recipe](../../../examples/artifacts/inference/parameter-grid/recipe.yaml) shows AgentX replay at concurrency 4.

OperatorBench takes an SDK `kernel` benchmark and an RSI `task.directory`. The built-in operator search sets `task.requireReplay: true` for this evaluator. Doctor and evaluator initialization check the `task.json` replay declaration and read the adapter before any evaluation. Standalone assessments can omit this setting and the adapter. After selecting the case, RSI builds and checks the final SDK configuration before acquiring the candidate. Kernel replay runs in operator mode. Omit `services` entirely, including empty maps. Put kernel options such as `repeat`, `python`, and `profiling` under `benchmark.config`. OperatorBench includes the kernel format (`triton-ascend` or `ascendc`) in the SDK task manifest, the `evaluate` response and the measurement conditions for completed evaluations. RSI builds the manifest from the candidate and reference, binds the selected case and seed, and stores the run index and output in the call directory. A `profile` action enables profiling and disables its cache. See the [operator Recipe](../../../examples/artifacts/kernel/transpose-copy-triton/recipe.search.yaml).

In `task.json`, `contract.output` accepts one tensor contract or a nonempty array of them. For an array, return a Python tuple in the declared order from both the reference and the candidate. Each output specifies `shape`, `dtype` (`float16`, `bfloat16`, `float32` or `int8`), `contiguous` and `independent`. The SDK checks each tensor and compares integer values exactly.

Strict tensor checks require finite values by default. For a case that intentionally exercises NaN or infinity, set `nonFinite` to `"match-reference"` in its `contract`. Input preservation and output comparisons then require NaNs in the same positions and infinities in the same positions with the same signs. Finite values use the configured tolerances and integers must match exactly. Apply the same checks in `replay.py`.

Set `policy.config.caseIds` to an ordered list of unique IDs from `task.json`. Each case runs separately with its own `seed`. A case can supply a complete `contract` in place of the task default and a `group` label for profile and timing feedback. Make sure `problem.py` generates the input for each seed and `replay.py` accepts the corresponding case and seed. The proposer receives per-case timings in `context/task/case-metrics.json` for multi-case assessments. After a measured performance round, the search history keeps incumbent and candidate times and precision verdicts by group under `experience.evidence.caseGroups`. This includes rejected candidates. RSI verifies these values against the measurements before reusing the history.

Every selected case must pass precision checks. For multiple cases, `latencyMeanMs` is the geometric mean of the SDK mean times across scoring cases. Set `validationOnly: true` to exclude a case from search ranking. Keep at least one scoring case. To report `speedupVsBenchmark`, set a positive fixed reference latency in microseconds (`benchmarkUs`) on every scoring case. The ratio is the geometric mean of those references divided by the corresponding measured latencies in the same unit. `speedupVsReference` uses the SDK reference implementation. Full-call delivery uses the geometric mean of all selected case means, including validation cases.

With the NGO launcher, a compiler error located in the generated kernel source fails the candidate check and provides the diagnostic to the repair step. Toolchain and device failures still stop evaluation. Keep the same evaluator build throughout a search. If the build changes, start a new experiment from the frozen baseline so that all measurements use the same build.

### Choose and configure an Agent backend

Configure one backend below. Pi uses the model settings in your Recipe. Codex, Claude Code, DSH, OpenCode and TRAE CLI use the CLI installed on the computer running ARSI.

The YAML examples are **fragments of an existing Recipe**: replace `bindings.agent`, keeping your Application, Policy and other bindings. If a custom Policy uses a different Agent binding name, use that name instead. Agent settings do not configure the Evaluator's model.

### Pi backend

Replace `your-model`, endpoint URLs and keys with your own values. Set environment variables in **the same terminal that starts RSI**; RSI does not load `.env` automatically. The `export NAME='value'` examples use Bash/Zsh; in Windows PowerShell, write `$env:NAME = 'value'` instead.

No separate Pi CLI installation is needed. With an OpenAI Chat Completions endpoint available, set:

```sh
export MODEL_NAME='your-model'
export MODEL_ENDPOINT='https://api.example.com/v1'
export MODEL_API_KEY='your-api-key'
```

Windows PowerShell:

```powershell
$env:MODEL_NAME = 'your-model'
$env:MODEL_ENDPOINT = 'https://api.example.com/v1'
$env:MODEL_API_KEY = 'your-api-key'
```

In your Recipe:

```yaml
bindings:
  agent:
    plugin: agent.pi
    config:
      model: ${MODEL_NAME}
      base_url: ${MODEL_ENDPOINT}
      api_key: ${MODEL_API_KEY}
```

[Pi Schema](../../../src/plugins/agent-pi/schema.ts) defaults to `thinkingLevel: low`, `contextWindow: 262144`, and `retries: 0`. Set `maxTokens` for a per-request output limit; it must fit `contextWindow` and the endpoint's capabilities.

- `api_key` must be an environment-variable reference, not a literal key.

- `timeoutMs` limits each model request. The underlying HTTP client uses a ten-minute request timeout when `timeoutMs` is omitted. Both timeout fields accept integer milliseconds from 1 to 2,147,483,647.
- `retries` allows Pi to retry transient model request failures, including HTTP 408 and 429.
- `executionTimeoutMs` limits the complete Agent invocation, including model requests, tools, delivery supplements, context compaction, retry waits, and awaited subagents. It does not reset between requests.

Set `settings.compaction.keepRecentTokens` under `bindings.agent.config` to adjust roughly how many recent context tokens Pi retains during compaction. The setting accepts a non-negative safe integer and uses the SDK default of 20,000 when omitted.

```yaml
settings:
  compaction:
    keepRecentTokens: 12000
```

### Native CLI backends

- **You prepare the environment**: install or update your chosen CLI and select its Agent backend in the Recipe. Sign in or configure model access as the same system user that starts RSI, then verify the model through the CLI. Keep API addresses and keys in the CLI configuration.
- **RSI** prepares the workspace, prompt and session, runs the CLI, validates the result and cleans up temporary files and processes.

| Backend                      | Installation and configuration                                                         | Sign in or verify                                                                                    | Recipe `plugin`    |
| ---------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------ |
| Codex                        | [Official guide](https://developers.openai.com/codex/cli/)                             | [Set up the ARSI Codex home](#codex-session-storage) and verify model access there                   | `agent.codex`      |
| Claude Code 2.1.248 or newer | [Official guide](https://code.claude.com/docs/en/setup)                                | Sign in with `claude auth login`, check with `claude auth status`, then verify the model in `claude` | `agent.claudecode` |
| DSH                          | [Official guide](https://github.com/deepseek-ai/deepseek-harness/tree/master/apps/cli) | Configure the headless profile, then verify with `dsh --profile headless "Reply with OK."`           | `agent.dsh`        |
| OpenCode V2                  | [Official guide](https://opencode.ai/docs/cli/); `npm install -g @opencode/cli`        | Run `opencode` to configure and verify model access                                                  | `agent.opencode`   |
| TRAE CLI                     | [Official guide](https://docs.trae.cn/cli_get-started-with-trae-cli-2?lang=zh)         | Reuse the CLI's API configuration or check account sign-in with `traecli login status`               | `agent.trae`       |

For a custom model service, follow the CLI's official configuration instructions instead of account sign-in. Authentication status alone does not confirm model access: verify that the CLI can answer a message. DSH requires a working **headless** profile, not just Web UI configuration.

Then update the Agent binding in your Recipe, replacing `plugin` with your chosen backend from the table:

```yaml
bindings:
  agent:
    plugin: agent.codex
    config: {}
```

`config: {}` uses the native default model. All five CLI backends accept `executable` for the CLI path, `timeoutMs` for the Agent task deadline in milliseconds, and `options` for extra native CLI arguments. Each `options` item is one argument and must be a string. Keep values containing spaces in a single item. At the start of each Agent call, RSI expands `${NAME}` environment references and converts `$${NAME}` to literal `${NAME}`. An undefined variable during expansion stops the call before the CLI starts. RSI passes the arguments to the CLI in array order without a shell. The CLI interprets relative argument paths from the Agent workspace.

For Codex and TRAE CLI, see `codex app-server --help` and `traecli app-server --help` for native options. Claude Code receives them in print mode, DSH receives them before the stdin task marker `-`, and OpenCode receives them as options to `run` in standalone mode.

| Backend     | How to configure model and reasoning                                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Codex       | `options: ["-c", 'model="your-model"', "-c", 'model_reasoning_effort="high"']`                                                                                                                                     |
| Claude Code | `options: ["--model", "sonnet", "--effort", "low"]`                                                                                                                                                                |
| DSH         | Set the model in the headless profile. With session persistence enabled, `options: ["--session-id", "existing-session-id"]` resumes an earlier RSI session that used the same data directory without file capture. |
| OpenCode V2 | `options: ["--model", "provider/model#variant"]`. The `#variant` suffix is optional.                                                                                                                               |
| TRAE CLI    | `options: ["-c", 'model="your-model"']`                                                                                                                                                                            |

File capture starts a fresh session in the prepared workspace. Omit native options that resume a session or switch workspaces, such as DSH’s `--session-id`, OpenCode’s `--session` and Claude Code’s `--worktree`.

During Dreaming, Claude Code, DSH and OpenCode start independent sessions. They ignore binding session selectors before resolving their values, so an unused session ID can refer to an unset environment variable. Runtime-managed follow-ups can still resume their own session.

When Memory tools are available, Claude Code and OpenCode need the prepared workspace even for read-only tasks. Remove workspace overrides such as `--worktree` or `--dir`. For business tasks with Memory, also omit session-resume options such as `--resume` and `--session`, even in the same project.

RSI reserves the shared tokens `-`, `--`, `-h`, `--help`, `-V`, and `--version`. The following backend-specific options are also reserved. Recipe validation rejects literal reserved options in both separate-token and `--flag=value` forms. If an expanded argument matches a reserved option, the call fails before the CLI starts. Reserved short aliases are also rejected in Claude Code bundles such as `-cv`.

| Backend     | Reserved protocol options                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex       | `--listen`, `--stdio`, `--print-startup-config`, `--startup-sign-out` and the `daemon`, `proxy`, `generate-ts`, `generate-json-schema`, `generate-internal-json-schema`, and `help` subcommands. Config overrides reserve `approval_policy`, `project_root_markers`, `sandbox_workspace_write.network_access`, `features.multi_agent`, `agents.max_depth`, and `agents.<role>.config_file`, including whole-table assignments to `sandbox_workspace_write`, `features`, or `agents`. The `--enable` and `--disable` switches also reserve `multi_agent`. |
| Claude Code | `-p` / `--print`, `--input-format`, `--output-format`, `--verbose`, `--no-session-persistence`, `--forward-subagent-text`, `--json-schema`, `-v`.                                                                                                                                                                                                                                                                                                                                                                                                        |
| DSH         | `--profile`, `--from-default-profile`, `--patch`, `--json`, `--dump-config`, `--dump-config-schema`, `--dump-default-config`.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| OpenCode V2 | `--standalone` / `--no-standalone`, `--server`, `--format`, `--archived` / `--no-archived`, `--wizard`, `--completions`, `-v`. Help and version aliases are reserved in short option bundles.                                                                                                                                                                                                                                                                                                                                                            |
| TRAE CLI    | `-v`, `-w` / `--worktree`, `--stdio`, `--listen`, `--ws-*`, `--session-source`, `--code-mode-host` and the `daemon`, `proxy`, `generate-ts`, `generate-json-schema` and `help` subcommands. Reserved config keys include `approval_policy`, `sandbox_mode`, `sandbox_workspace_write`, `project_root_markers`, `agents` and their nested keys.                                                                                                                                                                                                           |

#### Codex session storage

New experiments using `agent.codex` keep native history in `~/.arsi/codex`. ARSI sets `CODEX_HOME` and `CODEX_SQLITE_HOME` only for its Codex processes, including Doctor. This keeps sessions such as Memory and Watchdog out of your usual desktop history. Existing desktop threads stay in place. Evaluator Solvers have separate settings.

**Before the first run**, configure your provider in that directory or sign in there as the user running ARSI. ARSI does not copy credentials, configuration or skills from your personal Codex home. For a custom directory, replace the default path in these commands.

On macOS or Linux, run

```sh
(
  export CODEX_HOME="$HOME/.arsi/codex"
  export CODEX_SQLITE_HOME="$CODEX_HOME"
  umask 077
  mkdir -p "$CODEX_HOME"
  codex login
  codex login status
)
```

In PowerShell, run

```powershell
$previousHome = $env:CODEX_HOME
$previousDb = $env:CODEX_SQLITE_HOME
try {
  $env:CODEX_HOME = Join-Path $HOME '.arsi/codex'
  $env:CODEX_SQLITE_HOME = $env:CODEX_HOME
  New-Item -ItemType Directory -Force -Path $env:CODEX_HOME | Out-Null
  codex login
  codex login status
} finally {
  $env:CODEX_HOME = $previousHome
  $env:CODEX_SQLITE_HOME = $previousDb
}
```

Set `ARSI_CODEX_HOME` in the environment that starts ARSI to choose a different absolute directory. To reuse the usual Codex profile and share its history, set `ARSI_CODEX_HOME=inherit` before starting a new experiment.

ARSI records the selected path or `inherit` when it locks the experiment. Keep the directory available for retries and delivery supplements. Experiments locked before this change use `inherit` on resume. For inherited sessions, keep the original user's Codex environment available.

### Agent permissions

For Codex calls that deliver files, ARSI requests a non-interactive `workspace-write` session in the prepared project. It checks the effective sandbox and approval policy before submitting a turn. Explicit read-only settings block delivery. A native permission profile must permit a writable workspace. On Windows, ARSI requests the unelevated sandbox for that session if no Windows sandbox or permission profile is configured. This does not edit the user's Codex settings.

Watchdog can diagnose failures or adjust run settings. ARSI cannot answer interactive approval requests.

Codex and TRAE CLI receive task tools through their app servers. Claude Code, DSH and OpenCode receive an authenticated local MCP endpoint. ARSI registers these tools without adding permission grants and validates each request against the task schema.

DSH uses the credential settings of its `headless` profile. If a provider needs a stored login, enable the corresponding authentication plugins in that profile. ARSI leaves disabled credential stores disabled.

The built-in `agent.pi` runs the SDK in the ARSI process. Its local file and shell tools inherit the host process's permissions. To restrict access, run the process in a suitably isolated environment.

On Windows, RSI removes the Desktop-only `CODEX_WINDOWS_REGISTERED_CORE` variable from its standalone Codex child process so workspace commands can use the standalone sandbox.

### Check and start

After configuring your chosen backend, replace the path below with your complete Recipe file and run these commands in the same terminal:

```sh
arsi doctor path/to/recipe.yaml
arsi run path/to/recipe.yaml
```

Resolve Doctor failures before running the experiment. `model-access: unchecked` does not confirm a working model connection: actual calls may still fail due to permissions, model names or API compatibility. See [Doctor](doctor.md) for check coverage.

When running from the source repository, replace `arsi` with `pnpm arsi`. If the native CLI cannot be found, open a new terminal or set `executable` to its full path under the binding's `config`.

For native CLI backends, add `timeoutMs: 180000` to limit each Agent task to 3 minutes; omitting it leaves that deadline unset. Configure project instructions, task message templates (`messageTemplates`), and Skills in the calling component, such as the Proposer.

## Inference optimization

For inference optimization, `evaluator.inferencebench` supports `benchmark.name: aisbench` with the bundled SSH solver, or `agentx` with the replay solver. Use the same benchmark workload for the baseline and candidate trials. The Runtime enforces the experiment-wide limits in the Recipe’s `budget`.

For `policy.parameter-agent`, `policy.config.candidatesPerRound` defaults to 4 and accepts 1 through 6. The tuning Proposer returns that many candidates at most, ordered by priority and based on the same incumbent. The Policy invokes `evaluator.inferencebench` directly and serially, then uses the latest incumbent when requesting the next batch. `maxTrials` caps candidate attempts across all batches. Confirmed, cleaned startup failures reject the candidate; SDK measurement failures, cancellation or uncertain cleanup stop the experiment.

`policy.config.maxTrials` must be a positive integer (default 8). It also bounds
proposal rounds so repeated empty responses cannot create an unbounded loop.
A no-change proposal preserves its reason in `observations.previousNoChangeReason`
and requests another proposal from the same incumbent while limits permit. It
consumes a proposal round, not a candidate attempt, and does not restart the
baseline.
Runtime time, operation and evaluation budgets, cancellation, errors and
unconfirmed cleanup remain independent stopping conditions. Policy `stopReason`
is `max-trials` when the candidate limit is reached, `max-proposal-rounds` when
the round limit is reached first, otherwise `null`. Budget exhaustion is recorded
at experiment level and preserves the last committed incumbent in `partialOutput`.

The Parameter Agent Proposer reads throughput and latency using `training-summary`. By default, Memory records each call and runs Dreaming once on normal completion and explicitly enabled Reflection runs every third iteration. Both reuse the declared `agent` binding and default to `training`. For execution-only material, set `evidence: { view: execution }` as Harness² does. Memory’s `training-summary` includes only training feedback summaries. Use separate libraries for workloads that must not share findings. To disable a module, set `memory: false` or `reflection: false` in the Recipe. See [Memory](memory.md) and [Reflection](reflection.md).

This is reusable single-file configuration-search orchestration: objectives,
research methods and specialist roles come from the Recipe and its resources.
The evaluator binding still requires `contract.inferencebench`, and the selector
requires `contract.selector-metrics`; other evaluation contracts need a compatible
adapter or a different Policy.

The default `selector.inference` uses `metric` and `direction` for the primary objective, `constraints` for performance targets, with `prerequisite: true` marking hard requirements that run before objective comparison. It can accept reduced constraint violations before every target is met, while preventing regressions in satisfied constraints. See [Built-in components](built-in-components.md#loop-components) for the selection rules. The Policy retains the incumbent and reports `candidateFeasible` separately from whether a candidate was accepted.

With `application.inference.config.remote.discoverParameters: true`, the launcher reports its installed parameter catalog at initialization. Agent proposals receive the catalog in `context/input.json` as `target.parameterCatalog`. The vLLM Ascend example enables this feature and limits the catalog to an explicit performance-parameter allowlist; precision, quantization, speculative decoding, and structured configs are excluded.

## Proposer file edits

`proposer.agent` edits a copy of the parent in `candidate/`. The Agent can explain the change in its final reply. The Application validates the captured files against the Target and `editConstraints`.

For a ranked batch, edit `candidates/01/`, `candidates/02/`, and so on in priority order. Put optional reasons in `notes/01.md`, `notes/02.md`, and so on. If all copies are unchanged, the Proposer reports `no-change`.

## Agent delivery and supplements

When captured files fail validation, a required submission is missing, or a JSON proposal fails format or Application checks, the Runtime requests up to three supplements within the same call budget and deadline. Accepted files and tool calls carry over. A batch Proposer publishes accepted changes in priority order. The proposal fails if any copy was rejected and none has accepted changes. Missing required tool submissions also fail the delivery.

After the Runtime seals an Agent delivery, a permission error (`EPERM` or `EACCES`) while removing its temporary workspace produces a warning. The delivery remains available. The warning identifies the call and the directory under `agent-delivery/` that may need cleanup. Snapshot publication errors and cancellation still propagate.

## Limits and budgets

When another metrics round can run, the policy profiles each distinct feasible candidate that misses the selection threshold and is at most 5% slower than the incumbent. Each profile consumes an evaluation from any configured experiment budget.

For Ascend C latency searches, the policy also profiles each distinct, correct candidate that is more than 5% slower than the incumbent when another metrics round remains. It can profile one such candidate from the static phase to inform the first metrics proposal. A successful profile of a slower candidate in a metrics round can defer the no-improvement stop by one round. The next proposal can use the candidate’s source and profile while starting from the incumbent. Use `maxRounds` to limit metrics rounds and `budget.evaluationRuns` to limit evaluation calls across the experiment. The selection threshold and final full-call checks still apply.

When an experiment budget is exhausted, the Runtime records `stopReason: budget-exhausted` and the limit in `budgetMetric`. The Runtime records operation calls in `usage.operations`. Set `budget.operations` to cap calls across the experiment, or omit it to keep counting them without a cap. Use `arsi show <experiment-id>` to inspect the record. When the Policy saves `ctx.state.partialOutput` in a checkpoint, the record includes that value as `partialOutput`. For `policy.parameter-agent`, this retains the incumbent candidate and its measurement when available, even when `candidateFeasible` is false. Use the experiment record’s top-level `stopReason` to determine why the run ended.

A managed instance acquisition and its mandatory release count as one operation. Release has its own receipt and can run after the operation limit is reached. If an acceptance call or one of its children lacks budget, the report records the failure and preserves the Policy selection.

The Runtime also reads this checkpoint field on handled errors and cancellation. For operator search, `bestCandidateRef` and `bestMeasurementRef` identify the confirmed incumbent. A null `finalMeasurementRef` or `finalDecisionRef` means the corresponding final step has no committed result. If the worker process exits before saving its terminal record, `arsi show <experiment-id> --checkpoint` reads the ordered checkpoint without resuming execution or changing experiment status.

Omitted Recipe binding settings first inherit Policy defaults. The “When omitted” column describes settings that remain unset; limits at other layers can still apply.

| Location                                        | Setting                                            | Meaning                                                                                                                                                      | When omitted                                                                                                      |
| ----------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Recipe                                          | `budget.operations`                                | Maximum Runtime operation calls, including nested calls.                                                                                                     | No experiment-wide call limit.                                                                                    |
| Recipe                                          | `budget.evaluationRuns`                            | Maximum evaluation calls; one call can cover several tasks. OperatorBench evaluation and profiling calls both count.                                         | No experiment-wide evaluation-call limit.                                                                         |
| Recipe                                          | `budget.evaluationTasks`                           | With `evaluationProtocol`, training and official AgentBench calls are charged per task ID before execution, even if the call fails.                          | Unlimited.                                                                                                        |
| Recipe                                          | `budget.elapsedWallMs`                             | Maximum elapsed experiment time in milliseconds; resume includes time spent interrupted and does not restart the clock.                                      | No experiment-wide elapsed-time limit.                                                                            |
| Recipe                                          | `budget.cleanupReserveMs`                          | Duration limit in milliseconds for cleanup and, when Watchdog is enabled, for each Strategy handoff.                                                         | No Runtime cleanup deadline. Watchdog allows 10 seconds per Strategy handoff.                                     |
| Pi                                              | `maxTokens`                                        | Maximum output tokens per model request.                                                                                                                     | Omit the output-token limit from the request; the model service decides.                                          |
| Pi                                              | `contextWindow`                                    | Context-window size in tokens used by Pi for context management; match it to the model's capabilities.                                                       | 262144 tokens.                                                                                                    |
| Pi                                              | `timeoutMs`                                        | Duration limit per model request, in milliseconds.                                                                                                           | The underlying HTTP client uses 600000 ms (10 minutes).                                                           |
| Pi                                              | `executionTimeoutMs`                               | Duration limit for a complete Agent call in milliseconds, including requests, tools, compaction, retry waits, and subagents.                                 | No separate duration limit for the complete call.                                                                 |
| Codex / Claude Code / DSH / OpenCode / TRAE CLI | `timeoutMs`                                        | Duration limit for the complete Agent call, in milliseconds.                                                                                                 | RSI sets no separate timeout for the call.                                                                        |
| Watchdog                                        | `watchdog.timeoutMs`                               | How long the Agent can spend investigating one failure, in milliseconds.                                                                                     | 30 minutes, or the Agent’s task timeout if longer.                                                                |
| Operator Proposer                               | `modelRequestTimeoutMs`                            | Shared duration limit for a complete model stage in milliseconds, including tool continuations and delegated Agents.                                         | 120000 ms (2 minutes).                                                                                            |
| AgentBench Evaluator                            | `services.<service>.maxTokens`                     | Per-turn output-token limit for the model service used by the evaluated Agent.                                                                               | Determined by Solver or model-service defaults.                                                                   |
| AgentBench / InferenceBench Evaluator           | `run.timeoutSeconds`                               | Duration limit for one benchmark task attempt, in seconds.                                                                                                   | Use the SDK benchmark profile's value; fall back to 7200 seconds (2 hours) if the profile omits it.               |
| OperatorBench Evaluator                         | `benchmark.config.timeoutSeconds`                  | Duration limit for one kernel evaluation or profiling operation, in seconds.                                                                                 | 300 seconds, or `maxAttempts × attemptTimeoutSeconds + 300` when profiling is enabled.                            |
| OperatorBench Evaluator                         | `benchmark.config.profiling.attemptTimeoutSeconds` | Duration limit for an individual profiling attempt, in seconds.                                                                                              | SDK default: 300 seconds (5 minutes).                                                                             |
| Inference Application                           | `remote.timeoutMs`                                 | Duration limit for one remote-script invocation, in milliseconds.                                                                                            | No separate duration limit for the remote call.                                                                   |
| Inference Application                           | `healthcheck.timeoutMs`                            | Duration limit for waiting for the inference service to become ready, in milliseconds.                                                                       | Remote mode inherits `remote.timeoutMs`; if that is also unset, or in local mode, no readiness-wait limit is set. |
| Pareto Evolution Proposer                       | `maxRounds`                                        | Maximum logical attempts, including no-change and rejected attempts.                                                                                         | Required; no default.                                                                                             |
| Pareto Evolution Proposer                       | `maxRollouts`                                      | Task-rollout allowance across initial scoring, parent/proposal comparison, and population selection; separate from the evaluation-call budget.               | Required; no default.                                                                                             |
| Optuna Proposer                                 | `python.timeoutMs`                                 | Duration limit for one Python worker invocation, in milliseconds.                                                                                            | No separate duration limit for a worker invocation.                                                               |
| Optuna Proposer                                 | `maxSamplingAttempts`                              | Maximum sampling attempts across the search, including duplicate combinations that skip evaluation; `policy.config.maxTrials` separately limits evaluations. | No additional sampling-attempt limit.                                                                             |
| Memory or Reflection                            | `budget.timeoutSeconds`                            | Maximum wall time per Memory or Reflection invocation, in seconds.                                                                                           | No additional time limit.                                                                                         |
| Memory                                          | `evidence.maxMaterialBytes`                        | Maximum bytes per new item of evidence saved or pushed.                                                                                                      | `262144` bytes.                                                                                                   |
| Memory                                          | `evidence.candidateSnapshots`                      | Save eligible candidate source files for [on-demand inspection](memory.md#share-candidate-source-on-demand) in the training view. Use `changed` or `full`.   | Omitted, capture off.                                                                                             |
| Reflection                                      | `budget.evidenceBytes`                             | Maximum bytes in projected evidence.                                                                                                                         | No additional module-level byte limit.                                                                            |
| Target                                          | `entries[].content.maxBytes`                       | Maximum content size per file in the Target entry, in bytes.                                                                                                 | The Target sets no per-file size limit.                                                                           |
| Target                                          | `constraints.maxChangedFiles`                      | Maximum changed files in one candidate commit.                                                                                                               | The Target sets no changed-file count limit.                                                                      |
| Target                                          | `constraints.maxChangedBytes`                      | Maximum total content size of changed files in one candidate commit, in bytes.                                                                               | The Target sets no total changed-content size limit.                                                              |
| Policy invocation input                         | `editConstraints.maxChangedFiles`                  | When supported by the contract, limit the number of files changed by this edit.                                                                              | No additional per-edit file-count limit; existing constraints such as the Target still apply.                     |
| Policy invocation input                         | `editConstraints.maxChangedBytes`                  | When supported by the contract, limit the total changed-file content size for this edit, in bytes.                                                           | No additional per-edit byte limit; existing constraints such as the Target still apply.                           |
| Policy invocation input                         | `editConstraints.maxChangedSubtrees`               | Maximum number of Target entries whose file or directory scopes a candidate edit may change.                                                                 | No limit on the number of Target entries affected by this edit.                                                   |

Codex retains the parent thread for native expert delegation. It also keeps threads for session recovery and possible delivery supplements. Other calls use temporary threads. Search behavior follows the native Codex configuration.
