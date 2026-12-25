# Adaptive Policy through Reflection and evolving Operation plugins

[简体中文](2026-12-24-adaptive-policy-plugin-evolution-zh.md) · Design for review · 2026-12-24

**Decision.** Any existing Policy can become adaptive when a Recipe grants Reflection permission to develop RSI Operations. Reflection writes the code itself. The Runtime activates the new code, contracts, bindings and remaining flow as one Revision. No additional Policy type, developer Agent or execution engine is needed.

**Status.** The 17 design decisions below define the intended behavior. The interfaces, field names, limits in examples and internal file layout are proposals for review. The baseline is commit `f3faf05f`. This record makes no implementation, evaluation or quality claim.

## 1. One change during an unfinished experiment

Consider [WikiSkill](../../../src/policies/wikiskill/policy.yaml). A training run has finished. Several spreadsheet tasks have valid files but the grader cannot find the expected header. The next step is `propose`. We want a reusable diagnostic that reads permitted training evidence and includes the recurring failure in the next proposal goal.

| Moment           | Action                                                                                                                                                                       | Observable result                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Revision R0      | `train` commits measurement M. Memory updates if its trigger matches.                                                                                                        | The completed call, cost and M stay under R0.                                                                          |
| Before `propose` | Reflection defines `contract.failure-analysis`, writes and tests `failure.analyzer`, requests binding `analyzer` and inserts `diagnose` on the pending side of the boundary. | A draft names R0, M, the execution boundary and the grants. No live binding changes.                                   |
| Activation       | The Runtime checks the entire draft, prepares the Worker and commits R1.                                                                                                     | One durable activation identifies the new flow, contract and plugin artifact.                                          |
| Same iteration   | `diagnose` reads M through a restricted view. `propose` consumes its output.                                                                                                 | Two receipts identify R1. An observation connects the returned diagnosis to the submitted goal. Training has run once. |
| Later            | Validation and selection proceed under the fixed evaluation protocol in this example.                                                                                        | The proposal may still lose. A higher reward is a separate empirical question.                                         |

Proposed additions to the effective `rsi.policy/v1` document are shown below. The two steps belong inside `search`, after the existing `train`. The second replaces the pending `propose` definition. The diagnostic accepts a measurement reference and returns a nonempty `goal` containing the original objective and a bounded diagnostic. Missing evidence must be reported as missing.

```yaml
require:
  analyzer: { contract: contract.failure-analysis }
```

```yaml
- id: diagnose
  type: invoke
  use: analyzer
  with:
    measurementRef: ${{ steps.train.output.measurementRef }}
- id: propose
  type: invoke
  use: proposer
  with:
    parent: ${{ state.incumbent }}
    goal: ${{ steps.diagnose.output.goal }}
    evidenceRefs:
      - ${{ steps.train.output.measurementRef }}
```

The plugin changes how RSI proposes improvements. Editing a DSH Skill inside a Candidate continues through the existing Application. Nothing here injects code into a task's DSH environment.

## 2. Decisions and alternatives

| Decisions | Selected approach and reason                                                                                                                                       | Alternative and trade-off                                                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–2       | Develop plugins inside RSI during a run. Keep the Application's target separate so that an optimizer change and a Candidate change can be evaluated independently. | A catalog alone limits the search to prewritten implementations. Installing external RSI plugins autonomously is outside scope.                    |
| 3–4       | The Recipe controls authority. A new Operation may introduce a contract with JSON input and output schemas.                                                        | Limiting authors to existing contracts prevents new roles. Arbitrary actions would require new lifecycle protocols.                                |
| 5–7       | Reflection develops directly. A child process executes generated code and requests authorized services from the Runtime.                                           | A separate developer Agent adds orchestration. In-process loading shares the failure domain. A container executor can use the same protocol later. |
| 8–9       | Validate, load and test before activation. Use actual calls for behavioral evidence. Watchdog diagnoses failures and can request Reflection repairs.               | Mandatory replay needs representative inputs and effect isolation. Automatic A/B evaluation spends extra budget and lacks a universal metric.      |
| 10–12     | Fix Application, Reflection and Watchdog implementations. Give new Operations a common ceiling. Require separate grants for existing bindings.                     | Self-modifying recovery and migration of live Application instances complicate recovery. Reserving all future names constrains invention.          |
| 13–15     | Seed a workspace from source or start fresh. Use the same build for both. Copy shared code privately when needed. Use only preauthorized packages.                 | Editing shared files in place affects other bindings. Unrestricted dependency resolution makes reproduction harder.                                |
| 16–17     | Export an individual plugin or a complete strategy using one artifact format. Extend Reflection for all Policies.                                                  | A wrapping `policy.adaptive` would introduce a second integration path for each existing Policy.                                                   |

