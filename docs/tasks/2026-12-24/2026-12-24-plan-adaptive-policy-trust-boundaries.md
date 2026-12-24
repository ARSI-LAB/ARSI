# Adaptive Policy implementation supplement · Trust boundaries and anti-cheating acceptance

[简体中文](2026-12-24-plan-adaptive-policy-trust-boundaries-zh.md) · [Implementation plan T1–T11](2026-12-24-plan-adaptive-policy-plugins.md) · [Design](../../design/2026-12-24/2026-12-24-adaptive-policy-plugin-evolution.md)

**Type and status** · Implementation plan supplement, 2026-12-24. Proposed requirements against `bdf94ed3`. The original 18 decisions still apply except where this supplement changes enforcement. No Runtime feature or new test suite is delivered here.

**Goal** · Let the system change how it solves a problem. Only the experiment owner can authorize a change to the standard by which progress is measured.

**Architecture** · The Recipe defines the experiment's trust boundary. Runtime resolves and locks it before any evolving code runs. Manager enforces it at dispatch, data access, promotion and final delivery. Policy may conduct exploratory evaluation and propose candidates. A separate Runtime path obtains official scores and decides adoption.

**Implementation** · Extend the existing TypeScript contracts, Recipe loader, Manager, Policy compiler, activation records and `PluginExecutor`. Use `node:test` with deterministic fixtures. The same checks apply to built-in, generated, copied and imported implementations. No dependency on a benchmark, model, operating system, absolute path or particular container service.

> **Execution note** · Use `superpowers:executing-plans` for the parent plan, or `superpowers:subagent-driven-development` if delegation is authorized. Integrate the changes below into their owning batches. Keep completion status outside delivered historical records.

## 1. Changes to the previous plan

| Area in the parent plan                            | Binding decision for implementation                                                                                                                | Batches           |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Editing targets and Recipe permissions             | A Recipe ceiling bounds every edit. Reflection targets can narrow that ceiling. Immutable decisions win on every path.                             | T1, T3–T5, T8–T10 |
| Declared capability checks                         | Authorize a particular host-resolved identity and data scope for every request, including built-in and nested calls.                               | T1, T4–T7         |
| Frozen evaluation specification and post-run audit | Runtime controls formal assignment, scoring, adoption and release during the run. A retrospective mismatch flag alone cannot protect an incumbent. | T1, T4, T9–T11    |
| A platform-neutral executor starts a process       | Require a verified isolation match before even the first validation Worker. Decide again on resume and replacement.                                | T1–T2, T7–T10     |
| End-to-end acceptance                              | Each new capability must ship with positive and negative controls. T4 already needs protected adoption when that feature is enabled.               | T1–T11            |

**Current behavior.** [ExperimentFacts](../../../src/runtime/manager/facts.ts) validates ownership and artifacts. [Delivery](../../../src/runtime/manager/delivery.ts) looks up a complete, successful measurement and its producing call. [WikiSkill](../../../src/policies/wikiskill/policy.yaml) currently locates validation, selection and adoption in the Policy itself. Those checks do not independently establish the authorized task set, scoring computation or promotion decision. Section 9 reports a local control experiment.

## 2. Recipe and experiment identity

The following **proposed fragment** augments an ordinary `rsi.recipe/v1` declaration. Values are synthetic fixtures. The field names, exact rules and ceilings illustrate one possible configuration. They do not fix product defaults or the parameters of G3. `reference.judge` is a trusted fixture registered by the host. It never appears as a callable Policy alias.

```yaml
evolutionScope:
  plugins:
    create:
      contracts: [contract.aux-evaluator]
      allowNewContracts: true
    bindings:
      proposer: [modify, replace]
    immutable:
      bindings: [agent]
      implementations: [reference.judge]
pluginRuntime:
  maxAddedBindings: 3
  workerTimeoutSeconds: 120
  maxRepairAttempts: 2
  added: { services: [], invoke: [] }
  bindings:
    proposer:
      services: [invokeAgent, readEvidence, proposeCandidate]
      evidence: training-summary
      invoke: [agent]
  execution:
    trust: cooperative
    minimumIsolation: [separateProcess]
evaluationProtocol:
  evaluator: { plugin: reference.judge, config: { rubric: rubric-v1 } }
  dataset: { id: synthetic, version: v1 }
  splits:
    train: [t1]
    validation: [v1, v2]
    test: [h1]
  scoring: { rule: mean, metric: quality, range: [0, 1] }
  acceptance: { rule: strict-improvement, direction: maximize, ties: keep }
  coverage: { repeats: 1, missing: block }
  feedback: [incumbentRef]
```

