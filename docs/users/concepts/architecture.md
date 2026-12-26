# Architecture and core concepts

English | [简体中文](architecture_zh.md) · [Getting started](../getting-started.md)

arsi (Recursive Self-Improvement) is a pluggable framework for recursive self-improvement experiments on agents and AI infrastructure.

- Configuration specifies the optimization target, execution flow, plugins, and budgets.
- RSI Core runs and manages an Experiment from that configuration, recording its state and results.
- The same RSI Core can run different Experiments with different Configurations.

![Recipe and Policy drive RSI Core through proposal, evaluation and selection. Memory and Reflection use evidence to guide later iterations.](../assets/rsi-architecture-handdrawn.png)

## Core concepts

| Concept             | Responsibility                                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Application         | Manage the optimization object, allowed changes, candidate initialization and commits, and execution-instance acquisition/release.             |
| Plugin              | Implement one public capability such as proposing, evaluating, selecting, maintaining Memory, or generating Reflection proposals.              |
| Policy              | Orchestrate calls, state, conditions, loops, and stopping rules using YAML dataflow.                                                           |
| Recipe              | Select an Application and Policy, supply configuration and bindings, and set experiment budgets.                                               |
| RSI Core (Runtime and Manager) | Register plugins and Policies, compile dataflow, and manage facts, budgets, call receipts, instance leases, revision activation, and recovery. |

A **call receipt** records a call and its outcome so the Manager can check what happened during recovery. An **instance lease** gives a caller temporary use of execution resources for a candidate until the instance is released.

## Contract, Schema, and Binding

> Contract, Schema, and Binding decouple a Policy from concrete plugin implementations, making it easier to swap plugins, adjust configuration, and reuse the same flow in experiments with different plugin implementations.

A **Contract** specifies the inputs and outputs shared by a class of plugins, using schemas to define their fields, types, and constraints. Each plugin provides the logic that turns inputs into outputs.

- A plugin declares the [public contract](../../../src/contracts/plugin-types/index.ts) it follows. The Runtime validates inputs and outputs against that contract, allowing the same Policy to switch between plugin implementations that follow it.

- For example, [`contract.proposer`](../../../src/contracts/plugin-types/proposer.ts) defines a parent candidate, goal, and evidence references as inputs, and a candidate reference and change details as outputs.

A **Schema** describes fields, types, required values, and value constraints. Schemas can be declared in JSON/YAML or defined directly as TypeScript objects; both use JSON Schema rules.

- The Runtime uses schemas to validate actual data, while TypeScript types provide compile-time checks.
- Common Schema categories:

  | Schema                                  | Owner                          | Purpose                                                                       |
  | --------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------- |
  | Plugin input/output                     | Public contract                | Define the data exchanged with every implementation of that capability.       |
  | Plugin configuration                    | Concrete plugin implementation | Define settings accepted by that implementation, including declared defaults. |
  | Policy input/configuration/state/output | Policy                         | Define the data accepted, maintained, and returned by the flow.               |

A **Binding** connects a logical name in a Policy to a registered plugin implementation and its configuration. Its `config` field supplies the implementation's settings.

- For example, `require.domainProposer` requires `contract.proposer`. This action can use `proposer.agent` to generate proposals with a model, or a custom plugin that follows the same contract and generates proposals from rules, without changing the Policy flow.

## Candidate, Artifact, and Measurement

The flow passes optimization objects and results through shared data models:

| Concept     | Meaning                                                                                                                                                                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Candidate   | A version of the optimization object. It links to that version's saved files or configuration and records its parent candidate and experiment.<br>The Application initializes and commits candidates; the Manager owns the candidate records. |
| Artifact    | Immutable saved content, such as a JSON document or file-tree snapshot. Candidate files and evidence content can be stored as artifacts.                                                                                             |
| Measurement | An evaluation record associated with a candidate, including execution status, coverage, evaluation conditions, metrics, and evidence references.                                                                                              |

Steps pass identifiers such as `candidateRef`, `artifactRef`, and `measurementRef` to locate candidate records, saved content, and evaluation records. See the [Candidate model](../../../src/contracts/models/candidate.ts) and [Measurement model](../../../src/contracts/models/measurement.ts) for their data definitions.

## RuntimeContext

A **RuntimeContext** is a plugin's entry point to Runtime services, passed to each Application action handler or operation's `execute`. It provides information about the current experiment and call, cancellation signals, and services for reading data, managing workspaces, and calling other plugins.