The Runtime, Manager, compiler, Worker host, permission checks and recovery supervisor stay outside the editable surface. A rollback never modifies the repository or a different experiment.

## 3. Current boundaries and proposed ownership

| Existing implementation                                                                                                                                                                                                 | Required extension                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Recipe](../../../src/contracts/recipe.ts) and [Reflection targets](../../../src/contracts/runtime-evolution.ts) declare the experiment and allowed edits.                                                              | Lock execution grants separately from edit grants. Preserve existing behavior when neither is present.                                                          |
| [Policy.withBody](../../../src/runtime/policy/policy.ts) reuses the existing requirements. [StrategyEvolution](../../../src/runtime/evolution/strategy.ts) exposes flow, State, triggers and restoration.               | Add a checked plugin change set to the draft. Construct effective requirements against an experiment-local contract resolver before compiling the whole Policy. |
| [Registry](../../../src/runtime/registry/index.ts) registers definitions and checks contracts. [Instances](../../../src/runtime/manager/instances.ts) manages their lifetime.                                           | Resolve a binding to a built-in or a host proxy pinned to an artifact. Keep startup registrations immutable.                                                    |
| [Reflection](../../../src/runtime/evolution/reflection.ts), [continuation](../../../src/runtime/policy/continuation.ts) and [activation](../../../src/runtime/evolution/activation.ts) check drafts and publish switches. | Include the effective contracts, bindings and artifact identities in validation, continuation, persistence and restoration.                                     |
| [Calls](../../../src/runtime/manager/calls.ts), [budget](../../../src/runtime/manager/budget.ts) and [Watchdog](../../../src/runtime/watchdog/supervisor.ts) own receipts, charges and recovery.                        | Mediate each service request, associate it with its actual caller and expose a bounded repair action.                                                           |
| [Strategy export](../../../src/runtime/evolution/portable.ts) and [import](../../../src/runtime/loaders/strategy.ts) expect compatible registered plugins.                                                              | Carry the transitive set of referenced dynamic artifacts and reconstruct local bindings on import.                                                              |

Keep a single `rsi.recipe/v1` loader and `rsi.policy/v1` compiler. A plugin edit cannot change the base Policy ID, public input, configuration or result schemas, partial result contract, Application, delivery pointers or original required contract identities.

The two source paths converge before the first edit. Only the activated Revision selects the artifact for a business call.

```text
                         Reflection
                             │
    Source copy → Plugin Workspace ← Empty source
                             │
                       Build + checks
                             │
                      Plugin Artifact
                             │
  Policy + State + bindings ─┼─ triggers + resources
                             │
                       One Revision
                             │
  Manager → Plugin Executor → Worker → Runtime API
```

## 4. Authorization and proposed configuration

Use two checks. **Execution** determines what a loaded plugin may request, including one imported with Reflection disabled. **Editing** determines which changes Reflection may propose. The Manager locks the resolved grants at startup. An artifact can declare requirements but cannot grant them.

The following are proposed fragments for an otherwise complete WikiSkill Recipe and its Reflection file. Existing releases do not accept these new fields. Values illustrate one experiment.

```yaml
# recipe.yaml
schemaVersion: rsi.recipe/v1
id: office-adaptive
policy: { id: policy.wikiskill }
reflection: { configFile: ./reflection.yaml }
watchdog: { mode: repair }
pluginRuntime:
  maxAddedBindings: 3
  workerTimeoutSeconds: 120
  maxRepairAttempts: 2
  npm:
    decimal.js: '10.4.3'
  added:
    evidence: training-summary
    services: [readEvidence]
    invoke: []
  bindings:
    proposer:
      evidence: training-summary
      services:
        [readEvidence, readCandidate, applicationMetadata, proposeCandidate]
      invoke: [agent]
```

```yaml
# reflection.yaml
trigger: { on: before-step, step: propose, every: 1 }
evidence: { view: training-summary, includeSteps: [train, propose] }
targets:
  policy: true
  state: true
  plugins:
    create: true
    bindings:
      proposer: [modify, replace]
```