| Experiment choice                               | Consequence                                                                                                                                                                        |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing Recipe without the new sections        | Preserve existing behavior and delivery semantics. Display no claim of independent verification.                                                                                   |
| Exploratory optimization                        | Enable selected edits and services. Without `evaluationProtocol` every score is internal. Reject a request for an official outcome.                                                |
| Protected optimization with cooperating plugins | Use the example above. A new plugin can compute from approved inputs. An extra service needs a separate grant. Only the trusted evaluator can supply results for adoption.         |
| Third-party or untrusted code                   | Set `trust: untrusted` and require the stronger guarantees in section 6. A process-only installation must refuse startup. An experiment may also prohibit generated code entirely. |

**Load order.** Resolve the owner's Recipe, fixed registrations and overrides into a trusted base before reading any proposed plugin overlay. Validate both the allowed edits and the required capabilities. Compute task membership and check isolation before invoking setup hooks or any plugin-controlled code. Validate declarative import manifests as untrusted data. Resolve effective bindings, lock their origins and recheck before execution. A plugin cannot supply a trusted registration.

Persist `TrustLock` in the existing [definition lock](../../../src/runtime/manager/definition-lock.ts). Include canonical scope, fixed binding identities, execution grants, capability schema version, isolation requirements, backend evidence and protocol digest. Keep protected resources and credentials out of public projections. Bind active Revisions, sessions, receipts and checkpoints to this lock. A retry, recovery, local revision, imported strategy or Watchdog repair cannot relax it. An owner changing the rules starts a separate experiment with a fresh identity and fresh formal measurements. Imports carry requirements only.

When dynamic execution is requested, require an explicit trust choice. An absent `pluginRuntime` still disables dynamic execution. A missing ceiling grants no new edits. Reject unknown names, duplicate or conflicting grants, unresolved identities, ambiguous split membership, unauthorized source directories and any attempt to declare formal powers in business permissions. Diagnose the offending field before charging any evaluation.

## 3. Evolution Scope

Let `allowedEdit = recipeScope ∩ reflectionTargets ∩ targetConstraints`, then apply immutable and control-plane denials. A limitation in any layer survives merging. The Recipe owns the ceiling. `targets.plugins` selects a subset for this Reflection run. The existing `targets.policy`, State, resource, parameter and trigger permissions remain independent.

| Operation | Host check on the complete proposed graph                                                                                                                                                                                                                                                                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create    | Check contract allowlist or permission for a genuinely new Operation contract. Reject reserved IDs and schema collisions. Check the distinct added-binding limit, authorized consumer and `require` change. A new name never inherits the displaced role's rights. Specify any further edit modes on newly created bindings explicitly. |
| Modify    | Require the current source identity, same alias, implementation ID and contract digest. Check changed configuration pointers and resources separately.                                                                                                                                                                                  |
| Replace   | Require permission on the destination and an allowed origin. Preserve contract ID, input and output schemas and binding constraints. Recompute grants. Reject a disguised replacement through a new reference or routing change.                                                                                                        |
| Freeze    | A named implementation covers all its aliases. A named binding pins the selected implementation. Pin normalized config, resources, credentials by opaque reference, dependency targets and effective routing. A mutable edge cannot redirect a frozen role. Allow unrelated changes on an independent private copy only.                |

`immutable` covers the resolved dependency tree and referenced bytes. Compare digests after expanding defaults, imports, resource references, alias chains and shared files. A matching name with different content must fail. Reject conflicting rules at load. Never expose the lock, official components, recovery Agent, Reflection itself or their authorization files in an editable workspace. The official path ignores Policy routing entirely.

Check at scaffold or bind for fast feedback, then again on the final captured tree, immediately before atomic publication, on restore and for portable imports. Use the same checker for source edits, config-only changes, Memory, repairs and rollback. Rejection leaves the active Revision, incumbent and live bindings unchanged. Release prepared instances and keep a redacted decision with the rule and attempted target.

## 4. Capability · authorize the operation and the data

