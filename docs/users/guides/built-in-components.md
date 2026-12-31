# Built-in components

English | [简体中文](built-in-components_zh.md) · [Getting started](../getting-started.md)

This guide explains the roles and combinations of built-in Policies and plugins so you can choose components for an experiment.

Use these commands to inspect the available components:

- `arsi catalog`: List registered plugin and Policy IDs.
- `arsi list plugins`: View plugin descriptions, contracts, and input, output, and configuration Schemas.
- `arsi list policies`: View Policy descriptions, Schemas, required contracts, and plugins that satisfy those contracts.

The [built-in registry](../../../src/runtime/builtins.ts) registers plugins and loads the [list of Policy directories and shared sources](../../../src/runtime/builtin-policies.ts). Matching contracts indicate compatible interfaces. Check whether a plugin's functionality suits your task before selecting it.

## Policy

Each built-in search Policy is a TypeScript Strategy. The Recipe selects it by ID. The `policy.ts` entry declares the Schemas, required contracts, defaults and execution logic. Policies can import shared declarations from TypeScript modules. The Policy owns search limits such as `maxRounds`. It records the incumbent and search cursor in state before a Session completes. A successful Session automatically reaches a safe point where the Runtime can switch Strategies. Recovery uses the latest committed state. Work since that checkpoint can run again.

Each built-in search Policy declares its own input Schema. It uses `policy.input.candidateRef` when supplied and otherwise starts from the Application's initial candidate.

Each snapshot contains the Policy directory. Only the three parameter search Policies also include [their shared search module](../../../src/policies/parameter/search.ts). [WikiSkill](../../../src/policies/wikiskill/skill-search.ts) and [Gym RSI](../../../src/policies/gym-rsi/skill-search.ts) each own their search loop and proposer prompt. Editing one Policy's exported search code or prompt leaves the other Policy unchanged.

Use the following guides to configure each Policy.