| Field or rule                                  | Proposed validation and effect                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pluginRuntime`                                | Absent means no dynamic execution. A named execution grant is required for each existing destination. `added` covers only bindings absent from the original Policy. Empty service and invocation lists grant nothing.                                                                                           |
| `targets.plugins`                              | Absent means no code edits, including with `reflection: true`. `create` authorizes new Operations and subsequent edits to those additions under the common ceiling. New dependencies and calls also require `targets.policy`. State, triggers, resources and tunable fields retain separate permissions.        |
| `bindings.<name>`                              | `modify` permits an implementation revision of the current plugin. `replace` permits a different implementation of the same required contract. The target's grant applies even to an artifact created elsewhere. Unknown names, duplicate actions, contradictory exclusions and protected targets fail at load. |
| `maxAddedBindings`                             | Nonnegative integer. Count distinct added aliases across the effective Policy, including imports. Reject an excess before build. Built-in replacements do not consume new slots. Count limits do not replace time or spending limits.                                                                           |
| `workerTimeoutSeconds` and `maxRepairAttempts` | Require a positive integer timeout for dynamic execution. Bound calls by the earliest applicable deadline. Repairs default to zero unless a nonnegative cap is supplied and Watchdog repair mode and Reflection are enabled. Count requests durably per incident.                                               |
| `npm`                                          | Map of approved package names to exact versions. Default empty. Resolve using the experiment's package policy and lock the dependency graph before plugin development.                                                                                                                                          |
| `evidence`, `services` and `invoke`            | Grant a permitted evidence projection, named host operations and named downstream bindings. Unknown services, references or evidence views fail validation. An absent evidence grant allows no evidence reads.                                                                                                  |

The example allows a new diagnostic to read training summaries and prevents it from calling the Agent. The existing Proposer has a separate Agent grant. A generated plugin cannot widen access through another binding, a different name or a new contract. Check every call against the active scope, authorized data and destination. Pin the binding graph for the duration of a call and reject recursion.

Proposer, Memory, Selector, Evaluator, business Agent and custom Operations are eligible. For Memory use a dedicated `memory` target resolving to the enabled Memory implementation, outside Policy `require`. Its trigger, consumers, version store and activation rules remain Runtime-owned. Changing the business Agent must leave the Agent used for Reflection and Watchdog pinned to the startup implementation and settings. Block reassignment of protected roles, including indirect aliases and shared resource edits.

A code grant alone does not grant access to credentials, hidden measurements or unrestricted configuration. Preserve protected configuration by reference and allow only authorized configuration edits. Validate any new nonsecret initialization fields against the destination schema and grant. Keep grants for standard bindings separate from changes to the control flow. A study that requires fixed grading must also protect its evaluator, selection rule, datasets and validation path. Mark changed measurement protocols as distinct for comparison.

## 5. One plugin model and one build

A **contract** is the public I/O shape. An **implementation** owns its configuration schema and logic. A **binding** gives a contract a local name, implementation and configuration. A **plugin artifact** is an immutable implementation version. A **Revision** binds an entire strategy to exact artifacts. Multiple bindings may reuse code without sharing configuration, a Worker or effective permissions.

| Intent  | Initial contents                                                                                    | Commit rule                                                                                                                       |
| ------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Add     | Empty workspace or authorized template. Declare a new Operation contract or reuse a compatible one. | Create a fresh binding and `require` entry together with its consumer. Reserved names, collisions and unused additions fail.      |
| Modify  | Start from the active implementation's editable source snapshot.                                    | Keep the binding, logical plugin ID and contract. A new artifact digest identifies the changed implementation.                    |
| Replace | Start from scratch, a permitted source copy or an imported artifact.                                | Keep the destination binding and required contract. Verify both the implementation configuration schema and any `binding_schema`. |

Use the existing [PluginContract](../../../src/contracts/contract.ts) with `id`, `input_schema` and `output_schema`. Keep `configSchema` on the [OperationDefinition](../../../src/contracts/operation.ts). Editing or replacing an implementation requires equal contract ID **and** schema digest. For different I/O, add a fresh contract ID and binding, then explicitly rewire authorized future consumers. No reinterpretation of earlier outputs. Reject incompatible reuse of an ID on rollback or import.

For example, `contract.ts` in the analyzer workspace would provide the following contract data via `defineContract`. The manifest contains the checked data so that resolution never requires a host-side code import.

```yaml
id: contract.failure-analysis
input_schema:
  type: object
  additionalProperties: false
  required: [measurementRef]
  properties:
    measurementRef: { type: string, minLength: 1 }