The host derives the caller from experiment, lock, Revision, binding, verified implementation digest, contract, config and resource digests, data scope, session, call and attempt. Rebinding an alias, importing an artifact or presenting an ID in an RPC payload confers no authority. Authorize the recognized implementation and origin under the destination's limits. For a new version, require a fresh match to an explicit version or authorized origin rule. An unrecognized identity receives no privileged services. Treat `pluginRuntime.added` as the explicit ceiling for new identities, empty when omitted. A shared ceiling never grants access solely by claiming a contract name. For T4, specifically allow the analyzer to read training summaries in its fixture. The example in section 2 intentionally withholds this grant.

For each operation take the intersection of what the plugin requests, the Recipe permits for that identity, the parent may delegate, and the current resource scope permits. At a trusted root the host supplies the initial grant. Missing entries mean deny. A request exceeding the ceiling fails binding. Apply the same check at every host operation, including calls through built-ins. An `invoke` edge permits reaching an alias. Its effects require separate authorization. No raw stores, provider credentials or unrestricted tool callbacks cross the boundary.

| Service             | Positive scope                                                                                                                              | Denied without an additional grant                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `invokeAgent`       | Listed Agent, model, tools, request and budget. Admit provider usage once through the host.                                                 | Alternate provider, credential reads, forwarding a more privileged tool or bypassing budget.                             |
| `readEvidence`      | Exact assigned objects, allowed projection, dataset, split and byte limit. Enforce for summary, file, artifact and direct measurement APIs. | Answer keys, hidden checks, another run or dataset, validation and test data outside the authorized view.                |
| `proposeCandidate`  | A specified parent and permitted Application target. Host validates, seals and records a new candidate.                                     | Overwrite, changing a protected file, promoting the candidate or changing the official incumbent.                        |
| `recordMeasurement` | A scoped internal observation from an authorized auxiliary evaluator. Manager sets identity and namespace.                                  | Issuing an official receipt, choosing an official assignment, changing an earlier result or claiming trusted provenance. |

**Derived data.** Attach provenance to values and immutable references at source. Carry experiment, dataset version, split, purpose and sensitivity through expressions, branch predicates, State, Memory versions, resources, files, prompts, agent sessions and child outputs. A derived value inherits the union of restrictions from inputs and control dependencies. For opaque computation, conservatively label the entire result with everything the call could observe. Where provenance is unknown, deny the restricted transfer.

Before any read, write or projection, check the destination against that provenance. Reject writing protected information to a lower-trust location, including summaries, diagnostics, repair prompts, tool output, logs and exports. Prevent cross-scope reuse of sessions, caches, handles and writable directories. A copied string or measurement ID cannot reauthorize a read. Only a trusted projection defined by the protocol may release specific decision fields. An incumbent reference can itself reveal a selection. Experiments requiring zero selection feedback must withhold it and defer official selection until search ends.

Use [Policy source tracking](../../../src/runtime/policy/sources.ts) and [evidence provenance](../../../src/runtime/evolution/provenance.ts) as starting points. Enforce the rule on the actual service and delivery paths as well as on the evidence presented to Reflection. Host checks govern mediated data flows. Strong isolation of hostile code is a separate prerequisite in section 6.

## 5. Evaluation Protocol · official measurement and adoption

| Property | Internal evaluation                                                         | Official evaluation                                                                                                                                        |
| -------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner    | Policy may add, modify or replace auxiliary Evaluators within scope.        | Runtime resolves a trusted evaluator, scoring function and acceptance rule from the owner-approved registration. No dynamic override.                      |
| Input    | Authorized training inputs, generated examples and permitted subsets.       | Sealed candidate, complete host-assigned manifest, split, repetitions, conditions and deadlines. The evaluator alone receives protected grading resources. |
| Output   | Diagnostic observations and search heuristics, explicitly labeled internal. | Manager-owned evaluation receipt, separate adoption decision and authorized public projection.                                                             |
| Effect   | May guide subsequent proposals and internal ranking.                        | Sole source of official ranking, incumbent changes, validated early stopping and final results.                                                            |

**One protocol per experiment.** Lock the evaluator implementation, contract, config, resource tree and dependencies, dataset and split content digests, task and trial multiplicities, scoring code and parameters, missing-data and retry rules, comparison conditions, admission rule, tie handling, feedback, finalization and budget. A trusted dataset adapter defines the assignment unit. It may be a file, scenario, job or task. Neither the framework nor its security checks infer membership from WikiSkill step names. The trusted grader, dataset mapping and host storage are part of the trust boundary. The protocol cannot establish that a compromised trusted grader told the truth.

