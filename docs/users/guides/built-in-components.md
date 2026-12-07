# Built-in components

English | [简体中文](built-in-components_zh.md) · [Getting started](../getting-started.md)

This guide explains the roles and combinations of built-in Policies and plugins so you can choose components for an experiment.

Use these commands to inspect the available components:

- `arsi catalog`: List registered plugin and Policy IDs.
- `arsi list plugins`: View plugin descriptions, contracts, and input, output, and configuration Schemas.
- `arsi list policies`: View Policy descriptions, Schemas, required contracts, and plugins that satisfy those contracts.

Built-in registrations are defined in the [built-in registry](../../../src/runtime/builtins.ts). Matching contracts indicate compatible interfaces; check whether a plugin's functionality suits your task before selecting it.

## Policy

Choose a built-in Policy for your optimization needs; see its README for configuration and run instructions:

| Policy                                                         | Typical use                                                                                                     | Usage guide                                                              |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `policy.harness2` ([paper](https://arxiv.org/abs/2610.14224))  | Try different Agent improvements and select results by final deliverable quality. `deliveries` lists selected results and `missingDeliveries` lists tasks without a selection and the reasons.                               | [README](../../../examples/harness/dsh-harness2/README.md)               |
| `policy.wikiskill` ([paper](https://arxiv.org/abs/2608.27454)) | Improve Agent skills using experience from training tasks.                                                      | [README](../../../examples/harness/dsh-wikiskill/README.md)              |
| `policy.gepa` | Optimize modular prompts through reflective proposals and population search. | [README](../../../examples/harness/dsh-gepa/README.md) |
| `policy.parameter-agent` | Establish a measurable baseline and tune inference-engine parameters with Agent proposals. | [README](../../../examples/artifacts/inference/parameter-agent/README.md) |
| `policy.parameter-grid`                                        | Try predefined parameter combinations one by one to select a better inference service configuration.            | [README](../../../examples/artifacts/inference/parameter-grid/README.md) |
| `policy.parameter-optuna`                                      | Use evaluation feedback to search parameters and improve inference service performance within a limited budget. | [README](../../../examples/artifacts/inference/parameter-tpe/README.md)  |
| `policy.operator-search`                                       | Optimize Triton-Ascend and Ascend C kernels using correctness checks and performance feedback.                               | [Triton-Ascend](../../../examples/artifacts/kernel/transpose-copy-triton/README.md) / [Ascend C](../../../examples/artifacts/kernel/bias-gelu-ascendc/README.md)    |
| `policy.gym-rsi`                                               | Run Gym training search, then gate the frozen candidate with Gym's locked holdout.                            | [README](../../../examples/harness/dsh-gym-gaia/README.md)              |

Agent, Grid, and Optuna each evaluate the initial configuration once before search. Supply a configuration that can start the service and reserve one evaluation run for the baseline. A baseline evaluation failure stops the experiment.

`policy.parameter-agent` invokes `evaluator.inferencebench` directly for each candidate, serially. A confirmed, cleaned startup failure records a failed Measurement and rejects that candidate. SDK measurement failures, cancellation, incomplete collection or unconfirmed cleanup stop the experiment. A failed baseline cannot seed the search. With its default `selector.inference`, the Policy can retain an improved candidate before all performance targets are met. Its output keeps the incumbent `candidateRef` and `measurementRef`; `candidateFeasible` reports whether it satisfies the configured constraints, including when `status` is `no-feasible-configuration`.

## Loop components

| Role          | Built-in component                              | Purpose                                                                                                                  | Typical use                                                                             |
| ------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Application   | [`application.agentbundle`](#application)       | Manage Agent Bundle file versions and execution instances.                                                               | Optimize prompts, skills, and Agent code.                                               |
| Application   | [`application.inference`](#application)         | Manage inference configuration versions and service instances.                                                           | Tune batching, concurrency, and other service parameters.                               |
| Application   | [`application.kernel`](#application)            | Manage Triton-Ascend and Ascend C source versions and evaluation workspaces.                                                          | Optimize NPU kernel code.                                                               |
| Proposer      | `proposer.agent`                                | Use a model to edit files based on optimization goals and execution evidence.                                            | Improve prompts, skills, or code.                                                       |
| Proposer      | `proposer.operator`                             | Generate and repair kernel candidates using source analysis, evaluation, or profiling results.                           | Improve kernel implementations iteratively.                                             |
| Proposer      | `proposer.grid`                                 | Generate parameter combinations from predefined values.                                                                  | Search a small parameter space with a finite set of choices.                            |
| Proposer      | `proposer.optuna`                               | Propose parameter combinations through Optuna and receive evaluation feedback.                                           | Tune parameters iteratively within a limited budget.                                    |
| Proposer | `proposer.pareto-evolution` | Evolve prompt modules through reflective proposals, Pareto sampling, and ancestry-aware crossover. | Optimize prompts using feedback and selection tasks. |
| Evaluator     | `evaluator.agentbench`                          | Run Agent benchmark tasks and save scores and execution evidence.                                                        | Assess changes to prompts, skills, or code.                                             |
| Evaluator     | `evaluator.inferencebench`                      | Benchmark inference services and measure throughput, latency, and other metrics.                                         | Compare the performance of service configurations.                                      |
| Evaluator     | `evaluator.operatorbench`                       | Use the Evaluator SDK to check correctness, measure latency, and optionally collect profiling data.                      | Check whether kernel changes are correct and faster.                                    |
| Evaluator     | `evaluator.gym` (`mode: evaluate`)               | Send the candidate directory, digest, and kind to Gym and record its measurements.                                        | Measure AgentBundle candidates on Gym training or validation splits.                    |
| Evaluator     | `evaluator.gym` (`mode: promote`)                | Compare the frozen candidate and incumbent on Gym's locked holdout.                                                       | Apply a strict-improvement release gate after search.                                  |
| Selector      | `selector.metric`                               | Compare candidates using specified metrics and constraints.                                                              | Select a better version by success rate, throughput, latency, or other numeric results. |
| Selector      | `selector.inference`                            | Improve constraint violations before optimizing the primary metric within the targets.                                   | Tune inference performance while retaining useful progress toward latency targets.      |
| Selector      | `selector.artifact`                             | Use a model to review anonymously presented reports or other deliverables against a rubric.                              | Submit the winning label with `select` and explain the choice in the final reply.                                                   |
| Agent backend | [`agent.pi`](configuration.md#pi-backend)       | Run proposal generation, content review, experience consolidation, and similar tasks through Pi.                         | Drive optimization with a model service of your choice.                                 |
| Agent backend | [`agent.codex`](configuration.md#native-cli-backends) | Run proposal generation, content review, experience consolidation, and similar tasks through a local Codex installation. | Reuse an existing Codex login and configuration.                                        |
| Agent backend | [`agent.claudecode`](configuration.md#native-cli-backends) | Run Agent tasks through the local Claude Code CLI.                                                                       | Use native Skills and subagents for editing tasks.                   |
| Agent backend | [`agent.dsh`](configuration.md#native-cli-backends)     | Run optimization Agent tasks through the official DSH headless CLI.                                                      | Reuse native DSH configuration and tools.                                               |
| Agent backend | [`agent.opencode`](configuration.md#native-cli-backends) | Run Agent tasks through the local OpenCode V2 CLI. | Use native model settings and tools to edit candidate files. |

`proposer.agent` defaults to `evidenceView: execution`. With `evidenceView: training`, it provides redacted traces in `context/runs/`, feedback and trace paths in `context/measurements.json`, and metric values and units in `context/metrics.json`. `training-summary` keeps the feedback and metrics with bounded execution previews. Memory and Reflection default to `training`; Harness² explicitly selects `execution` for verifier-blind evolution. See [Evidence](../concepts/architecture.md#evidence).

`selector.inference` uses the same `contract.selector-metrics` interface and configuration fields as `selector.metric`. While constraints remain unmet, it accepts a candidate if no constraint violation increases and at least one decreases. Equal violations require improvement in the primary metric beyond the configured threshold. A satisfied constraint must remain satisfied; once all constraints are met, selection optimizes the primary metric without returning to an infeasible candidate. Constraints marked `prerequisite: true` remain hard requirements and run before the objective comparison. Only complete, comparable measurements with the required metrics can be selected.

`summarizer.operator` records distinct insights submitted through `register_insight` and reads the summary from the final reply.

Each metrics-round summary also records an `experience`. Its `condition` identifies the starting candidate, incumbent measurement, comparison key and diagnostic measurement. Its `action` records the model’s account of the edits and the candidate references. Its `result` records correctness, measured latencies, relative improvement, and which candidate the selector retained. The `evidence` section links to the attempt’s measurements and decision. A proposal that produced no measurement has unknown correctness and candidate latency. The summary’s `actionReportRef` points to the original proposal and repair outputs, including each rationale and candidate reference. Before delivering the history to the next Proposer, the reader checks the reported changes against these outputs and the measured results against the assessment conditions, measurements and selector decision. For earlier summaries without an action report, the stored action description supplies the model’s account. Summaries without `experience` remain readable.

## Application

An Application initializes candidate versions, validates and commits changes, and acquires and releases instances for evaluation. `application.agentbundle` manages Agent Bundles, `application.inference` manages inference service configurations and instances, and `application.kernel` manages kernel source code and evaluation workspaces.

For `application.kernel`, set `application.config.format` to `triton-ascend` (default) or `ascendc`. Both formats use the Python `entryFile` in the baseline to expose a callable `kernel_function`. For Ascend C, this adapter builds or loads the implementation and launches the device kernel according to the task's calling convention.

A recorded kernel task accepts `float16`, `bfloat16`, `float32`, `int32`, and `int64` inputs. Declare each input’s recorded dtype. The output contract accepts `float16`, `bfloat16`, and `float32`.

`policy.operator-search` selects the static diagnosis, generation, repair, metrics diagnosis, metrics generation and summary prompts for the configured format. Triton-Ascend uses `prompts-triton/` and Ascend C uses `prompts-ascendc/`. The packaged defaults come from ngo-agent revision `a50b211`. Ascend C uses its RSI harness templates. Triton-Ascend uses its native optimizer’s static diagnosis, optimization, repair, NPU profiling and reflection guidance. Both sets read RSI’s source snapshots. The Agent submits diagnoses through `submit_diagnosis`, edits candidate files in place, and delivers a text summary with optional `register_insight` calls. To supply your own prompts, set `bindings.proposer.config.promptsDirectory` or `bindings.summarizer.config.promptFile` in the Recipe. Each field independently overrides its default. The Runtime locks the selected files for the experiment. See the [Triton-Ascend](../../../examples/artifacts/kernel/transpose-copy-triton/README.md) and [Ascend C](../../../examples/artifacts/kernel/bias-gelu-ascendc/README.md) examples.

### Change scope (Target)

This section configures **which files optimization may change, which operations are allowed, and the limits on file size and each commit**. The built-in `application.agentbundle`, `application.inference`, and `application.kernel` store these rules in a Target file.

Set `application.config.target.schema` in the Recipe to select the rules file:

```yaml
# Recipe excerpt
application:
  plugin: application.agentbundle
  config:
    target: { schema: ./target.yaml }
    baseline: { directory: ./baseline }
```

Here, `baseline` is the initial file directory, and `target.yaml` defines the permitted changes. For definitions and preparation instructions, see [Baseline](../getting-started.md#baseline) and [Target](../getting-started.md#target) in Getting started.

| What to limit                  | Target field                                                 | How to fill it                                                                                       |
| ------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Which files may change         | `entries[].path`, `entries[].kind`, `entries[].include`      | Specify a file or directory and the patterns within a directory, such as matching only `*/SKILL.md`. |
| Which operations are allowed   | `entries[].changes`                                          | Choose allowed operations from `create`, `modify`, and `delete`.                                     |
| Which files must be protected  | `protected`                                                  | List files or path patterns that must not change, such as `bundle.yaml` and `agent.yaml`.            |
| How large each file may be     | `entries[].content.maxBytes`                                 | Set the file-size limit in bytes.                                                                    |
| How much one commit may change | `constraints.maxChangedFiles`, `constraints.maxChangedBytes` | Limit the number of changed files and their total content size in bytes, respectively.               |

Before committing a new candidate, the Application checks the actual file changes. It rejects a commit that changes files outside the permitted scope, uses an unauthorized operation, or exceeds a configured limit. These size and file-count limits are optional; the Target imposes no corresponding limit when they are omitted. See the [file change checks](../../../src/plugins/shared/file-application/target.ts) for the rules.

## Self-improvement components

### Memory

At a configured serial boundary, the Runtime invokes the Memory plugin, validates the proposed snapshot and makes the active version available to authorized bindings. WikiSkill triggers after training evaluation and Harness² after each task. See the [Memory guide](memory.md).

### Reflection

At a configured boundary, the Runtime invokes the Reflection plugin, validates changes against the authorized resources and activates revisions for later calls. Agent Policies select a named Proposer's local `prompt`, `skills` and `subagents` resources with `proposer: '*'`. Harness² names its Invariant and Domain Proposers separately. Starting with metrics round 2, Operator Search runs Reflection before each new proposal. Reflection can review the completed rounds together and revise the Proposer’s `promptsDirectory`, `historyWindow` and `embedding.similarityThreshold`, and the Summarizer’s `promptFile`. The current round uses any accepted revision. Set `reflection: false` in the Recipe to disable Reflection. See the [Reflection guide](reflection.md).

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