output_schema:
  type: object
  additionalProperties: false
  required: [goal]
  properties:
    goal: { type: string, minLength: 1, maxLength: 2000 }
```

The distinction between `modify` and `replace` is source lineage and implementation identity. A grant to edit code permits substantive algorithm changes. To freeze grading behavior, withhold both grants on that binding.

The proposed draft contains `plugins/changes.json` alongside `policy/flow.json` and any authorized State, trigger or resource files. Each change declares its action, binding, expected prior identity if present, implementation ID, contract reference, requested services, configuration and workspace reference. The Runtime resolves the prior identity against the locked parent. A binding may appear only once. A restore request must be the only edit. Existing `draftId` checks cover parent, boundary, evidence and grants.

```text
plugins/analyzer/
  contract.ts      # New contracts only
  schema.ts        # Implementation configuration
  service.ts       # Behavior and lifecycle
  index.ts         # OperationDefinition
  internal/        # Optional private copies of shared code
  tests/           # Local tests with fixtures or mocks
```

1. **Materialize.** The Runtime exposes authorized source as a copy in an experiment-owned workspace. A registered JavaScript object does not imply editable TypeScript. Require a matching, versioned source snapshot for `modify`. Without one, report the missing source and allow a separately authorized reimplementation. Never patch the checkout.
2. **Resolve imports.** Preserve the source layout or resolve internal imports through a locked mapping. For example, [proposer.agent](../../../src/plugins/proposer-agent/service.ts) uses shared Agent editing code. A private change copies the necessary modules into `internal/` and redirects only this workspace's imports. Keep public contracts and host services fixed. Validate paths and reject escapes, symlinks, unresolved imports and unapproved external packages.
3. **Build once per input identity.** Pin the worker API, TypeScript and Node versions, build flags, approved shared modules and package lock including transitive versions and integrity. Reuse an immutable dependency cache by lock and platform. Use the repository's pinned pnpm with separate experiment storage. No changes to repository manifests, autonomous package installation or package lifecycle scripts from generated projects.
4. **Seal.** Store the canonical manifest, source tree including private modules and tests, dependency lock, declarative contract and configuration schemas, required services, entrypoint, build identity and output digests. Reference immutable blobs by digest. Keep validation results, provenance and approval scope outside reusable code. The host validates JSON data extracted in the Worker and never imports generated TypeScript or JavaScript into the Manager.

A semantic no-op produces no new activation. Failed workspaces are released after retaining bounded diagnostic evidence. The Runtime verifies the final captured bytes even if an earlier preview passed.

## 6. Worker protocol and authority

`PluginExecutor` is the host's lifecycle boundary. The first executor launches a child process. A future container executor must implement the same operations and message protocol. Existing built-ins keep their current execution path until a dynamic version is bound.

```text
Policy → Manager → binding proxy → Plugin Worker
             ↑                          │
             └── scoped service request ─┘