For example, `candidateRef` identifies a candidate record, which a plugin reads through `context.readCandidate(candidateRef)`. See [Use RuntimeContext](../guides/writing-plugins.md#use-runtimecontext) and the [Runtime service interfaces](../../../src/contracts/runtime/services.ts) for the full API.

## Evidence

**Evidence** is material saved during execution, such as traces, logs, and deliverables. It supports later analysis, learning, and selection. The Runtime supplies different input content based on the evidence view a plugin declares:

| View | Execution evidence | Evaluator feedback |
| --- | --- | --- |
| `training` | Full redacted traces and files, subject to the evidence budget. | Authorized measurements, metric definitions, checks and diagnostics. |
| `execution` | Full redacted traces and files. Use for verifier-blind runs. | Scoring and grading fields are withheld. |
| `training-summary` | Bounded JSON previews, including the head and tail of trajectories. | Authorized measurements, metric definitions, checks and diagnostics. |
| `delivery` | Anonymous previews of deliverables for artifact selection. | None. |

Memory and Reflection default to `training`. Set `evidence: { view: execution }` for verifier-blind evolution. The lower-level `context.readEvidence` service and `proposer.agent` default to `execution`.

Plugins can use [Runtime evidence services](../../../src/runtime/services/facts/evidence.ts) to provide input to optimization models. See [writing plugins](../guides/writing-plugins.md) for the read interface and limits.

## Plugin self-evolution

Memory consolidates findings in a named project library and provides recommendations and lookup tools to eligible Agents. Reflection revises selected plugin resources. Policies and Recipes can select external files for triggers, evidence and targets.

Follow the [Memory guide](../guides/memory.md) and [Reflection guide](../guides/reflection.md) for configuration and how updates affect later execution. See [built-in components](../guides/built-in-components.md) for available implementations.

## Execution flow

```mermaid
flowchart TB
  R[Recipe] --> M[Manager]
  P[Policy] --> PR[Policy Runtime]
  PR --> M
  M --> A[Application]
  M --> B[Business plugins]
  B --> AG[Agent backend]
  B --> E[Evidence services]
  B --> A
```

In the [Harness² Policy](../../../src/policies/harness2/policy.yaml), `domainProposer` proposes domain-specific improvements using the `proposer.agent` plugin by default. The diagram shows the main calls from initialization through evaluation and selection:

```mermaid
sequenceDiagram
  autonumber
  participant Core as RSI Core
  participant App as Application
  participant Proposer
  participant Agent as Agent backend
  participant Evaluator
  participant Selector

  Note over Core: Recipe specifies the Policy,<br/>tasks, and plugin configuration
  Core->>App: Initialize
  App-->>Core: Initial candidate

  Core->>Proposer: domainProposer<br/>Candidate, goal and evidence
  Proposer->>Core: Read candidate files<br/>and authorized execution records
  Core-->>Proposer: Candidate files and execution records
  Proposer->>Core: Invoke Agent with the project
  Core->>Agent: Request file changes with relevant findings and lookup tools when eligible
  Agent->>Agent: Edit the candidate copy
  Agent-->>Core: Finish with an optional explanation
  Core-->>Proposer: Saved file snapshot and explanation
  Proposer->>Core: Submit changes (commit)
  Core->>App: Commit and validate changes

  break Change validation fails
    App-->>Core: Reject submission
    Core-->>Proposer: Commit failed
    Proposer-->>Core: Proposal failed, stop this call
  end

  alt Valid changes
    App-->>Core: New candidate and diff references
  else No changes
    App-->>Core: Original candidate
  end
  Core-->>Proposer: Commit result
  Proposer-->>Core: Proposal result

  Core->>Evaluator: Evaluate candidate
  Note over App,Evaluator: Evaluator acquires and releases instances through RSI Core
  Evaluator->>Evaluator: Run tasks and save evaluation results
  Evaluator-->>Core: Measurement reference

  Note over Core: After all candidates have been evaluated
  Core->>Selector: Compare deliverables
  Selector-->>Core: Selected result
```

RSI Core in the diagram includes the Policy Runtime and Manager. The Policy Runtime follows the Policy to advance the flow; the Manager checks budgets and saves candidates, evaluation results, and call records.

See the [Proposer contract](../../../src/contracts/plugin-types/proposer.ts), [implementation](../../../src/plugins/proposer-agent/service.ts), and [shared editing configuration](../../../src/plugins/shared/agent-editing/schema.ts).