| Policy                                                         | Typical use                                                                                                                                                                                    | Usage guide                                                                                                                                                      |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `policy.harness2` ([paper](https://arxiv.org/abs/2610.14224))  | Try different Agent improvements and select results by final deliverable quality. `deliveries` lists selected results and `missingDeliveries` lists tasks without a selection and the reasons. | [README](../../../examples/harness/dsh-harness2/README.md)                                                                                                       |
| `policy.greedy`                                                | Evaluate the baseline, propose a change and keep it only if the score improves on the same tasks.                                                                                              | [Examples](../../../examples/harness/README.md)                                                                                                                  |
| `policy.wikiskill` ([paper](https://arxiv.org/abs/2608.27454)) | Improve Agent skills using experience from training tasks.                                                                                                                                     | [README](../../../examples/harness/dsh-wikiskill/README.md)                                                                                                      |
| `policy.gepa`                                                  | Optimize modular prompts through reflective proposals and population search.                                                                                                                   | [README](../../../examples/harness/dsh-gepa/README.md)                                                                                                           |
| `policy.parameter-agent`                                       | Establish a measurable baseline and tune inference-engine parameters with Agent proposals.                                                                                                     | [README](../../../examples/artifacts/inference/parameter-agent/README.md)                                                                                        |
| `policy.parameter-grid`                                        | Try predefined parameter combinations one by one to select a better inference service configuration.                                                                                           | [README](../../../examples/artifacts/inference/parameter-grid/README.md)                                                                                         |
| `policy.parameter-optuna`                                      | Use evaluation feedback to search parameters and improve inference service performance within a limited budget.                                                                                | [README](../../../examples/artifacts/inference/parameter-tpe/README.md)                                                                                          |
| `policy.operator-search`                                       | Optimize Triton-Ascend and Ascend C kernels using correctness checks and performance feedback.                                                                                                 | [Triton-Ascend](../../../examples/artifacts/kernel/transpose-copy-triton/README.md) / [Ascend C](../../../examples/artifacts/kernel/bias-gelu-ascendc/README.md) |
| `policy.gym-rsi`                                               | Advance feasible validation ties. On Gym's locked holdout, require an improvement strictly greater than `minDelta` over the original.                                                          | [README](../../../examples/harness/dsh-gym-gaia/README.md)                                                                                                       |

GEPA checkpoints the parent measurement for each proposal. A retry uses that measurement if it was delivered. Sampling interrupted before delivery can run again. All attempts count toward the budget.

Agent, Grid, and Optuna each evaluate the initial configuration once before search. Supply a configuration that can start the service and reserve one evaluation run for the baseline. A baseline evaluation failure stops the experiment.

`policy.parameter-agent` invokes `evaluator.inferencebench` directly for each candidate, serially. A confirmed, cleaned startup failure records a failed Measurement and rejects that candidate. SDK measurement failures, cancellation, incomplete collection or unconfirmed cleanup stop the experiment. A failed baseline cannot seed the search. With its default `selector.inference`, the Policy can retain an improved candidate before all performance targets are met. Its output keeps the incumbent `candidateRef` and `measurementRef`; `candidateFeasible` reports whether it satisfies the configured constraints, including when `status` is `no-feasible-configuration`.

## Loop components

| Role          | Built-in component                                         | Purpose                                                                                                                  | Typical use                                                                                                                                                                                                     |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application   | [`application.harness`](#application)                      | Manage Harness file versions and execution instances.                                                                    | Optimize prompts, skills, and Agent code.                                                                                                                                                                       |
| Application   | [`application.inference`](#application)                    | Manage inference configuration versions and service instances.                                                           | Tune batching, concurrency, and other service parameters.                                                                                                                                                       |
| Application   | [`application.kernel`](#application)                       | Manage Triton-Ascend and Ascend C source versions and evaluation workspaces.                                             | Optimize NPU kernel code.                                                                                                                                                                                       |
| Proposer      | `proposer.agent`                                           | Use a model to edit files based on optimization goals and execution evidence.                                            | Improve prompts, skills, or code.                                                                                                                                                                               |
| Team          | `team.roster` | Return the active expert IDs, focus areas, model profiles and roster digest. | Change assignments through Reflection while the Policy schedules work. |
| Board         | `board.shared` | Publish and retrieve short notes within an experiment. | Let experts share hypotheses and questions while working independently. |
| Proposer      | `proposer.operator`                                        | Generate and repair kernel candidates using source analysis, evaluation, or profiling results.                           | Improve kernel implementations iteratively.                                                                                                                                                                     |
| Proposer      | `proposer.grid`                                            | Generate parameter combinations from predefined values.                                                                  | Search a small parameter space with a finite set of choices.                                                                                                                                                    |
| Proposer      | `proposer.optuna`                                          | Propose parameter combinations through Optuna and receive evaluation feedback.                                           | Tune parameters iteratively within a limited budget.                                                                                                                                                            |
| Proposer      | `proposer.pareto-evolution`                                | Evolve prompt modules through reflective proposals, Pareto sampling, and ancestry-aware crossover.                       | Optimize prompts using feedback and selection tasks.                                                                                                                                                            |
| Evaluator     | `evaluator.agentbench`                                     | Run Agent benchmark tasks and save scores and execution evidence.                                                        | Assess changes to prompts, skills, or code.                                                                                                                                                                     |
| Evaluator     | `evaluator.inferencebench`                                 | Benchmark inference services and measure throughput, latency, and other metrics.                                         | Compare the performance of service configurations.                                                                                                                                                              |
| Evaluator     | `evaluator.operatorbench`                                  | Use the Evaluator SDK to check correctness, measure latency, and optionally collect profiling data.                      | Check whether kernel changes are correct and faster.                                                                                                                                                            |
| Evaluator     | `evaluator.gym` (`mode: evaluate`)                         | Send the candidate directory, digest, and kind to Gym and record its measurements.                                       | Measure Harness candidates on Gym training or validation splits.                                                                                                                                                |
| Evaluator     | `evaluator.gym` (`mode: promote`)                          | Compare the frozen candidate and incumbent on Gym's locked holdout.                                                      | Apply a strict-improvement release gate after search.                                                                                                                                                           |
| Selector      | `selector.metric`                                          | Compare candidates using specified metrics and constraints.                                                              | Select a better version by success rate, throughput, latency, or other numeric results.                                                                                                                         |
| Selector      | `selector.inference`                                       | Improve constraint violations before optimizing the primary metric within the targets.                                   | Tune inference performance while retaining useful progress toward latency targets.                                                                                                                              |
| Selector      | `selector.artifact`                                        | Use a model to review anonymously presented reports or other deliverables against a rubric.                              | Submit the winning label with `select` and explain the choice in the final reply. A stored delivery archive over 64 MiB stops comparison before preview extraction, even if the report fits the preview budget. |
| Agent backend | [`agent.pi`](configuration.md#pi-backend)                  | Run proposal generation, content review, experience consolidation, and similar tasks through Pi.                         | Drive optimization with a model service of your choice.                                                                                                                                                         |
| Agent backend | [`agent.codex`](configuration.md#native-cli-backends)      | Run proposal generation, content review, experience consolidation, and similar tasks through a local Codex installation. | Configure the [ARSI Codex home](configuration.md#codex-session-storage).                                                                                                                                        |
| Agent backend | [`agent.claudecode`](configuration.md#native-cli-backends) | Run Agent tasks through the local Claude Code CLI.                                                                       | Use native Skills and subagents for editing tasks.                                                                                                                                                              |
| Agent backend | [`agent.dsh`](configuration.md#native-cli-backends)        | Run optimization Agent tasks through the official DSH headless CLI.                                                      | Reuse native DSH configuration and tools.                                                                                                                                                                       |
| Agent backend | [`agent.opencode`](configuration.md#native-cli-backends)   | Run Agent tasks through the local OpenCode V2 CLI.                                                                       | Use native model settings and tools to edit candidate files.                                                                                                                                                    |
| Agent backend | [`agent.trae`](configuration.md#native-cli-backends)       | Run Agent tasks through the local TRAE CLI.                                                                              | Reuse TRAE model settings and native tools.                                                                                                                                                                     |

`proposer.agent` defaults to `evidenceView: execution`. With `evidenceView: training`, it provides redacted traces in `context/runs/`, feedback and trace paths in `context/measurements.json`, and metric values and units in `context/metrics.json`. `training-summary` keeps the feedback and metrics with bounded execution previews. Memory and Reflection default to `training`; Harness² explicitly selects `execution` for verifier-blind evolution. See [Evidence](../concepts/architecture.md#evidence).

For a truncated JSON training summary, the file-editing Proposer offers `training_detail` to read one listed task by `measurementRef` and `itemId`. Check `itemSummaries` for coverage before relying on the selected details. This read-only tool respects the original training grants and byte limit. It cannot submit a proposal.

The [parallel experts example](../../../examples/artifacts/inference/parameter-experts/README.md) uses `contract.team` and `contract.board` independently. Configure `team.roster` with a nonempty `members` map keyed by expert ID. Each member has a `focus` and a `model` profile (`standard` by default or `reasoning`). The example maps each profile to a Proposer and an Agent binding. The Policy reads the roster at startup and after a Strategy revision activates. It schedules the work and defaults `maxConcurrentExperts` to the active roster size. Reflection is optional and can edit the entire Strategy.

The example Recipe sets two concurrent assignments. Its two domain experts start with execution and cache behavior, and scheduling and batching, respectively. The global expert can combine their findings when a slot opens. `maxTrials` counts completed comparisons, while `maxAttempts` bounds all Proposer calls. A stale or duplicate proposal uses a call and releases its reserved trial. See [search and review](../../../examples/artifacts/inference/parameter-experts/README.md#search-and-review) for short searches and review timing.

Set `boardRef` to a declared Board binding on a `proposer.agent` using its default editing mode. A tool-capable backend then exposes `post_board({ content })` and `read_board({ limit })` alongside any Memory tools. Posts are limited to 1,000 characters. Reads return the latest 10 by default, up to 20, from the same experiment, binding and evidence view. Posts are visible once the Board call succeeds, even if the proposal is later abandoned.

`selector.inference` uses the same `contract.selector-metrics` interface and configuration fields as `selector.metric`. While constraints remain unmet, it accepts a candidate if no constraint violation increases and at least one decreases. Equal violations require improvement in the primary metric beyond the configured threshold. A satisfied constraint must remain satisfied; once all constraints are met, selection optimizes the primary metric without returning to an infeasible candidate. Constraints marked `prerequisite: true` remain hard requirements and run before the objective comparison. Only complete, comparable measurements with the required metrics can be selected.

Both metric selectors accept the original singular pair or `incumbentMeasurementRefs` with optional `candidateMeasurementRefs`. Supply distinct, complete, comparable references in pair order, one candidate per group in the current experiment. An incumbent-only request profiles that group. Unequal lengths expose unmatched counts and retain the incumbent. Balanced groups compare arithmetic means with the configured direction and threshold. Prerequisites apply to every run and constraint violations are compared per aligned pair. A missing or failed run is never scored as zero.

`statistics` reports counts, means, medians, extrema, ranges and sample variance and deviation (null for one run). Positive paired differences favor the challenger. Relative improvement is null for a nonpositive paired control mean. For a run-level objective, optional `itemMetric` requests aligned scalar item statistics with the same direction. `varianceShare` divides each incumbent item variance by their sum, ignoring covariance. Leave-one-out differences require that the item mean reproduce each score. The decision records both input arrays. `selectedMeasurementRefs` lists the selected group and `measurementRef` is its first run. Use the singular operation for single-measurement optimizer feedback.

`summarizer.operator` records distinct insights submitted through `register_insight` and reads the summary from the final reply.

Each metrics-round summary records the starting conditions, proposed edits and measured outcome in `experience`. Before the next proposal, RSI checks reported edits against the proposal and repair reports in `actionReportRef`, and checks outcomes against the measurements and selector decision. Without a measurement, correctness and latency are unknown.

## Application

An Application initializes candidate versions, validates and commits changes, and acquires and releases instances for evaluation. `application.harness` manages Harness projects, `application.inference` manages inference service configurations and instances, and `application.kernel` manages kernel source code and evaluation workspaces.

`application.kernel` requires `application.config.format` to be `triton-ascend` or `ascendc`. Both formats use the Python `entryFile` in the baseline to expose a callable `kernel_function`. For Ascend C, this adapter builds or loads the implementation and launches the device kernel according to the task's calling convention.

A recorded kernel task accepts `float16`, `bfloat16`, `float32`, `int32`, and `int64` inputs. Declare each input’s recorded dtype. The output can be one tensor or an ordered tuple of tensors. Each output accepts `float16`, `bfloat16`, `float32`, or `int8`. See the [OperatorBench configuration](configuration.md) for precision checks.

`policy.operator-search` loads prompts from `prompts-triton/` or `prompts-ascendc/` according to the kernel format. To override the Proposer or Summarizer prompts, set `bindings.proposer.config.promptsDirectory` or `bindings.summarizer.config.promptFile` in the Recipe.

For a fixed-length metrics search, the MMOE rerun example sets `policy.config.fixedMetricsRounds: true`. This keeps the incumbent and continues up to `maxRounds` after empty proposals, a plateau or no new hypothesis. Required profiling failures still end the search. The default is `false`.

For Triton, a static work-partition diagnosis can lead to coordinated grid and kernel changes within the Target. Removing a loop requires a single iteration across all supported calls. Metrics proposals start from the verified incumbent and use failed attempts as history. Repair starts from the failed candidate.

### Change scope (Target)

This section configures **which files optimization may change, which operations are allowed, and the limits on file size and each commit**. The built-in `application.harness`, `application.inference`, and `application.kernel` store these rules in a Target file.

Set `application.config.target.schema` in the Recipe to select the rules file:

```yaml
# Recipe excerpt
application:
  plugin: application.harness
  config:
    root: resources
    harness: dsh
    target: { schema: ./target.yaml }
    baseline: { directory: ./baseline }
```

Here, `baseline` is the initial file directory, and `target.yaml` defines the permitted changes. For definitions and preparation instructions, see [Baseline](../getting-started.md#baseline) and [Target](../getting-started.md#target) in Getting started.

| What to limit                  | Target field                                                 | How to fill it                                                                                                       |
| ------------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Which files may change         | `entries[].path`, `entries[].kind`, `entries[].include`      | Specify a file or directory and the patterns within a directory, such as matching only `*/SKILL.md`.                 |
| Which operations are allowed   | `entries[].changes`                                          | Choose allowed operations from `create`, `modify`, and `delete`.                                                     |
| Which files must be protected  | `protected`                                                  | List files or path patterns that must not change, such as `plugins/*/package.json` and `plugins/*/cordis.patch.yml`. |
| How large each file may be     | `entries[].content.maxBytes`                                 | Set the file-size limit in bytes.                                                                                    |
| How much one commit may change | `constraints.maxChangedFiles`, `constraints.maxChangedBytes` | Limit the number of changed files and their total content size in bytes, respectively.                               |

Before committing a new candidate, the Application checks the actual file changes. It rejects a commit that changes files outside the permitted scope, uses an unauthorized operation, or exceeds a configured limit. These size and file-count limits are optional; the Target imposes no corresponding limit when they are omitted. See the [file change checks](../../../src/plugins/shared/file-application/target.ts) for the rules.

## Self-improvement components

### Memory

`memory.experience` runs Dreaming at normal completion by default. Agents can query Session records and the pinned Global library on demand. WikiSkill excludes held-out steps. Harness² uses execution material and excludes its selector from tool delivery. See the [Memory guide](memory.md).

### Reflection

Set `reflection: true` in the Recipe to enable Reflection. Reflection can revise the TypeScript Policy and its business plugins, including Evaluators. Operator Search requests review after each completed Session and uses cumulative evidence. See the [Reflection guide](reflection.md).

### Inference configuration candidates

Remote inference reads one JSON candidate from `remote.parametersFile` (default
`tuning.json`). `policy.parameter-agent` edits only `config.parameterFile`; the launcher
remains fixed. The Policy accepts a configurable `goal` and `selection` description
for the proposer. Nested options and environment settings can be interpreted by
the launcher without uploading engine source or build scripts.

The framework reserves service endpoint options (`host`, `port`,
`served_model_name`, `data_parallel_rpc_port`); other engine choices are validated
by the launcher and engine. Memory utilization is tunable unless startup
calibration owns it. Quality, precision and context preservation remain prompt
requirements, not an automated accuracy guarantee.

Metric constraints support `exclusiveMax: true` for a strict upper bound.
`selector.inference` can accept reduced constraint violations before feasibility,
without worsening another violation. Once feasible, `minRelativeImprovement`
controls primary-metric gains. Metric names, bounds and optimization direction
belong to Recipe configuration, not hardcoded selector goals. Failed candidates
can be rejected without fabricated scores; unknown or cancelled outcomes remain
errors.

Inference measurements also attach a public environment summary. Proposals using either training view receive it in `context/metrics.json` beside exact metrics and units,
with the originating artifact reference. It includes reported engine software,
device identifiers, verification status, SDK/runtime identity and scalar workload
settings; credentials, host names, endpoints and private native configuration are
excluded. Missing fields remain unknown. Reported versions do not prove that a
candidate option was activated; inspect runtime evidence separately. Older
measurements without this extension remain readable and have no environment summary.