```

A proposed protocol uses versioned JSON messages over a dedicated IPC channel. Every message carries a session ID, request ID, kind and payload. Execution messages also carry the call and attempt IDs. The host associates the session with one experiment, binding, plugin digest and Revision. It derives authority from that association, never from claims in a payload.

| Exchange                     | Required behavior                                                                                                                                                                                                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `load → ready`               | Verify the expected artifact, protocol, definition and schemas. Reject incompatible or conflicting declarations before registration.                                                                                                                                          |
| `create → ready`             | Instantiate with validated configuration and a restricted services proxy. Initialization cannot publish business effects. Bind a prepared instance to a single activation context.                                                                                            |
| `execute → result / error`   | The Manager admits the call before dispatch. Validate input and output using the pinned contract. Return a typed failure for malformed responses. A successful process exit alone is insufficient.                                                                            |
| `request → response / error` | Correlate each nested request with its live parent. Resolve approved reads, application operations or invocations through the host. Record side effects with durable request identities. Reject stale sessions, duplicate writes, unauthorized refs, cycles and late results. |
| `cancel / dispose → closed`  | Propagate cancellation to nested calls and leases. Bound shutdown, terminate an unresponsive process and release handles. A crash after dispatch may have an unknown outcome.                                                                                                 |

Use a separate prepared Worker per active dynamic binding, version and data scope. Pin outstanding leases to their original instances. Retire old Workers after their calls finish. Limit message sizes, outstanding requests and diagnostics, redact secrets and keep logs off the protocol channel.

The child receives a proxy for the allowed subset of [Runtime services](../../../src/contracts/runtime/services.ts). Raw FactStore writes, unrestricted artifact lookup, event listeners, credentials and executable callbacks cannot cross IPC as ambient capabilities. Pass scoped handles for input resources, tool deliveries and leases. For each role, define the host operations it needs.

- For the analyzer, accept only references from the permitted training projection, even if a validation measurement ID is supplied. Enforce data scope on values forwarded by the Policy as well as on direct reads. Reject forbidden flows when their provenance cannot be established.
- For a Proposer, route Agent requests through `invokeAgent` and candidate submissions through the Application's validation and commit path. `proposeCandidate` denotes that host operation. The host owns tool validation and confirms returned references.
- For Evaluators, the host acquires and releases permitted instances, validates measurements and owns their IDs and charges. For Memory, the host validates a proposed resource tree and owns version publication. For a business Agent, retain host tool, session and delivery checks. For Selectors, validate returned references against the admitted comparison.
- For an existing source copy, adapt the required context methods to the proxy. If a callback or host API has no supported equivalent, reject the draft with the offending method. Falling back to unrestricted host execution is forbidden.

**Trust boundary.** A child process provides lifecycle and failure separation. The proposed IPC checks constrain Runtime-mediated operations. They cannot guarantee isolation of host files, network, CPU or memory. Generated code, its tests and imports must be treated as executable code under the worker account. Use a minimal environment and dedicated working directory. Environments requiring hostile-code containment need external isolation before enabling this feature.

## 7. Validation, switching and recovery

### Before activation

Reflection uses its existing editing session to write code, author tests, inspect failures and repair the draft. Extend the current inspection, diff and validation views with implementation changes and grant diagnostics. Keep a pure preview separate from executing tests. Only a Runtime-owned build request may launch a validation Worker.

1. Check the draft identity and edit grants, paths, limits, dependencies and protected roles. Type-check the complete workspace. Validate host-extracted schema data and check each contract, configuration and dependency.
2. Load and initialize a disposable Worker. Run the supplied tests with fixtures or mocked services and enforce host-owned checks for the handshake, invalid input/output, requested permissions and shutdown. Tests receive no live business services. Record failures and elapsed time. No historical replay, sandbox trial or A/B evaluation is required.
3. Resolve new requirements in a private registry view keyed by experiment and Revision. Compile through the existing compiler. Check dataflow, active scopes, State extensions, trigger targets, evidence filters and delivery. Reject unsupported callbacks and any change that invalidates an outstanding obligation.
4. Prepare fresh instances from the exact sealed artifacts. Recheck parent, boundary, deadlines and grants. A rejected, cancelled or expired draft cannot alter the active bindings. Keep its reason and any confirmed usage.

### One commit point

Persist the full immutable Revision before switching. Its identity covers the parent, evolution event, effective Policy and requirements, contract digests, State declarations and initialization, triggers, resources, binding configurations, artifact map and continuation. The definition lock keeps the base identities, grants and build inputs. Publish one activation record guarded by the expected parent. Both the next Policy frame and binding resolver must observe that same record.

| Interruption                               | Required outcome                                                                                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before publication                         | Release prepared instances. R0 remains active even if R1 blobs exist.                                                                                |
| Publication acknowledgement lost           | Read the durable activation and compare identity before retrying. Block if the winner cannot be established.                                         |
| After publication, before in-memory switch | Rebuild R1 from the activation and checkpoint before dispatch. Verify every blob and locked dependency. Missing or altered content blocks execution. |
| During an old call                         | Its receipt and leases keep R0. No completed call is repeated merely to match R1.                                                                    |

Keep the current continuation rules. In a serial `before-step` boundary a new step on the pending side can run immediately. A step on the completed side waits for a future visit. Do not move a completed step across the boundary, change an active branch or switch inside concurrent work. Memory runs before Reflection when both match. Changed triggers start at the next boundary. State additions initialize once. A rollback selects the earlier field view while retaining committed values.

### Business failure and repair

Extend the [Watchdog decision schema](../../../src/plugins/watchdog-agent/schema.ts) with a proposed `request-repair` decision carrying the incident, failed Revision, attempt, evidence and requested scope. Its current decisions are `continue`, `retry` and `blocked`. Watchdog diagnoses. The fixed Reflection implementation edits. The Runtime alone publishes a repair or rollback.

| Finding                                                   | Decision                                                                                                                                                              |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Infrastructure failure with a confirmed retryable outcome | Use the existing bounded retry path. Do not rewrite the plugin solely because a service was unavailable.                                                              |
| Confirmed code or configuration defect                    | In `repair` mode, request an incident-scoped Reflection outside the normal trigger cadence. Use the same grants, filtered evidence, validation and remaining budgets. |
| Unknown completion or external write                      | Pause dispatch. Reconcile the call receipt, delivery and external evidence. Resume a confirmed result, retry only confirmed safe work, otherwise remain blocked.      |
| Repair fails or budget runs out                           | Restore the most recent compatible committed ancestor as a new activation if continuation is safe. If no such ancestor exists, report the blocking obligation.        |
| Automatic repair unavailable                              | Respect `watchdog: false` and `basic` mode. Neither permits a code rewrite. Propagate or report the known failure through existing recovery behavior.                 |

Persist the incident key, repair count and resulting Revision before re-entry. A repair of the same failed step stays in the same incident. Never recursively repair the repair mechanism. A retry after a code change gets a new attempt linked to the failed call and new artifact. Reuse already committed child effects only when the request and authorized scope still match. No refund of spent tokens, operations or wall time. A low reward alone is training feedback.

## 8. Export, import and observability

Use the same self-contained artifact directory for both export modes. The following paths are proposed. They contain portable data and source, with no experiment-local store references.

```text
optimized-strategy/
  strategy.json
  plugins/<digest>/
    plugin.json
    src/
    tests/
    dependencies.lock
