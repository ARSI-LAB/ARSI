# Built-in components

English | [简体中文](built-in-components_zh.md) · [Getting started](../getting-started.md)

A Policy coordinates the steps of an experiment. Plugins carry out individual operations. Use this guide to choose a Policy and the plugins to bind in your experiment configuration (Recipe).

Use these commands to inspect the available components:

- `arsi catalog`: List registered plugin and Policy IDs.
- `arsi list plugins`: View plugin descriptions, contracts, and input, output, and configuration Schemas.
- `arsi list policies`: View Policy descriptions, Schemas, required contracts, and plugins that satisfy those contracts.

Built-in registrations are defined in the [built-in registry](../../../src/runtime/builtins.ts). Matching contracts indicate compatible interfaces; check whether a plugin's functionality suits your task before selecting it.

## Policy

Choose a built-in Policy for your optimization needs; see its README for configuration and run instructions:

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
| `policy.gym-rsi`                                               | Run Gym training search, then gate the frozen candidate with a fixed set of Gym tasks reserved for final evaluation.                                                                           | [README](../../../examples/harness/dsh-gym-gaia/README.md)                                                                                                       |

Agent, Grid, and Optuna each evaluate the initial configuration once before search. Supply a configuration that can start the service and reserve one evaluation run for the baseline. A baseline evaluation failure stops the experiment.

`policy.gym-rsi` retains the incumbent when a non-final validation round ties. A feasible tie may advance only in the final search round so the holdout promotion gate can decide it.

`policy.parameter-agent` invokes `evaluator.inferencebench` directly for each candidate, serially. A confirmed, cleaned startup failure records a failed evaluation (Measurement) and rejects that candidate. SDK measurement failures, cancellation, incomplete collection or unconfirmed cleanup stop the experiment. A failed baseline cannot seed the search. With its default `selector.inference`, the Policy can retain an improved candidate before all performance targets are met. Its output keeps the incumbent `candidateRef` and `measurementRef`; `candidateFeasible` reports whether it satisfies the configured constraints, including when `status` is `no-feasible-configuration`.

## Loop components

