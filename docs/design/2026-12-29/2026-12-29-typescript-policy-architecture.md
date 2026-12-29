# TypeScript Policy and Strategy evolution

- **Design date** 2026-12-29
- **Status** Target architecture agreed in design review. Implementation and behavioral verification are pending.
- **Implementation baseline** `13820435d9b3d33ae9220d543d02d06599161a48`

A Policy is an ordinary asynchronous TypeScript program. The experiment Runtime runs it in process, records managed operations and periodically saves explicit state. A **Strategy** packages that program with the business plugins and resources it uses. Reflection can revise that entire package during an unfinished experiment. A **Revision** identifies one immutable version of the package.

The primary recovery invariant is that **the active Revision and its compatible checkpoint always become durable together**. An interrupted search can take a different path after recovery. Costs, committed facts and external effects still count. A second invariant governs online changes. Only one Policy execution may advance the experiment at a time.

This design retains the joint revision of code, contracts and bindings from [Adaptive Policy through Reflection and evolving Operation plugins](https://github.com/ARSI-LAB/ARSI/blob/175cd88582bcd5e3de2c960a4598fbd4b1e16bb6/docs/design/2026-12-24/2026-12-24-adaptive-policy-plugin-evolution.md). It supersedes that record's YAML editing model, separate plugin grants, isolated plugin execution assumptions and activation flow. A single trusted Strategy, ordinary TypeScript control flow and cooperative handoff replace those mechanisms.

## Reading guide

- [Ownership and boundaries](#ownership-and-boundaries) separates the optimization target, optimization method and independent assessment.
- [Strategy source and identity](#strategy-source-and-identity) and [Trust and dependencies](#trust-and-dependencies) define what can change.
- [Policy execution](#policy-execution) and [Plugins and Cordis](#plugins-and-cordis) describe the programming model.
- [State and recovery](#state-and-recovery) and [Reflection and activation](#reflection-and-activation) specify what survives a restart or revision.
- [Experience and evidence](#experience-and-evidence) covers Memory, visibility and provenance.
- [Migration](#migration) and [Verification](#verification) distinguish the target from current behavior and the evidence needed to ship it.

## Ownership and boundaries

The Runtime coordinates three independent mechanisms. Watchdog supervises execution and recovery, Memory accumulates and reuses experience, and Reflection improves the optimization method. Each has its own configuration, bindings, lifecycle and authority. Turning off any one of them leaves the other two usable.

```text
Experiment Runtime
  Manager             facts, budgets, receipts, leases, checkpoints, activation
  Cordis              registration, service injection, instance lifetimes
  Application         optimization target and candidate lifecycle
  Watchdog            supervision and recovery decisions
  Memory              Session records, Global knowledge and Dreaming
  Reflection          evidence review and Strategy proposals
  Acceptance          optional independent assessment

  Active Strategy     one Revision routed to one Policy execution
    policy.ts         algorithm, control flow and final selection
    business plugins  named bindings, optional contracts and resources
    modules           helpers, dependencies, tests and prompts
```

The diagram shows responsibilities. Watchdog can continue supervising the experiment worker from outside its process. Policy and business plugins run together inside that worker. No separate Policy worker is required.

| Owner            | Decisions and effects                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Application      | Initializes the baseline, defines legal edits, validates, seals and commits candidates, leases instances, captures resources and owns target write-back and rollback.     |
| Policy           | Chooses search logic, calls, stopping conditions and the final candidate. It may implement parts of the algorithm as plain functions.                                     |
| Business plugins | Implement reusable operations such as proposal, evaluation, selection or Agent execution. A Strategy can add, modify, replace or remove them.                             |
| Manager          | Owns authoritative Candidate and Measurement records, call and delivery receipts, budgets, resource admission, execution identity, recovery and publication of revisions. |
| Cordis           | Assembles the active services, tracks their dependencies and manages startup, replacement and disposal.                                                                   |
| CLI and Web      | Use public management and query interfaces to run, inspect, resume and export experiments.                                                                                |

Application evolves **what is optimized**. Reflection evolves **how it is optimized**. A revised proposer can request different edits through Application. It cannot change the target, baseline, edit rules or Application implementation through a Strategy revision.

The Runtime, Application, Watchdog, Memory, Reflection and optional Acceptance remain outside the editable package. Pin their configurations, resources, implementations and transitive dependencies separately. Two bindings can start with the same Agent source. Replacing the Agent used by a proposer must leave the Agent used by Reflection or Dreaming unchanged. The same rule applies to shared libraries and Evaluators. A Strategy can supply initial defaults for Memory and Reflection. The Runtime resolves and locks those defaults at experiment creation, so later edits cannot change the control mechanisms.

### Business evaluation and independent Acceptance

An Evaluator is an ordinary business plugin. Reflection can create a cheaper proxy, replace a benchmark adapter or remove a scoring stage. The Runtime has no required Proposer, Evaluator or Selector slot. It validates requests at the operations that create official records, allocate instances or spend managed resources. A custom score returned to a Policy has only the meaning the Strategy assigns to it.

A Recipe may independently request lightweight **Acceptance** at completion or at selected intervals. Lock its assessor, protocol, task split, grading inputs and resources with the experiment. Use the submitted candidate reference, verify the result's origin and record a separate report including the candidate, protocol, outcome and evidence. Missing or failed assessment is explicit. Preserve the Policy's selection, keep missing scores absent and expose only authorized feedback to Policy, Memory and Reflection.

Acceptance can be disabled. It imposes no test on every proposed Revision. For example, a search may change its proxy twice, select candidate C7 and receive one final independent assessment of C7. Proxy scores retain their original provenance even if the final score disagrees.

## Strategy source and identity

A Strategy is a directory. Only `policy.ts` is required. A registered `policy.id` resolves to the same kind of directory as an explicit `policy.path`. YAML remains available for Recipes and static configuration. Executable YAML Policies disappear.

```text
search/
  policy.ts           entry point exported with definePolicy
  bindings.ts         optional default bindings exported with defineBindings
  plugins/            local business operations and optional contracts
  lib/                ordinary TypeScript modules
  resources/          prompts and other versioned inputs
  tests/              optional Strategy checks
  package.json        managed dependencies when needed
  pnpm-lock.yaml      pinned resolution for those dependencies
```

All examples below illustrate the target interfaces. The [current Policy guide](../../users/guides/writing-policies.md) describes the existing SDK. This Recipe fragment assumes the user has explicitly authorized trusted execution and Strategy evolution.

```yaml
policy:
  path: ./search
  include: [../shared-search]
  exclude: [scratch]
  config:
    maxTrials: 20
reflection: true
```

### Constructing the initial Revision

1. Resolve the selected directory, explicit shared source roots and local dependencies. Preserve relative imports and declaration-relative resource paths. Apply fixed exclusions for Git metadata, `.rsi`, installed dependencies, build output and credentials, then user exclusions. Keep selection independent of `.gitignore`. Reject escaping symlinks and missing required sources.
2. Materialize a complete logical copy for the experiment. Reuse unchanged content by digest or copy on write. Changes to the original checkout cannot alter a running experiment. Editing a proposal cannot alter the checkout or the active Revision.
3. Resolve defaults and apply Recipe overrides to known Strategy bindings once. Merge object fields recursively, replace arrays and scalar values, inherit missing fields and validate explicit nulls. A plugin replacement discards configuration belonging to the previous plugin. Resolve each path against the declaration that supplied it.
4. Keep the effective settings editable. For example, when overrides exist, preserve the original expression in `bindings.defaults.ts` and compose it with `overrideBindings` in `bindings.ts`. Both belong to the Strategy. An unmodified source needs no wrapper.
5. Lock the effective configuration, binding graph, sources, resources and dependency resolution as the initial Revision R0. Recovery uses these values directly. A later Revision can change them without a second application of the original Recipe overrides.

A binding name identifies one use of an operation. A logical plugin identity identifies its implementation lineage across edits. A local module and export can provide a default identity. A content digest identifies exact bytes. A Revision ties all of these to a parent and a complete runnable Strategy. Two bindings can share code while owning distinct instances and state. Editing shared code affects both unless the author forks it and redirects one binding.

Export reconstructs a reusable Strategy directory with editable source, effective settings, resources and pinned dependencies. Replace secret values with external references. Exclude experiment facts, training and held-out evidence, checkpoints, installed packages and writable workspaces. A new experiment supplies its own target and service credentials.

## Trust and dependencies

Treat the entire Strategy as one unit of trusted Node.js code. The user explicitly authorizes execution, including the scope of generated code that can run. That trust applies to module initialization, configuration evaluation, lifecycle hooks, checks, tests, migration and normal execution. A trust decision must precede loading any of this code.

Within the approved scope, `reflection: true` enables changes to Policy logic, parameters, business bindings, plugin code, custom contracts, resources, tests and dependencies. A user can narrow this scope through a few component settings such as `policy`, `plugins.create` and `plugins.exclude`. These can disable Policy edits, deny plugin creation or protect specified plugin bindings. Validate the effective change, including shared code, against these restrictions at submission. Keep protected components pinned if a shared implementation would otherwise change them. No per-file grant list or approval of each generated edit is required.

Configured managed services such as models are usable within their existing authority. A revision cannot grant itself more credentials, change protected service destinations or increase the experiment budget. The Manager enforces those limits at managed interfaces.

Ordinary TypeScript functions, imports, npm modules, asynchronous work, clocks, randomness and Node APIs are available. Native file, network and subprocess access follows the host process. Remove separate `permissions.filesystem`, `permissions.network` and `permissions.subprocess` switches. API checks and directory boundaries govern cooperative use. Anyone needing isolation from untrusted code must restrict the host environment, including access to secrets and experimental data.

### Managed installation

`permissions.dependencies` governs the Runtime's installer. It cannot constrain a raw Node call. Each Revision uses the Strategy's own pnpm manifest and lockfile without mutating the host project's dependencies.

| Level                     | Allowed managed changes                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `locked` (default)        | Restore the pinned dependency graph with a frozen lockfile. Reject resolution changes and automatic lifecycle scripts.               |
| `registry` (explicit)     | Add, upgrade or remove packages through the configured registry and capture the resulting lockfile. Keep lifecycle scripts disabled. |
| `unrestricted` (explicit) | Also allow other sources, lifecycle scripts and native builds within host authority.                                                 |

Prepare a changed dependency graph before activation. Keep the old graph available for recovery. Credentials used for resolution stay outside snapshots, diagnostics and exports.

## Policy execution

`definePolicy` exposes an asynchronous `run(ctx)` entry point. A normal return finishes the search. A restart or successful switch invokes the entry point again with the restored working state. The program can use functions, loops, branches, exceptions, native promises and local variables freely. Only values explicitly saved in durable state survive re-entry.

The following example uses a custom `trial` binding and a plain comparison function. Its counter measures algorithm trials. Each successful Session makes the next trial recoverable, including the current selection.

```ts
import { definePolicy } from 'arsi/policy';

type Choice = { candidateRef: string; score: number };
type Progress = { trials: number; best: Choice | null };

function choose(current: Choice | null, next: Choice): Choice {
  return current === null || next.score > current.score ? next : current;
}

export default definePolicy({
  async run(ctx) {
    const state: Progress = ctx.state;
    while (state.trials < ctx.config.maxTrials) {
      await ctx.session.run('search', async () => {
        const base =
          state.best?.candidateRef ?? ctx.application.initialCandidate;
        const sample = await ctx.step('sample', () =>
          ctx.invoke('trial', { base }),
        );
        state.best = choose(state.best, sample);
        state.trials += 1;
        ctx.reportProgress({ name: 'trials', current: state.trials });
      });
    }
    return {
      candidateRef:
        state.best?.candidateRef ?? ctx.application.initialCandidate,
    };
  },
});
```

The example assumes initial JSON state `{ "trials": 0, "best": null }`, a validated trial limit and a binding returning `Choice`. The counter advances **inside** the Session callback. Code after the await may never execute in this Revision. A Policy can equally well group a whole batch in one Session, use several Sessions for one iteration, or omit explicit Sessions.

### Session, Attempt and Step

| Concept  | Meaning                                                                                                                                      | Effect on control flow                                               |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Session  | General unit of execution and experience. The Runtime allocates an ID. Display names may repeat.                                             | A successful explicit end enters a safe point automatically.         |
| Attempt  | One execution attempt within a known Session, with its own outcome and call history.                                                         | Recovery can create a new Attempt while preserving Session identity. |
| Step     | Optional named scope from `ctx.step(name, callback)`. Nested and parallel paths follow their asynchronous call chains into child operations. | Observation and evidence filtering only.                             |
| Progress | `ctx.reportProgress({ name, current, total? })` supplies algorithm-defined indicators.                                                       | No persistence, scheduling or budget semantics.                      |

Use `ctx.session.run(name, callback)` or the equivalent `start(name)` and `end()`. Explicit Sessions cannot nest. Starting one persists its identity without saving Policy state. An unmarked execution gets a default group for attribution. Memory can be disabled without losing any execution semantics. Failure, interruption or cancellation closes the affected Attempt with its actual outcome and never synthesizes successful completion.

Eliminate framework Round, `ctx.round`, `completedRounds` and implicit round limits. A convergence loop, trial count or `maxRounds` parameter belongs to the algorithm. Runtime budgets still apply. Step paths may repeat. They supply neither a resumable program counter nor a trigger language.

### Coordination points

All four operations return control to the Runtime through one coordination mechanism. Reflection evaluates its own trigger at these opportunities. Eligibility alone never guarantees generation or activation.

| Policy action                                 | Save Policy and binding state | Allow generation | Allow activation | Ordinary continuation        |
| --------------------------------------------- | ----------------------------- | ---------------- | ---------------- | ---------------------------- |
| `await ctx.yield()`                           | No                            | Yes              | No               | Same invocation              |
| `await ctx.checkpoint(name?)`                 | Yes                           | Yes              | No               | Same invocation              |
| `await ctx.safePoint()`                       | Yes                           | Yes              | Yes              | Same invocation if no switch |
| Successful `session.end()` or `session.run()` | Yes, with Session completion  | Yes              | Yes              | Same as `safePoint()`        |

A checkpoint may fall inside an open Session. A safe point need not end that Session. Checkpoint names are optional diagnostic labels. No predeclared list or matching branch on a name is required. Normal final return drains managed work, records the selected result and allows completion processing, including final Memory work. A Pending Revision cannot start another search after the experiment finishes.

## Plugins and Cordis

A plain function is sufficient for local computation. Use a plugin when named binding, managed invocation, independent configuration, instance state or lifecycle matters. `definePlugin` supports a simple `execute` function or a `create` factory that returns an instance with `execute` and `dispose`. Standard contracts and SDK helpers remain available. A local custom operation needs no separate named contract, public role, hand-written JSON Schema or automatic TypeScript-to-Schema conversion.

For example, Reflection can add `plugins/rerank.ts`, import its definition into `bindings.ts`, bind it as `rerank` and call `ctx.invoke('rerank', { choices })` from the Policy. The new operation, binding and caller must pass checks and activate in the same Revision. If ranking only compares two local values, the `choose` function in the example above is enough.

Validate external configuration, model output and persisted data at their owning boundaries. Retain stable contracts for Runtime operations, including candidate submission, measurement recording, budgeting and resource leases. Native values can flow between trusted business calls in memory. Arbitrary return objects never become authoritative records implicitly.

Use the existing [registry](../../../src/runtime/registry/) and `registerOperation` assembly path for operation definitions. Adapt the simple authoring forms there. Give the Policy its own Cordis lifecycle and `run` API. Importing a module defines capabilities. Only assembly starts instances.

### Invocation and concurrency

- `ctx.invoke(binding, input, options?)` is the single managed business invocation path, including plugin-to-plugin calls. A dynamic binding call requires no duplicate injection declaration. Cordis may inject declared services and managed handles. Injecting a handle preserves admission, accounting and cancellation.
- Allocate a fresh call ID for every invocation, including identical nested inputs. Record its parent, binding, Revision, Session, Attempt and Step path. Account for each actual operation once. Identical inputs can represent independent samples.
- A binding owns one instance, state and workspace. By default no extra per-instance concurrency cap applies beyond budget and resource constraints. A plugin may request `concurrency: 1` or a higher limit. Detect circular waits, including re-entry into a busy single-slot instance, and fail with context.
- Native `Promise.all`, `Promise.race` and `Promise.any` keep their usual behavior. A winner leaves other calls running. An author can pass an explicit abort signal and propagate `ctx.signal`. Cancellation cannot undo an external effect.
- Before saving state, changing Session attribution or finishing, stop admitting new root work and settle admitted calls, their children and active managed callbacks. Allow admitted work to drain without stranding its dependencies. A Policy owns the termination of native background tasks it starts.

Confirmed business errors can be caught, retried or handled by a fallback. The working state retains mutations made before an error. Each deliberate retry is a new invocation. Infrastructure faults, budget exhaustion, experiment cancellation and uncertain writes remain Runtime decisions even if user code catches an exception.

### Lifecycle during replacement

Cordis tracks service dependencies and releases listeners, handles and instances once their active uses end. Reload changed bindings and their affected dependents when the graph is reliable. Rebuild the entire Strategy when dynamic imports, a shared lockfile or opaque state make the affected set uncertain. Keep independent system bindings alive. A change in one Strategy must never reconfigure a peer mechanism.

Prepare replacements without routing production calls or starting live subscriptions. Switch routing only after durable publication. Reuse an unaffected instance only when its dependencies and restored state remain compatible. Release superseded instances once, including on failed preparation and cancellation.

## State and recovery

Recovery resumes **from durable data**. The Runtime never reconstructs a JavaScript stack, forces a scheduling order or checks that a new invocation reproduces the same random choices, branch or sequence of calls.

| Data                                          | Owner and durability                                                                        | Effect of restart or rollback                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `ctx.state` and per-binding state             | Mutable JSON working copies saved at checkpoints                                            | Restore the selected Revision's matching checkpoint.                           |
| Session and Attempt records                   | Manager records identity, completions, interruptions, delivered evidence and visibility     | Recover the saved execution context and retain the history of actual attempts. |
| Candidates, measurements, receipts and usage  | Manager records facts independently as operations commit                                    | Preserve committed facts, consumed budgets and unknown usage.                  |
| `ctx.workspace`                               | Writable files private to the Policy or one binding, scoped by experiment                   | Survive revisions without transactional rollback.                              |
| `ctx.sharedWorkspace`                         | Writable files explicitly shared within the Strategy                                        | Authors coordinate concurrent access and compatibility.                        |
| `ctx.artifacts.put` and `ctx.artifacts.read`  | Immutable, integrity-checked, deduplicated objects accessed by authorized opaque references | Store references in JSON state to recover a specific version of a file.        |
| Live instances, promises and module variables | Owned by the running process                                                                | Recreate as needed. They are absent from checkpoints.                          |

Workspaces are distinct from Application's candidate files and the sealed Strategy source. Use an artifact reference for a model snapshot that must match a saved search state. A mutable file named `latest` can point at a later model after rollback.

### Checkpoint and restart

1. Establish an initial recoverable state before executing the first Revision. At each save, drain managed work, validate finite JSON and capture Policy and binding state, active Revision, Session identity and the delivered evidence boundary.
2. Publish a complete checkpoint. On normal Session end, commit its completion and count it exactly once with that save. A duplicate receipt or restart must not advance periodic triggers twice.
3. On restart, resolve the durable active pair and reconcile incomplete managed effects. Recreate services and call `run(ctx)` from the beginning. The Policy uses saved state to choose what to do next. A checkpoint in the middle of an algorithm needs enough information for that decision.
4. Apply the same Session rule on restart and hot replacement. Expose any saved open Session to the new invocation. Resuming that identified Session starts a fresh Attempt under the same ID and counts as continuation, so the non-nesting rule still holds. If the program follows a different path or the last checkpoint predates the Session, retain the interrupted history and allocate a fresh ID for new work. Never infer continuity from a repeated name or call position.

The Policy can use a small optional `ctx.once` helper to reuse a committed initialization result. It offers no exactly-once guarantee for arbitrary I/O. Explicitly saved state remains the general recovery mechanism.

### Side effects and uncertainty

Persist managed intent before dispatch and reconcile an uncertain write against a receipt for **that operation**. A matching result establishes the recorded outcome. A missing acknowledgement alone cannot establish failure. When the outcome cannot be resolved, pause the affected work for recovery instead of blindly retrying. Keep this obligation even if the next Policy invocation takes a different branch.

An interrupted search may sample again or deliberately reuse an accessible fact. Equal inputs never establish that two operations are the same. A successful business result followed by failed observation also provides no reason to execute the business operation again. Native effects outside managed services require the author's own idempotency, reconciliation and cleanup.

## Reflection and activation

Triggering, generation and activation answer three different questions. Reflection decides **when evidence merits a proposal**. Generation produces **one checked, immutable candidate Revision**. Only the Runtime decides **when that Revision may take over**.

### Trigger and generate

At a coordination point, evaluate the configured Reflection criteria against eligible evidence, committed experiment facts and available budget. Skip empty windows, exhausted allowances and generation while a submission is pending. Session completion provides a stable event for periodic criteria. There is no generic workflow DSL, Step trigger or direct Policy command to force a revision.

Generation runs synchronously while the Policy waits. Watchdog remains responsible for supervision. Give the Reflection Agent an editable, isolated copy of the active Strategy, the relevant state and authorized evidence. Expose its changes as a diff. File isolation here protects source versions, while the host trust model still applies to executing edited code.

- A check resolves modules and the dependency graph, runs strict TypeScript checks, validates bindings, configuration and required Runtime contracts, and checks edit scope. Strategy tests may run in a temporary workspace. Checks require neither a real model request nor a business trial with production effects.
- Return diagnostics to the same Agent so it can fix errors within the remaining budget. The Agent may elect to submit nothing. Successful checks alone have no effect on the active Strategy.
- Only explicit `submitStrategy` seals the exact checked content against its parent Revision. A change after checking requires a fresh check. Persist at most one **Pending** Revision independently of ordinary Policy checkpoints. Reconcile a lost submission acknowledgement by operation identity.
- Discard interrupted, unsubmitted edits. There is no durable queue of drafts, second repair agent or automatic activation on submission. A submitted proposal can wait across multiple checkpoints and process restarts.

### Safe point handoff

A safe point is a cooperative opportunity to replace the running program. The author awaits an ordinary function. No continuation token, generator or explicit handoff return is required.

1. **Save the old pair.** Drain admitted work, freeze the current working state and persist a checkpoint for the active Revision. Include a successful Session end when applicable. Run eligible generation before checking for a Pending Revision.
2. **Decide.** If no switch is needed, return normally into the same `run` invocation. Verify that a pending proposal still descends from the active Revision. A manual replacement can invalidate its parent.
3. **Prepare.** Stage the new dependency graph, bindings and services without live routing. Migrate a copy of the **latest safe point state**, even when generation saw an earlier checkpoint. Validate the result. On preparation failure, dispose of staged resources, record the reason and continue the old run. A stale parent or definitive failure releases the Pending slot. Retain a proposal for retry only when the failure is explicitly retryable and the retry is bounded.
4. **Withdraw execution authority.** Mark the old execution as retiring independently of its JavaScript control flow. Revoke the old context's ability to start managed business work or publish state. Use an internal control signal to unwind `run`. Allow cleanup in `finally`. Catching the signal, returning a value or mutating an old state object cannot reverse retirement.
5. **Wait for exit.** Wait for the old invocation, active callbacks and managed resource leases to finish. If code stalls, let Watchdog handle the worker. Never run the new Policy concurrently with an old invocation that may still be executing.
6. **Publish once.** Make the prepared Revision, migrated checkpoint and consumption of Pending visible in one durable decision. Retain the previous Revision and its matching checkpoint. Reconcile any lost acknowledgement against the durable decision before choosing a route.
7. **Re-enter.** Route calls to the committed graph, finish disposal of superseded resources and invoke the new `run(ctx)` with the migrated state. The previous call stack is gone.

A native task can outlive a promise, and blocking JavaScript can prevent cooperative exit. The Runtime can fence managed APIs and supervise the worker. It cannot forcibly unwind arbitrary native activity inside the process.

### State migration and failure decisions

Keep compatible Policy state across revisions. For a binding with the same name and logical plugin identity, preserve compatible state across source, prompt or configuration changes. A new binding starts fresh. A replacement with a different identity resets by default. An explicit `migrateState(previous)` can convert or reset JSON state, including for a replacement. Run migrations as pure transformations on copies. Reject incompatible state before retiring the old run. Retain removed binding state with its historical checkpoint.

| Interruption or decision                                | Durable outcome and recovery                                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Crash before submission                                 | Recover the active pair and discard the draft.                                                                           |
| Submission persisted after the last ordinary checkpoint | Recover the active pair and retain Pending. Restoration alone never activates it.                                        |
| Invalid parent, failed migration or failed staging      | Preserve the old pair. Record the rejection or failure and release new resources.                                        |
| Old execution has exited, publication has not committed | Restart the old Revision at the saved safe point. Reconsider a still-valid Pending only at a later eligible safe point.  |
| Publication committed, routing or startup interrupted   | Restore the new pair. The consumed submission cannot be applied twice.                                                   |
| Execution fault after activation                        | Watchdog can retry the active pair, restore a prior matching pair, pause or stop. Account for effects from all attempts. |
| Poor optimization result with healthy execution         | Reflection may propose a later improvement. Watchdog has no code-editing role.                                           |

For a user-directed resume, a replacement Strategy or changed business configuration goes through the same revision checks and migration against the saved state. An authorized budget adjustment preserves spending to date. Keep the Application, target, baseline, assessment protocol, system bindings and trust boundary fixed. A change to those inputs requires a new experiment.

### Example within one unfinished experiment

Consider a variant of the example that groups five trials in each Session and saves an intermediate checkpoint after trial 4.

| Event                    | Active Revision | What the experiment can observe                                                                                                       |
| ------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Checkpoint after trial 4 | R0              | Reflection revises the `trial` plugin and submits R1. It remains Pending.                                                             |
| Trial 5                  | R0              | The same invocation uses the original plugin and selects C7 as the best candidate.                                                    |
| Session ends             | R0              | The Runtime saves five completed trials and the choice of C7. It prepares R1 from this state and retires R0.                          |
| Durable publication      | R1              | The migrated state points to C7. A crash before the decision restores R0 at five trials. A crash after it restores R1 at five trials. |
| Trial 6                  | R1              | A new invocation reads the counter and calls the revised plugin with C7 as its starting point.                                        |

The evidence for a successful switch includes the submitted diff, the published pair, the loaded binding and a subsequent call receipt from R1 in the same experiment. Showing that the changed behavior affected the search also requires evidence of delivery and use by that later call.

## Experience and evidence

### Read access and observation

`ctx.facts` provides read-only access to visible candidates, measurements and call records from the Manager. Support references, filters, pagination and asynchronous iteration over the same underlying records. A Strategy may choose to consult previous results explicitly. It never receives a second mutable store of experiment facts.

For custom input and output, a plugin can provide an optional `observe` projection. Record a bounded, sanitized JSON view alongside call identity, status, usage and available references. Omit or truncate data that cannot be projected safely and indicate the omission. Keep failed observation distinct from failed execution. A projection is useful for inspection, Memory and Reflection. It provides no replay contract.

Enforce provenance **before** listing, filtering, aggregating, returning a known ID or dereferencing an artifact. Apply the same access decision to facts, observations, Session views, Global findings, authorized history, Reflection material and Acceptance feedback.

- Use the actual task split, call ancestry, delivery boundary and permitted purpose. Parallel siblings cannot inspect one another's undelivered work. Preserve that boundary across restart.
- Carry restrictions through derived results, parent calls, summaries, notes and references. A renamed binding, Step or entity cannot make held-out material eligible for training.
- Optional binding and full Step path filters can narrow evidence. Exclusions win. An execution-only view omits scores, selection outcomes and free-form content that could disclose them.
- These guarantees apply to managed views. Host-level isolation is necessary when secrets or held-out material must be unreachable to arbitrary native code.

### Session Memory and Global Memory

Keep the behavior described in the [Memory guide](../../users/guides/memory.md) for recording, scoped reads and publication. The scheduling changes below adapt that behavior to the common execution Session.

- Default to Memory for a tool-capable Agent. A setup with no Agent or only text-only workers defaults to off. `memory: false` disables Memory. `dreaming: false` retains recording and lookup without consolidation. Resumed experiments keep their locked settings.
- Build the Session index from attempts, calls, candidate and measurement references, optional notes, activated revisions and Watchdog recovery outcomes. Recording requires no model inference. A failed or interrupted Attempt remains inspectable.
- Retain `ctx.memory.write` for authorized Policy notes. Validate full references and deduplicate the same note ID and content. Reject conflicting content. Reconcile an uncertain write using its own receipt. Other writers keep their independent authorizations.
- Pin the Global version and authorized history snapshots at startup. Sharing a library grants no raw experiment access. Preserve on-demand `session_index`, `session_query`, `global_index` and `global_query`. Brief tool guidance can describe availability. Searches and recommendations never run automatically on the Agent's behalf.

### Dreaming

By default, check for new material once on normal experiment completion. Optional `session-completed` scheduling checks every N successfully completed Sessions and reviews any remainder at normal completion. Deduplicate unchanged material even if a previous review produced no findings. A new measurement can make an earlier Session eligible again. Attempts, Steps, ordinary checkpoints and aborted Sessions do not advance this counter. Cancellation never implies successful completion.

Keep `policy.memory.dreaming` selectable through `policyRef` and implement its orchestration in TypeScript. Run it under the fixed Memory binding with only `contract.memory.stage`, without an Application initial candidate or access to editable business bindings. The Lead can propose direct findings and scoped tasks. Run one Analyzer at a time on its assigned material. Invoke the Organizer only when there are findings to organize.

Preserve stage receipts, evidence limits, verification of cited material, cancellation, budget accounting and recovery of interrupted publication. The Runtime owns publication of immutable Global versions. Dreaming cannot trigger recursive business Sessions or change the pinned Global version seen by the current experiment.

## Migration

### Changes from the implementation baseline

The following observations refer to `13820435`. The right column defines the replacement boundary.

| Baseline                                                                                                                                                                                                                 | Target                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Built-in registration](../../../src/runtime/builtins.ts) loads executable YAML. The [Policy package](../../../src/runtime/policy/) contains both YAML execution and segmented TypeScript execution.                     | Register Strategy directories. Remove the executable YAML schema, compiler, expression and Step interpreters, AST edits and continuations. Remove the old TypeScript VM, fixed checkpoint tokens, positional replay and restricted import and time rules. |
| The [Recipe loader](../../../src/runtime/loaders/recipe.ts) requires explicit TS trust and rejects combinations with plugin evolution or the evaluation protocol.                                                        | Resolve one trusted Strategy for all algorithms. Allow business plugin evolution and optional independent assessment together.                                                                                                                            |
| The [Reflection guide](../../users/guides/reflection.md) defines `reflection: true` as parameter tuning. [Existing Recipes](../../../examples/artifacts/kernel/transpose-copy-triton/recipe.search.yaml) already use it. | Require explicit migration to the expanded trust scope before executing generated code. An old boolean alone cannot authorize that change.                                                                                                                |
| [Binding resolution](../../../src/runtime/loaders/binding.ts) merges configuration and retains declaration origins.                                                                                                      | Reuse those rules once for R0 and preserve the result for later edits and export.                                                                                                                                                                         |
| [Reflection](../../../src/runtime/evolution/reflection.ts) and [activation](../../../src/runtime/evolution/activation.ts) couple validated changes to live execution.                                                    | Split explicit submission from safe point activation and publish the active pair atomically.                                                                                                                                                              |
| [Evolution coordination](../../../src/runtime/evolution/coordinator.ts) and [Dreaming](../../../src/runtime/evolution/dreaming.ts) use existing loop and Step scheduling and a YAML stage Policy.                        | Use successful Session completion for periodic consolidation and retain the separate Memory stage contract.                                                                                                                                               |
| [Official evaluation](../../../src/runtime/manager/official-evaluation.ts) can project measurements and change the selected result.                                                                                      | Keep assessment reports separate from search measurements and preserve the Policy's final selection.                                                                                                                                                      |

### Built-ins and delivery

Preserve the registered IDs and the purpose of each algorithm. Share ordinary modules where the algorithms have common logic. Keep algorithm-specific parameters, default resources, search state and stopping rules in their respective Strategies.

| Existing IDs                                                                 | TypeScript destination                                                   |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `policy.greedy`                                                              | Greedy search, including shorthand Recipe resolution                     |
| `policy.parameter-grid`, `policy.parameter-agent`, `policy.parameter-optuna` | Parameter search with shared trial handling and separate search methods  |
| `policy.harness2`, `policy.wikiskill`                                        | Harness optimization with each algorithm's own target and task settings  |
| `policy.gym-rsi`, `policy.gepa`, `policy.operator-search`                    | Separate algorithms with their own business bindings and selection logic |
| `policy.memory.dreaming`                                                     | Locked Memory orchestration, outside the evolving Strategy               |

Preserve the Harness [definition lock](../../../src/runtime/manager/definition-lock.ts) and [SDK integration](../../../src/plugins/shared/evaluator-adapter/harness-runtime.ts). Inspect the effective bindings in both Recipe forms. Retain the benchmark profile, runtime overrides, candidate entry and build declarations. Save the opaque `runtimeLock` and have the SDK verify it on supported resumes. Use the same delivery writer for candidate calls and the selected result. Removing deterministic Policy replay leaves candidate reconstruction and delivery checks intact.

Migrate the SDK, public exports, examples, CLI checks, Dashboard, authoring skill and paired user guides together. Replace static YAML flow views with actual Session, Attempt, Step and call history. Show the active and pending revisions, diffs, activation failures and recovery decisions. The [build](../../../scripts/build.mjs) must ship editable built-in source, shared modules and resources. Verify installation and export through an [independent package consumer](../../../scripts/check-package.mjs).

### Historical experiments

Existing YAML and segmented TS experiments remain readable. They cannot resume under the new execution model. Read historical records through saved facts and snapshots without loading old executable code or rebuilding a Policy in the [saved experiment reader](../../../src/runtime/manager/saved-experiment.ts). Label unavailable detail explicitly. Start a new experiment with a migrated Strategy and an explicit trust decision. Keep no legacy execution path or automatic source conversion in the Runtime.

## Verification

### Required behavioral evidence

These scenarios describe the evidence needed from a future implementation. They are unexecuted design criteria.

| Scenario                          | Observable result                                                                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Repeated sampling and concurrency | Equal direct and nested inputs produce distinct call IDs. Parallel work respects leases, explicit cancellation and single-slot wait detection. A handled business failure can lead to a fallback.      |
| Session recovery                  | A checkpoint inside a Session preserves its ID across Attempts. A same-name Session on a divergent path gets a fresh ID. Duplicate end delivery counts once, even with Memory disabled.                |
| Generation and activation         | A proposal submitted at `yield` survives a crash and an ordinary checkpoint. Only a later safe point switches execution. A stale parent or invalid migration leaves the active pair intact.            |
| Handoff under failure             | Inject failure on both sides of publication and lose its acknowledgement. Exactly one complete pair recovers. Catching the signal cannot restore access. A stalled old run never overlaps the new one. |
| Durable effects                   | A changed search path still reconciles uncertain writes. Rollback retains spending, committed facts and workspace changes while restoring the saved artifact reference.                                |
| Trust and replacement             | Old tuning-only Recipes require an explicit trust transition. Exercise all dependency levels, changed shared modules, isolated system bindings and exactly-once disposal.                              |
| Evidence and Memory               | Try hidden IDs, indirect references, renamed Steps and parallel reads. Confirm bounded observation, authorized history, final remainder checks and recovery of stage publication.                      |
| Independent assessment            | Replace a business Evaluator and verify that the fixed assessor, hidden inputs and selected candidate remain unchanged. Exercise disabled, failed and successful assessment.                           |
| Distribution and history          | Load every registered ID from the installed package, edit and re-import an export, verify Harness delivery in a different directory and inspect historical experiments without their interpreters.     |

### Engineering questions left for implementation

The exact trust migration prompt or configuration syntax, API for rejoining a saved Session, durable publication layout, classification of retryable staging failures and module invalidation strategy remain open. Validate Cordis disposal and Node module lifetime under repeated replacement, including native dependencies and a worker blocked in user code. These choices must preserve the execution, authority and recovery boundaries above.

### Scope of this record

The source review covered the execution, registration, evolution and assessment paths linked above. `pnpm check:docs`, Prettier and Git whitespace checks passed for the record. A separate check parsed the Recipe fragment, checked TypeScript syntax, matched all ten Policy IDs against the baseline and verified the predecessor document in Git history.

The examples describe proposed APIs. Syntax checks do not establish SDK compatibility. This record changes no Runtime behavior. No end-to-end experiment, model request, benchmark or score comparison was performed for this document.