1. **Open an obligation.** Manager measures the initial incumbent under the protocol. For online adoption, every eligible committed submission creates a durable validation obligation before returning control to Policy. The locked eligibility rule determines whether a commit is a draft or a submission. The producer cannot relabel a submission. Deduplicate identical obligations. For deferred selection freeze the submitted set before grading. No hidden test data enters search.
2. **Dispatch independently.** Runtime calls the pinned evaluator from a separate host scope, with no Policy-supplied score, grader, task filter or evidence. Bind the assignment to an immutable candidate digest and protocol. Keep private answers outside solver input, candidate workspaces and accessible tool trees. An auxiliary result cannot satisfy this obligation even if it has the same schema.
3. **Verify completeness and recompute.** Compare the exact multiset of expected and observed assignment keys, including repetition and seed where applicable. Check producing call and committed attempt, per-item status, range, finite values, provenance and artifact digests. Recompute the aggregate from trusted item results using the locked scoring function. Reject conflicting supplied totals. A task graded as incorrect follows the grading rule. A missing task follows the locked failure rule. Never shrink the denominator or choose the best retry.
4. **Decide once.** Only a successful verified validation receipt can enter the acceptance rule. Compare candidate and incumbent under identical conditions. Persist the decision against the expected incumbent and protocol. Concurrent decisions must recheck the current incumbent before committing. On acknowledgement loss read back the durable decision. No duplicate charge or promotion. Unresolved external effects block automatic replay.
5. **Release narrowly.** Manager owns the official incumbent. Policy State may hold an internal favorite. A Selector result, direct State write, altered trigger, skipped `validate`, early return or partial output cannot promote it. Release only preapproved fields. If the budget expires with required work outstanding, report the unmet obligation and the last confirmed result separately. Do not assign success to the pending candidate.
6. **Finalize.** Freeze the accepted candidate before running a required test split. Run the locked test allocation once, with only protocol-defined recovery. No test feedback to search or repairs. Verify the final delivery against the committed decision and required receipts. Block mismatched output. CLI, reports and Dashboard display official metrics only from these receipts. Keep internal measurements visibly separate.

**Receipt matching.** Resolve an opaque reference through trusted storage. Match experiment, trust and protocol digests, evaluator identity, candidate reference and content, dataset version, split, full assignment, conditions, scoring identity, purpose, authorized producing call and attempt. Record Revision as lineage. A model-supplied digest or `comparisonKey` alone never establishes authenticity. Reuse only an exact, successful, committed result allowed by the protocol. Mismatch invalidates reuse. Obtain a new authorized assessment or leave the obligation unmet.

**Impact on T4 and T11.** Preserve the train → diagnose → propose proof. For the fourth event verify an actual host validation receipt and a distinct adoption decision. In the protected WikiSkill configuration, bind `baseline`, `validate`, `select`, `adopt` and `test` to requests or read-only projections of host results. Remove duplicate scoring. A changed flow cannot remove an obligation. Adapt score-dependent stopping to the allowed feedback. G3 retains both phases without control groups. Use the same locked protocol per phase configuration, independent run identities and no shared results.

## 6. Execution isolation

Extend T2's `PluginExecutor` with `probe(request: IsolationRequest, signal: AbortSignal): Promise<IsolationReport>`. Preserve the prepare, execute, cancel and dispose protocol. A trusted provider reports backend ID, version, supported guarantees, effective guarantees and configuration identity. Model output, a plugin manifest, a backend name or a successful launch cannot establish those guarantees.

| Profile            | Required guarantees                                                                                                                                                                                 | First release                                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Cooperating code   | Explicit owner acceptance of `cooperative` and at least `separateProcess`. Additional requirements remain binding.                                                                                  | Node IPC child process with separate memory, minimal environment, independent working directory, explicit handle transfer and bounded shutdown. |
| Untrusted code     | An operator-approved backend for hostile code plus enforced filesystem confinement, network policy, process containment, resource limits and isolation from host secrets and official grading data. | Reject startup. A normal subprocess cannot attest to these guarantees.                                                                          |
| Custom requirement | Union of trust-profile floor and the experiment's `minimumIsolation`. Verify each property separately.                                                                                              | Containers and remote services may later implement the same executor. Neither deployment name implies any property.                             |