| Role          | Built-in component                                         | Purpose                                                                                                                  | Typical use                                                                             |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Application   | [`application.harness`](#application)                      | Manage file versions and execution instances of the [Harness](harness-delivery.md).                                      | Optimize prompts, skills, and Agent code.                                               |
| Application   | [`application.files`](#application)                        | Manage a content-addressed candidate file tree for external evaluation.                                                  | Evolve resource or source candidates evaluated by Gym or another external evaluator.    |
| Application   | [`application.inference`](#application)                    | Manage inference configuration versions and service instances.                                                           | Tune batching, concurrency, and other service parameters.                               |
| Application   | [`application.kernel`](#application)                       | Manage Triton-Ascend and Ascend C source versions and evaluation workspaces.                                             | Optimize NPU kernel code.                                                               |
| Proposer      | `proposer.agent`                                           | Use a model to edit files based on optimization goals and execution evidence.                                            | Improve prompts, skills, or code.                                                       |
| Proposer      | `proposer.operator`                                        | Generate and repair kernel candidates using source analysis, evaluation, or profiling results.                           | Improve kernel implementations iteratively.                                             |
| Proposer      | `proposer.grid`                                            | Generate parameter combinations from predefined values.                                                                  | Search a small parameter space with a finite set of choices.                            |
| Proposer      | `proposer.optuna`                                          | Propose parameter combinations through Optuna and receive evaluation feedback.                                           | Tune parameters iteratively within a limited budget.                                    |
| Proposer      | `proposer.pareto-evolution`                                | Evolve prompt modules through reflective proposals, Pareto sampling, and ancestry-aware crossover.                       | Optimize prompts using feedback and selection tasks.                                    |
| Evaluator     | `evaluator.agentbench`                                     | Run Agent benchmark tasks and save scores and execution evidence.                                                        | Assess changes to prompts, skills, or code.                                             |
| Evaluator     | `evaluator.inferencebench`                                 | Benchmark inference services and measure throughput, latency, and other metrics.                                         | Compare the performance of service configurations.                                      |
| Evaluator     | `evaluator.operatorbench`                                  | Use the Evaluator SDK to check correctness, measure latency, and optionally collect profiling data.                      | Check whether kernel changes are correct and faster.                                    |
| Evaluator     | `evaluator.gym` (`mode: evaluate`)                         | Stage or upload a `candidate-tree/v1` candidate and digest to Gym and record its measurements.                           | Measure resource or source candidates on Gym training or validation splits.             |
| Evaluator     | `evaluator.gym` (`mode: promote`)                          | Compare frozen candidate and incumbent holdouts with paired McNemar, statistical power, and regression budgets.          | Apply a release gate after search.                                                      |
| Selector      | `selector.metric`                                          | Compare candidates using specified metrics and constraints.                                                              | Select a better version by success rate, throughput, latency, or other numeric results. |
| Selector      | `selector.inference`                                       | Improve constraint violations before optimizing the primary metric within the targets.                                   | Tune inference performance while retaining useful progress toward latency targets.      |
| Selector      | `selector.artifact`                                        | Use a model to review anonymously presented reports or other deliverables against a rubric.                              | Submit the winning label with `select` and explain the choice in the final reply.       |
| Agent backend | [`agent.pi`](configuration.md#pi-backend)                  | Run proposal generation, content review, experience consolidation, and similar tasks through Pi.                         | Drive optimization with a model service of your choice.                                 |
| Agent backend | [`agent.codex`](configuration.md#native-cli-backends)      | Run proposal generation, content review, experience consolidation, and similar tasks through a local Codex installation. | Reuse an existing Codex login and configuration.                                        |
| Agent backend | [`agent.claudecode`](configuration.md#native-cli-backends) | Run Agent tasks through the local Claude Code CLI.                                                                       | Use native Skills and subagents for editing tasks.                                      |
| Agent backend | [`agent.dsh`](configuration.md#native-cli-backends)        | Run optimization Agent tasks through the official DSH headless CLI.                                                      | Reuse native DSH configuration and tools.                                               |
| Agent backend | [`agent.opencode`](configuration.md#native-cli-backends)   | Run Agent tasks through the local OpenCode V2 CLI.                                                                       | Use native model settings and tools to edit candidate files.                            |
| Agent backend | [`agent.trae`](configuration.md#native-cli-backends)       | Run Agent tasks through the local TRAE CLI.                                                                              | Reuse TRAE model settings and native tools.                                             |

`evaluator.gym` accepts `candidateTransport: directory | upload` (default `directory`).
`upload` sends a deterministic `candidate-tree/v1` ZIP to Gym `POST /candidates` and
submits the returned `candidate_store_ref`; `directory` keeps the local path fast path.
Promotion reports include private `task_outcomes` and `task_families`; `mode: promote`
defaults to `gate: paired-mcnemar`, `alpha: 0.05`, `minDiscordantPairs: 5`,
`minPower: 0.8`, `familyRegressionBudget: 0`, `familyRegressionMinTasks: 5`, and
`overallRegressionBudget: 0`. Missing per-task outcomes never fall back to aggregate
mean promotion. Invalid, incomplete or untrusted holdout reports fail the promotion
call as technical errors; `promote` and `keep-incumbent` are the provider decisions.

`proposer.agent` defaults to `evidenceView: execution`. With `evidenceView: training`, it provides redacted traces in `context/runs/`, feedback and trace paths in `context/measurements.json`, and metric values and units in `context/metrics.json`. `training-summary` keeps the feedback and metrics with bounded execution previews and projects failed or partially failed items before passing ones when details are truncated. `evidenceMaxBytes` sets an explicit positive byte budget for these views; otherwise the scoped `evidenceBytes` limit or the 60 KiB default applies. Memory and Reflection default to `training`; Harness² explicitly selects `execution` for verifier-blind evolution. See [Evidence](../concepts/architecture.md#evidence).

`selector.inference` uses the same `contract.selector-metrics` interface and configuration fields as `selector.metric`. While constraints remain unmet, it accepts a candidate if no constraint violation increases and at least one decreases. Equal violations require improvement in the primary metric beyond the configured threshold. A satisfied constraint must remain satisfied; once all constraints are met, selection optimizes the primary metric without returning to an infeasible candidate. Constraints marked `prerequisite: true` remain hard requirements and run before the objective comparison. Only complete, comparable measurements with the required metrics can be selected.

`summarizer.operator` records distinct insights submitted through `register_insight` and reads the summary from the final reply.

Each metrics-round summary records the starting conditions, proposed edits and measured outcome in `experience`. Before the next proposal, RSI checks reported edits against the proposal and repair reports in `actionReportRef`, and checks outcomes against the measurements and selector decision. Without a measurement, correctness and latency are unknown.

## Application

An Application initializes candidate versions, validates and commits changes, and acquires and releases instances for evaluation. `application.harness` manages Harness projects for the embedded Evaluator Solver path, `application.files` manages content-addressed resource or source candidate trees for external evaluators such as Gym, `application.inference` manages inference service configurations and instances, and `application.kernel` manages kernel source code and evaluation workspaces.

`application.files` accepts an optional `scope: resources | source`. `source` runs source hygiene checks (private state, links, caches, and credentials) before baseline capture and verification; the external evaluator still owns execution semantics.

`application.kernel` requires `application.config.format` to be `triton-ascend` or `ascendc`. Both formats use the Python `entryFile` in the baseline to expose a callable `kernel_function`. For Ascend C, this adapter builds or loads the implementation and launches the device kernel according to the task's calling convention.

A recorded kernel task accepts `float16`, `bfloat16`, `float32`, `int32`, and `int64` inputs. Declare each input's recorded dtype. The output contract accepts `float16`, `bfloat16`, and `float32`.

`policy.operator-search` loads prompts from `prompts-triton/` or `prompts-ascendc/` according to the kernel format. To override the Proposer or Summarizer prompts, set `bindings.proposer.config.promptsDirectory` or `bindings.summarizer.config.promptFile` in the Recipe.

For Triton, a static work-partition diagnosis can lead to coordinated grid and kernel changes within the Target. For example, remove a loop only if it runs exactly once for every supported call. When optimizing metrics, start from the verified incumbent and use failed attempts as history. When repairing a failure, start from the failed candidate.

### Change scope (Target)

This section configures **which files optimization may change, which operations are allowed, and the limits on file size and each commit**. The built-in `application.harness`, `application.files`, `application.inference`, and `application.kernel` store these rules in a Target file.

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

`memory.experience` runs the Dreaming Policy to consolidate business calls in a project library. Later Agents can receive recommended findings and look up evidence. WikiSkill reviews after `train`. Harness² selects execution material and excludes the selector from delivery. See the [Memory guide](memory.md).

### Reflection

Enable Reflection in the Recipe with `reflection: true` to tune business plugin settings. Operator Search can adjust the history window and similarity threshold before proposals from metrics round 2 onward. A Recipe-specific configuration can grant file edits for prompts and Skills. See the [Reflection guide](reflection.md).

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
