# Architecture and core concepts

English | [简体中文](architecture_zh.md) · [Getting started](../getting-started.md)

ARSI runs experiments that improve agents and AI infrastructure. A search produces **Candidates**, each representing a version of the optimization target. The **Strategy** defines how to search. The Runtime records which Strategy version produced and evaluated each Candidate so that a change to the target can be distinguished from a change to the search method.

## Core concepts

| Component           | Responsibility                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Recipe              | Select the Application and Policy, bind plugins, configure budgets and set dependency permissions.                           |
| Application         | Initialize the target, validate and commit allowed edits, and acquire and release execution instances.                       |
| Policy              | Implement the algorithm in `policy.ts` using ordinary TypeScript functions, branches, loops and promises.                    |
| Strategy            | Group the Policy with its business plugins, bindings, resources, tests and dependencies under a version.                     |
| Runtime and Manager | Load and retire Cordis instances, admit calls, charge budgets, record facts, manage instance leases and publish checkpoints. |

```mermaid
flowchart TB
  Recipe --> R[Runtime and Manager]
  R --> A[Application]
  A --> C[Candidates]
  R --> S[Active Strategy]
  S --> P[TypeScript Policy]
  P --> B[Business plugins]
  B -->|Managed calls| R
  R --> W[Watchdog]
  R --> M[Memory]
  R --> F[Reflection]
  F -->|Checked proposal| N[Pending Strategy]
  N -->|Activation at a safe point| R
  R --> V[Optional independent acceptance]
```

A [Recipe](../guides/configuration.md) can select a built-in Policy by ID or a local Strategy directory by path. YAML remains available for Recipes and static configuration. Executable Policies use TypeScript. Selecting a local directory allows the Runtime to load and execute its code. Enabling Reflection extends this to generated revisions. During an experiment, Strategy code runs inside the worker with the worker’s host permissions.

## Contract, Schema, and Binding

A **Contract** defines the input and output shared by compatible plugins. For example, [`contract.proposer`](../../../src/contracts/plugin-types/proposer.ts) takes a parent Candidate, goal and evidence references and returns a proposal. A **Schema** describes fields, types and constraints. Runtime validation checks actual values against declared schemas.

A **Binding** connects a logical name to an implementation and its configuration. The [Harness² declaration](../../../src/policies/harness2/policy.ts) requires `contract.proposer` for `domainProposer` and defaults to `proposer.agent`. The Recipe can choose a different implementation of that contract.

A Strategy can also define a local business plugin in `bindings.ts`. Local calls can exchange native TypeScript values. An optional `observe` function supplies a compact JSON record for inspection. See [Write a plugin](../guides/writing-plugins.md).

## Candidate, Artifact, and Measurement

| Record                                                      | What it describes                                                                                      |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [Candidate](../../../src/contracts/models/candidate.ts)     | A version of the target with a reference to its content, its parent and the experiment.                |
| Artifact                                                    | An immutable object such as a JSON document, file snapshot, log or trace.                              |
| [Measurement](../../../src/contracts/models/measurement.ts) | An evaluation of a Candidate, including status, coverage, conditions, metrics and evidence references. |

Business Evaluators provide feedback for search and can be added, changed or replaced like other business plugins. A Recipe can separately select a locked `evaluationProtocol` for [independent acceptance](../guides/configuration.md#independent-acceptance). The Runtime manages the acceptance evaluator, task splits and disclosure of validation feedback. The protocol is optional. Test scores and hidden tasks remain outside the Strategy’s query interface.

## RuntimeContext

A [TypeScript Policy](../guides/writing-policies.md) receives a [Policy context](../../../src/contracts/typescript-policy.ts) in `run(ctx)`. It can call a binding through `ctx.invoke`, read authorized facts, save artifacts and maintain JSON state. A registered plugin receives a `RuntimeContext` in `execute`. For example, `context.readCandidate(candidateRef)` resolves a Candidate reference. See [Use RuntimeContext](../guides/writing-plugins.md#use-runtimecontext) and the [Runtime service interfaces](../../../src/contracts/runtime/services.ts).

## Sessions and recovery

A **Session** groups execution and experience. A Policy can use one Session per task, batch or trial. Names can repeat. A resumed Session keeps its ID and starts another **Attempt**. An optional **Step** groups related calls and can be nested. Algorithm rounds and stopping conditions belong to the Policy. `ctx.reportProgress` can report counters such as completed trials.

| Coordination point        | Reflection may generate a proposal | Save state | Allow activation |
| ------------------------- | ---------------------------------- | ---------- | ---------------- |
| `ctx.yield()`             | Yes                                | No         | No               |
| `ctx.checkpoint()`        | Yes                                | Yes        | No               |
| `ctx.safePoint()`         | Yes                                | Yes        | Yes              |
| Normal Session completion | Yes                                | Yes        | Yes              |

The trigger and available evidence determine whether generation runs. After a successful handoff the old entry exits and the new `run(ctx)` starts with migrated state. Advance the search cursor before ending the Session. If preparation fails, the current Strategy stays active.

Recovery starts `run(ctx)` again with saved state. Samples, branches and call order can change. `ctx.once` checkpoints a successful initialization result. An interruption before that checkpoint can repeat the initializer. The Manager checks unresolved operations before retrying. A rollback retains spent budget and external file changes. Earlier YAML and segmented TypeScript experiments remain available for inspection only.

## Evidence

Evidence includes saved traces, logs, evaluation feedback and deliverables. The [evidence service](../../../src/runtime/services/facts/evidence.ts) limits access to authorized material.

| View               | Execution evidence                                     | Evaluator feedback                               |
| ------------------ | ------------------------------------------------------ | ------------------------------------------------ |
| `training`         | Redacted traces and files within the evidence budget.  | Authorized measurements, checks and diagnostics. |
| `execution`        | Redacted execution traces and files.                   | Scoring and grading fields are withheld.         |
| `training-summary` | Bounded JSON previews with trajectory excerpts.        | Authorized measurements, checks and diagnostics. |
| `delivery`         | Anonymous deliverable previews for artifact selection. | None.                                            |

Memory and Reflection default to `training`. For verifier-blind evolution, set `evidence: { view: execution }`. The lower-level `context.readEvidence` service and `proposer.agent` default to `execution`.

## Supervision, experience and evolution

The Runtime coordinates three independent mechanisms.

- [Watchdog](../guides/watchdog.md) supervises workers, diagnoses interruptions and coordinates recovery.
- [Memory](../guides/memory.md) indexes Session facts and can publish supported findings to a versioned Global library. Eligible Agents query both on demand.
- [Reflection](../guides/reflection.md) proposes changes to the Policy and its business plugins. Only explicit submission of a checked draft creates a pending revision. The Application, independent acceptance, Watchdog, Memory and Reflection itself stay outside that scope.

Use the [dashboard](../guides/running-experiments.md) to inspect activation decisions, changed files and subsequent calls. A submitted proposal establishes that a change was prepared. A later call under that version shows where the new code ran.

## Execution flow

The [Harness² Policy](../../../src/policies/harness2/policy.ts) organizes search by task. The sequence below follows the domain-specific proposal through validation, evaluation and selection. It omits the parallel invariant proposal and composition for clarity.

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

See the [Proposer contract](../../../src/contracts/plugin-types/proposer.ts), [implementation](../../../src/plugins/proposer-agent/service.ts), and [shared editing configuration](../../../src/plugins/shared/agent-editing/schema.ts).