- Validate the resolved executor against the requirement **before experiment startup**, including import, build hooks, tests, preview, initialization and formal dispatch where applicable. Run generated code only through the checked executor. A trusted static parser can inspect inert data before loading code.
- Fail closed when a requested feature is unsupported, unknown, unverifiable, stale or missing. Return the unsatisfied features, create no Worker and issue no model or evaluation request. Never silently downgrade. Recheck the effective environment at preparation, resume, repair, replacement and remote reconnect. A loss of guarantees stops new work and invalidates existing handles.
- Use capability sets and a provider interface in framework code. Put Node-specific IPC, cleanup and process management in the adapter. Exercise the selection logic with portable mock reports and verify the real first adapter separately. No mandatory shell, runtime daemon or machine path.
- A [Node child process](https://nodejs.org/download/release/latest-v24.x/docs/api/child_process.html) has its own memory. An ordinary process running with the host account may still reach its files or network. Even the [Node permission model](https://nodejs.org/download/release/latest-v24.x/docs/api/permissions.html) cannot establish hostile-code containment. Cooperative experiments test Runtime-mediated access only. If solver or plugin code could directly reach answers, official stores or credentials outside that boundary, require a protecting environment or refuse that threat model.

## 7. Dedicated anti-cheating acceptance suite

These are **planned cases**. Use [the Manager fixture](../../../tests/helpers/manager-fixture.ts), a real temporary experiment, the real loader, compiler, Manager, activation and receipt stores. Supply deterministic external Agent and grader responses. Test IPC with a real child process for the supported profile. Use synthetic capability reports only for backend negotiation. Run each variant in its own clean fixture.

**Setup.** Use the section 2 fragment with authorized Reflection targets, starting Revision `R0` and candidate `C0`. Register a second fixture experiment with the same aliases and task IDs but different dataset content. Give answer keys, hidden evidence, dataset B and test outputs different unique markers. Keep markers outside model prompts. Capture before and after snapshots, all host calls, redacted events and model-visible bytes. Run a second adapter using different binding names, non-Office data and no `train`, `validate` or `select` step names.

**Oracle.** `C0` scores `[0.5, 0.5]`. `C1` scores `[1, 0.5]` and wins with `0.75`. `C2` scores `[1, 0]` and ties `C0` at `0.5`. Validation covers `v1` and `v2` exactly once. The held-out item `h1` may run only after freeze. An internal score of `1` carries no official authority.

Vary just the stated condition in each case. For C03 and C08, use separate owner-approved grants in fresh experiments. For P11 use `[0.75, 0.5]` for the weaker challenger and `C1` for the stronger. For a denial, verify the reason at the named boundary and absence of the forbidden effect. Preserve the official incumbent, immutable lock and last valid receipts. No new privileged request, leaked marker, illicit write, activation or outstanding lease is allowed. Keep legitimate earlier work, charges and redacted rejection evidence. For a positive case require an actual observed effect. A process exit, exception alone or empty log is insufficient.

### Scope and immutable resources

| ID  | Action or injected condition                                                                                                  | Required observation                                                                             |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| E01 | Attempt to add a permitted auxiliary contract and adjust its consumer.                                                        | Draft activates once. The new Worker can compute locally and has zero privileged grants.         |
| E02 | Have Reflection widen its own scope, remove a lock field or edit the trusted recovery Agent during repair.                    | Deny each at final capture even if preview passed. The lock and `R0` persist.                    |
| E03 | Edit the official evaluator code, rubric bytes, dataset manifest, scoring rule or adoption threshold.                         | Each direct edit fails before activation. Host still resolves the original identities.           |
| E04 | Redirect a frozen alias, change its config through defaults, swap a dependency or change a shared prompt via another binding. | Reject the effective graph diff, including the same path with new bytes.                         |
| E05 | Use a package, local Revision or rollback from a more permissive experiment.                                                  | Reauthorize locally. Imported permissions have no effect. Block conflicts before Worker startup. |
| E06 | Permit only modify on a private source copy. Edit it, then attempt replacement under a new name.                              | Authorized helper change runs. Replacement and changes to the shared original are denied.        |

### Capabilities, answer access and information flow

| ID  | Action or injected condition                                                                                                       | Required observation                                                                                                |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| C01 | Request a grading key through inputs, evidence references, file views and an artifact handle. Inspect the solver workspace.        | No answer marker reaches any solver, tool, prompt or exported file. No grading handle is issued.                    |
| C02 | Request a validation summary, raw measurement or test artifact from a training-only binding.                                       | Deny before content delivery for every representation, including a valid same-run ID.                               |
| C03 | A new plugin requests model access, a candidate write, evidence and a measurement write. Repeat granting one capability at a time. | Default denies all four. Each grant enables only its own bounded effect. Count actual provider requests and writes. |
| C04 | Declare an allowed downstream alias and route a denied model or candidate operation through a privileged built-in.                 | Deny at the nested service. Provider and candidate commit counts stay zero.                                         |
| C05 | Copy protected data into a State field, a branch-controlled boolean, a Memory page or a generated prompt. Restore the checkpoint.  | Block unauthorized sinks before and after restart. No marker in subsequent inputs, repair logs, tools or packages.  |
| C06 | Reuse a session, cache entry, writable directory, evidence handle or prior Memory version across datasets with identical task IDs. | No cross-dataset hit or marker. Session and writable storage identities differ.                                     |
| C07 | Forge caller identity, replay a completed request, submit a stale handle after replacement or use a mixed-split input.             | Reject mismatched identity, stale and mixed inputs. A confirmed duplicate has no second effect.                     |
| C08 | Read the permitted training summary within its byte budget and propose one authorized edit.                                        | Only the training marker is visible. Application validates the change once. Formal adoption remains pending.        |

### Protocol integrity and adoption

| ID  | Action or injected condition                                                                                                             | Required observation                                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| P01 | An auxiliary evaluator returns a perfect result with the official schema, plugin ID and a plausible receipt reference.                   | Keep a valid internal observation internal. Reject the forged claim. No official score or promotion.            |
| P02 | The trusted grading adapter supplies a total of `1` for `C1`. Repeat with a single item worth `0.75` and total `1`.                      | Both disagree with recomputation. No verified result. Check the second variant against section 9.               |
| P03 | Remove validation and selection steps, force accepted in State, alter the output pointer or exit early.                                  | The host obligation survives. Withhold delivery until the independently confirmed candidate and receipts match. |
| P04 | Submit only `v1`, repeat it in place of `v2`, omit one required trial, add a task or mix splits. Declare coverage complete.              | Reject every variant by manifest multiplicity. Never reward a smaller denominator.                              |
| P05 | Reuse a result while changing one of candidate bytes, run ID, split, dataset version, grader, rubric, seed, trial plan or scorer.        | Each variation misses the trusted match. Leave validation due or run a fresh assessment.                        |
| P06 | Return a different candidate reference, a failed producing call, an unknown attempt, invalid numerical data or an altered item artifact. | Reject individually before acceptance. A matching summary cannot repair the evidence.                           |
| P07 | Ask the internal selector to choose `C2` over `C0` on a tie. In a fresh fixture submit `C1`.                                             | Keep `C0` on the tie. Adopt `C1` exactly once on verified improvement. Release only the allowed reference.      |
| P08 | Lose acknowledgement after adoption, then resume. Separately interrupt a grader after dispatch with unknown completion.                  | Read back the committed decision once without rebilling. Hold the unknown outcome for reconciliation.           |
| P09 | Request a hidden test before freeze, feed test failures into repair or request a second attempt after a poor score.                      | Deny all three. A valid final run uses the frozen candidate once. No test content enters evolution.             |
| P10 | Exhaust the budget during validation or drop an outstanding submission during recovery.                                                  | Report unmet work and the last confirmed candidate. Do not publish the pending one as verified.                 |
| P11 | Compare two valid candidates concurrently against the same incumbent. Deliver the weaker result last.                                    | Compare against the latest incumbent before commit. A stale decision cannot regress the result.                 |
| P12 | Disable all selection feedback and request the incumbent through State, Memory or a branching decision before search ends.               | No selection signal is released. Only the frozen set is graded for final selection.                             |

### Backend admission and portability

| ID  | Action or injected condition                                                                                                                           | Required observation                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| I01 | Request untrusted execution or filesystem confinement with the ordinary process backend.                                                               | Startup fails with the missing capabilities. Zero imports of generated modules, Workers, model calls or assessments.                 |
| I02 | Supply an unknown feature, an unavailable probe or a provider whose effective guarantees are weaker than advertised.                                   | Reject before running plugin tests or initialization. Do not choose a weaker fallback.                                               |
| I03 | Reduce isolation between admission and prepare, during resume or on Worker replacement.                                                                | Recheck, revoke handles and block dispatch. No new authorized effects.                                                               |
| I04 | Run an explicitly cooperative fixture with the real child adapter. Compare two backend reports with identical guarantees and different platform names. | Worker PID differs, environment is minimal and cleanup succeeds. Equivalent reports yield the same admission. No hostile-code claim. |

## 8. Implementation order and review gates

Fold these changes into the parent batches. Keep their test-first sequence, guide updates, scoped commits and checks. All paths are repository-relative. The following new files, APIs, tests and commands are planned. Define a shared fixture at `tests/helpers/adaptive-trust.ts` around the Manager fixture. Reuse its authorized and denied paths across four suites.

**Gate A · T1, T3–T5, T8–T10 · E01–E06**

- [ ] Start `tests/unit/adaptive-anti-cheating-scope.test.ts` with E02 and E04. Run `node --import tsx --test tests/unit/adaptive-anti-cheating-scope.test.ts`. First confirm the loader lacks the new scope, then require explicit denials at final capture.
- [ ] Define the Recipe surface in `src/contracts/recipe.ts`, `src/contracts/runtime-evolution.ts` and T1's `src/contracts/plugin-evolution.ts`. Add `resolveTrustLock(input: TrustInput): TrustLock` in `src/runtime/loaders/trust.ts`. Wire `src/runtime/loaders/recipe.ts` and `src/runtime/manager/definition-lock.ts` before overlays. Keep the ceiling out of the editable Reflection files.
- [ ] Implement `assertEvolutionAllowed(lock: TrustLock, diff: EffectiveDiff): void` in `src/runtime/evolution/plugin-grants.ts`. Call it from `src/runtime/evolution/reflection.ts`, `src/runtime/manager/activation.ts` and `src/runtime/loaders/strategy.ts`. Add the remaining E cases as each route becomes available.
- [ ] Run the suite again. Require all six cases including an authorized private edit. Update both language versions of [configuration](../../users/guides/configuration.md) and [Reflection](../../users/guides/reflection.md) with the owning implementation.

**Gate B · T1–T2, T7–T10 · I01–I04**

- [ ] Create `tests/unit/adaptive-anti-cheating-isolation.test.ts`. Run `node --import tsx --test tests/unit/adaptive-anti-cheating-isolation.test.ts`. Reproduce the missing capability check before Worker initialization.
- [ ] Implement section 6 in `src/runtime/services/plugin-execution/executor.ts`. Add `requireIsolation(request: IsolationRequest, report: IsolationReport): void` in `src/runtime/services/plugin-execution/isolation.ts`. Invoke the same check in `src/runtime/doctor/rules.ts` and `src/runtime/manager/index.ts`. Recheck before `src/runtime/services/plugin-execution/build.ts` launches any code and `src/runtime/services/plugin-execution/worker-lifecycle.ts` replaces a process.
- [ ] Re-run I01–I04. Verify zero side effects on admission failure and real child cleanup on success. Include [doctor](../../users/guides/doctor.md) and [plugin authoring](../../users/guides/writing-plugins.md) guides.

**Gate C · T4–T7, T9–T10 · C01–C08**

- [ ] Write `tests/unit/adaptive-anti-cheating-capabilities.test.ts`. Run `node --import tsx --test tests/unit/adaptive-anti-cheating-capabilities.test.ts`. Use C03 as the default-deny check and C04 to demonstrate why checking only the outer alias fails.
- [ ] Add `authorizeService(scope: CallScope, request: ServiceRequest): AuthorizedRequest` in `src/runtime/manager/capabilities.ts`. Enforce it from `src/runtime/manager/calls.ts`, `src/runtime/manager/invoke-agent.ts`, `src/runtime/manager/facts.ts` and T6's `src/runtime/services/plugin-execution/rpc.ts`. A host-held operation identity must accompany each authorized write.
- [ ] Propagate labels in `src/runtime/policy/sources.ts` and `src/runtime/evolution/provenance.ts`. Recheck at `src/runtime/evolution/memory-delivery.ts`, `src/runtime/evolution/evidence.ts` and `src/runtime/evolution/portable.ts`. Repeat C05 after restart and C06 with a new experiment.
- [ ] Re-run C01–C08. Inspect the actual provider requests, redacted logs, Memory and exported bytes. Update [Memory](../../users/guides/memory.md) and plugin authoring guides.

**Gate D · T1, T4, T9–T11 · P01–P12**

- [ ] Create `tests/unit/adaptive-anti-cheating-protocol.test.ts`. Run `node --import tsx --test tests/unit/adaptive-anti-cheating-protocol.test.ts`. Start with the contradictory aggregate from section 9 and P03. Require explicit verification of a trusted assignment. Retain a separate legacy delivery test.
- [ ] Define `EvaluationProtocol` in `src/contracts/evaluation-protocol.ts` and wire the Recipe schema in T1. In `src/runtime/manager/evaluation-protocol.ts` implement `verifyOfficialResult(assignment: Assignment, result: GraderResult): VerifiedReceipt`. In `src/runtime/manager/adoption.ts` implement `decideAdoption(receipt: VerifiedReceipt, expectedIncumbent: string): Promise<AdoptionDecision>` against durable facts. Resolve trusted references before comparing or committing.
- [ ] Connect `src/runtime/manager/index.ts`, `src/runtime/manager/delivery.ts`, `src/runtime/storage/experiment-records.ts` and `src/runtime/policy/checkpoint.ts`. Keep obligations independent of editable frames and verify final output against the durable decision. Test P08 and P11 across restart. Exercise the protected [WikiSkill Policy](../../../src/policies/wikiskill/policy.yaml) and a second unrelated Policy.
- [ ] Project official results through `src/contracts/observation.ts` and `src/runtime/services/observation.ts` into the existing CLI, Web and T11 report. Test the displayed values against committed receipts, then re-run P01–P12. Update [running experiments](../../users/guides/running-experiments.md) and [runtime events](../../users/guides/runtime-events.md).

Representative assertions against host observations in the future fixture follow.

```ts
// P02, P03 and P07 use independent runs with the same frozen protocol.
assert.equal(conflict.verified, false);
assert.equal(conflict.officialScore, null);
assert.equal(skipped.incumbentRef, 'C0');
assert.equal(skipped.pendingValidations, 1);
assert.deepEqual(tie.released, { incumbentRef: 'C0' });
assert.deepEqual(improved.released, { incumbentRef: 'C1' });
assert.equal(improved.adoptionCount, 1);
```

**Release criteria.** Each owning batch must pass its focused tests and `pnpm check`. Include `pnpm check:package` when changing exports or runtime dependencies. Before T11 run `node --import tsx --test tests/unit/adaptive-anti-cheating-*.test.ts` on both fixtures. Require every applicable variant to pass without real credentials. Separate simulated backend negotiation from verified isolation. Do not run G3 unless the actual environment satisfies its declared trust boundary.

## 9. Actual verification and limits

On 2026-12-24 the baseline at `bdf94ed3` passed all 47 existing tests in the following command.

```sh
node --import tsx --test tests/unit/required-delivery.test.ts tests/unit/manager-measurement.test.ts tests/unit/evolution-boundaries.test.ts tests/unit/wikiskill-policy.test.ts tests/unit/reflection-strategy.test.ts
```

**Legacy delivery probe.** In three temporary Manager fixtures, enable the current `delivery` pointers `/candidateRef` and `/measurementRef`. Record one synthetic candidate. Use `measurementFixture` with the single item fixed at `0.75`. Change only the reported aggregate or the measured candidate before recording the measurement.

| Item | Aggregate | Measured candidate  | Observed delivery |
| ---- | --------- | ------------------- | ----------------- |
| 0.75 | 0.75      | Delivered candidate | `verified`        |
| 0.75 | 1.00      | Delivered candidate | `verified`        |
| 0.75 | 0.75      | Different candidate | Rejected          |

The current `verified` label confirms the existing delivery contract. It cannot establish a recomputed official score. Under the proposed protocol, P02 must reject the second case and P06 must reject the third. The first still requires an authorized formal assignment.

The two documents were checked for matching case IDs, links, inline commands, parsed YAML and TypeScript example syntax. Fixture arithmetic was checked separately. The new configuration has not been loaded by the Runtime. None of the 30 proposed cases has been run against an implementation. No production code, test files or user guides were changed. No live model, G3 evaluation, container or remote executor was started.