```

- **Whole strategy.** Extend `arsi reflection export` and `policy.package`. A strategy carrying code needs an explicit package format revision. Keep existing `rsi.strategy/v1` for strategies with no dynamic content. The new manifest identifies the registered base interface, added requirements, effective bindings, resources, flow, State, triggers and plugin digests. Include each distinct referenced artifact once. Local `policy.revision` reuse applies the same validation.
- **One plugin.** Select a committed Revision and binding, then export the directory under its digest independently. A proposed `bindings.<name>.package` accepts a relative directory in place of `plugin` for a contract required by the destination Policy. The receiving Recipe supplies configuration and grants. A custom contract must be available to the compiler before the Policy resolves its requirements. Importing one plugin does not add a step automatically.
- **Fresh experiment.** Verify manifest digests, paths, declared capabilities, allowed dependencies and base compatibility before loading code. Rebuild from source against locked inputs, validate and record the destination build identity. A digest verifies content, never trust or authorization. Reject missing dependencies, unresolved service targets, incompatible contracts or insufficient grants before the first task. Reinitialize State. Do not import raw evidence, credentials, prior permissions, budget usage, checkpoints, Memory or host paths. Require explicit Reflection enablement for further edits.
- **Resume.** Use the committed source, executable identity and locks for that experiment. A newer local package must not replace a pinned artifact. A cache miss may be rebuilt only if the expected identity is reproduced. File-only resource application must reject code-bearing changes rather than write source into the checkout.

Expose the parent and active Revision, binding changes, contract and implementation digests, test and build results, grants used, associated receipts, repair incidents and rollback causes in the existing CLI and Dashboard history. Display proposal, activation, loading, delivery and observed use as distinct events. A missing observation remains unknown. Show actual and unknown costs separately. Keep protected data out of logs, exported artifacts and diagnostic text.

## 9. Proposed rules for cases raised in review

The following choices make the agreed boundaries precise. They are recommendations for the initial implementation and remain open to review.

| Case                                         | Proposed rule and consequence                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Fixed grading with an editable Policy        | Treat the user-supplied evaluation protocol as the independent reference. In the example, keep a fixed list of tasks, comparison keys and selection rules outside the editable draft. Check actual evaluation and selection receipts against that list before counting a run as comparable. A skipped gate or changed task set invalidates the comparison. Use a separate frozen evaluation for the final result. `targets.policy` alone cannot guarantee a particular grading path. |
| One Evaluator serves several data splits     | Resolve the scope from the trusted task assignment before dispatch. Separate training, validation and test Workers, sessions, writable directories and handles. Reject mixed or unknown splits when separation is required. Keep held-out results out of Reflection and repair evidence. This limits accidental carry-over. The trust boundary in section 6 still applies.                                                                                                           |
| A plugin calls another plugin                | `invoke` grants entry to a named target. It grants no additional downstream effects. Intersect the caller's remaining service, data and target grants with each callee's grants at every hop, including built-ins. If an analyzer can call a Proposer but lacks permission to call its Agent or commit a Candidate, deny those effects. Check declared requirements up front and actual requests at dispatch.                                                                        |
| A repair would remove the failing step       | Pin the failed invocation's binding, contract, step path, input and previously completed work. Repair may update the failed implementation or its authorized configuration only. A flow rewrite requires a normal Reflection boundary. If a safe fallback would discard the obligation, stop for reconciliation.                                                                                                                                                                     |
| An imported strategy replaces the only Agent | Resolve and pin the trusted recovery Agent from startup registrations and the destination Recipe **before** applying dynamic overrides. If unavailable, require an explicit trusted Agent for enabled Reflection or Watchdog. Reject startup if an enabled recovery path would depend on generated code.                                                                                                                                                                             |
| Parallel `foreach` is partially complete     | Resume incomplete items under their original Revision using receipts. Wait for a serial boundary before activating a change. If a required item cannot finish under that Revision, keep the incident blocked. Do not silently mix versions in that block or replay committed siblings.                                                                                                                                                                                               |

## 10. Acceptance criteria

All rows below are **planned checks**. Passing documentation checks does not verify dynamic execution.

| Case               | Evidence required                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Compatibility      | Existing Recipes retain their behavior. Configuration-only Reflection cannot edit code. Dynamic execution without a grant fails before Worker startup.                                                                                                                                                                                     |
| Add during a run   | Reproduce section 1 with a deterministic fixture, then a separately authorized real run. Show the written artifact, matching Worker load digest, dispatch to the new binding and diagnostic content used in the subsequent Proposer call within the same unfinished experiment. Verify exactly one charge for the completed training call. |
| Modify and replace | Copy a Proposer and privately edit a shared helper. Verify unchanged Memory, Reflection and source checkout. Replace it from a blank workspace. Demonstrate the same build path, preserved contract and distinct artifacts.                                                                                                                |
| Invalid draft      | Try a bad schema, missing dependency, failed test, stale parent, incompatible scope and unauthorized alias. No partial activation, leaked process or new business fact.                                                                                                                                                                    |
| Authority          | Deny a hidden measurement, indirect grant escalation, protected Agent replacement, unapproved npm package, forged response and cross-experiment handle. Show that permitted nested calls are charged and cancellable.                                                                                                                      |
| Lifecycle          | Exercise two concurrent experiments with identical binding names, cancellation during preparation, a hung Worker and a crash on each side of publication. Check version isolation, resource release and deterministic resume.                                                                                                              |
| Recovery           | Inject a definitive plugin fault, repair it before the next scheduled trigger and verify the new attempt. Exhaust repairs and verify safe rollback. Inject an unknown external write and show that no duplicate request is sent.                                                                                                           |
| Review cases       | Exercise all six cases in section 9. Show an incomparable run, isolated data scopes, a refused nested effect, an unchanged failed obligation, a pinned recovery Agent and a partial parallel block without replay.                                                                                                                         |
| Portability        | Load the full strategy and one standalone artifact in independent installations. Verify that new grants are required, original state is absent and tampered files fail before execution.                                                                                                                                                   |
| Quality            | Keep a fixed external comparison when the study requires it. Report reward, complete-task success, resource consumption and failures separately. Plugin activation alone proves no quality gain.                                                                                                                                           |

The implementation may choose the IPC transport, compiler packaging and cache layout. The observable contracts, version boundaries, authority checks and recovery outcomes above are the review criteria.

## 11. Verification of this document

On 2026-12-24 the five YAML examples in each language parsed to equivalent values. With the example contract registered explicitly in a temporary Registry, the existing compiler accepted the WikiSkill definition extended with the example requirement and steps. Checks rejected an unregistered contract, an unexpected input field and an empty or overlong goal.

This was a static check against the baseline. It did not load a Recipe with the proposed fields, run generated code, call a model, activate a Revision or test recovery. Section 10 remains the acceptance target for implementation.
