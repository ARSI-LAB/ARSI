# Adaptive Policy plugin evolution implementation plan

> **For agentic workers** · Use `superpowers:executing-plans` for native execution or `superpowers:subagent-driven-development` for delegated execution when authorized. Track the `- [ ]` steps separately once this record is delivered.

**Goal** · Let Reflection add, modify and replace Operation plugins while a Policy runs. First prove that a newly bound Operation changes the next WikiSkill proposal in the same experiment.

**Architecture** · Extend the existing Reflection draft and atomic Revision. Reuse one workspace, compiler, artifact and Worker protocol for code created from scratch, copied or imported. Keep host authorities in the Runtime and Manager.

**Tech stack** · TypeScript, esbuild, Node.js IPC, Cordis, JSON Schema, `node:test`, pnpm.

**Spec** · [Adaptive Policy design](../../design/2026-12-24/2026-12-24-adaptive-policy-plugin-evolution.md) · [简体中文](2026-12-24-plan-adaptive-policy-plugins-zh.md)

**Type and status** · Implementation plan, 2026-12-24, based on `ef704ec1`. Ready for review. No development batch or real run has started. The 18 decisions below refine the design. The final decision limits real experiments to **G3 only**.

## Global constraints

- Use Node.js `>=24.22.1 <25`, `pnpm@11.22.0`, strict TypeScript and the existing `rsi.recipe/v1` and `rsi.policy/v1` entrypoints. Keep the original Registry and source checkout intact.
- Keep Application, Reflection, Watchdog and the recovery Agent fixed. Resolve trusted control bindings before importing business overrides. A dynamic business Agent cannot take control of its own repair.
- Keep edit grants, execution grants and evidence access separate. New aliases share one ceiling. Replacement requires the destination's explicit grant. The host owns facts, budgets, leases, credentials and activation.
- Only the Worker loads generated code. Process separation and RPC authorization do not isolate host files or network access. Run validation without live business services. No sandbox, mandatory historical replay, container executor or autonomous package installation in this release.
- Only tests with deterministic inputs run by default. Keep run state under `.rsi/` and disposable probes under `.scratch/`. No build or runtime import from `examples/`. Do not reuse a previous experiment's authorization or budget.

## Review focus

| Risk                                                                              | Required behavior                                                                                     | Test owner |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------- |
| A source file changes after a green preview                                       | Invalidate the build, test report and dependent binding readiness. Activate only the rechecked bytes. | T2, T4     |
| A pending alias resolves to the wrong contract or a privileged target             | Reject the entire graph, including indirect calls through built-ins.                                  | T5         |
| A cancelled call hangs while a sibling completes                                  | Admit no new work, retain confirmed results, reconcile unknown effects.                               | T6, T7     |
| Publication succeeds but acknowledgement is lost                                  | Restore the one committed activation without repeating training or debiting twice.                    | T4, T9     |
| A copied or imported plugin depends on a local path or carries control privileges | Reject it before executing code. Test from an independent installation.                               | T8, T10    |

---

## Milestones and decision register

**First acceptance gate · T1–T4.** Start with the failing scenario in [section 1 of the design](../../design/2026-12-24/2026-12-24-adaptive-policy-plugin-evolution.md). A controlled Agent writes real TypeScript. The real builder, Worker, tool path, compiler and Manager must carry the diagnostic from M into `propose` before the experiment ends. Stop at this gate if that evidence is missing. Do not hardcode the analyzer or register it at startup.

**Complete the implementation · T5–T10.** Add the full dependency graph, special services, concurrency, source copies, recovery, export and observation. **Real acceptance · T11.** Execute the two G3 phases only after the local gates pass and run parameters are confirmed.

| Round | Confirmed implementation choice                                                                                   | Owner   |
| ----- | ----------------------------------------------------------------------------------------------------------------- | ------- |
| 01    | Prove the smallest end-to-end change first, using production interfaces throughout.                               | T1–T4   |
| 02    | Edit normal files and provide specialized development tools in one Reflection session.                            | T3      |
| 03    | Generate standard TypeScript plugin scaffolds using `OperationDefinition` and `PluginContract`.                   | T3      |
| 04    | Keep `plugin_bind` independent of development. Runtime maintains the proposed registration and `require` changes. | T3–T5   |
| 05    | Declare required capabilities explicitly. Check at binding and on every invocation.                               | T1, T5  |
| 06    | Resolve references such as `config.agentRef` by contract instead of baking an experiment alias into code.         | T5      |
| 07    | Support forward references while editing. No unresolved edge can activate.                                        | T5      |
| 08    | Retain a Worker per binding version and data scope. Reuse unchanged compatible instances.                         | T4, T7  |
| 09    | Let each plugin declare `maxInFlight`. Recipe can lower the ceiling. Default to serial execution.                 | T7      |
| 10    | After cancellation grace expires, drain siblings under a deadline, then replace the Worker.                       | T7      |
| 11    | Separate the context proxy, bidirectional RPC and transport. Implement Node IPC first.                            | T2, T6  |
| 12    | Adapt callback and resource APIs individually. Keep callback bodies local.                                        | T6      |
| 13    | Strict TypeScript checks followed by an esbuild ESM bundle and source map.                                        | T2      |
| 14    | Ship built-in source snapshots in the package and accept explicit external source directories.                    | T8      |
| 15    | Rebuild a minimal source tree with original relative paths and private copies where needed.                       | T8      |
| 16    | Infer static dependencies, add declared assets and recheck changed imports.                                       | T8      |
| 17    | Run deterministic integration, directed plugin development, then autonomous evolution.                            | T4, T11 |
| 18    | Run G3 only. Keep the search's own validation and selection. No experimental control arms.                        | T11     |

## File ownership and execution rules

Paths below are relative to the repository. Under `src/runtime/`, use `evolution/` for grants, tool sessions, revisions and portability, `loaders/` for external declarations, `services/plugin-execution/` for build and process mechanics, and `manager/` for binding lifetime and effect admission. Keep the existing `watchdog/` responsible for supervision. Keep shared contracts in `src/contracts/`. Only `src/runtime/builtins.ts` assembles built-in plugins.

Each batch lists new files, files to edit and one new focused test. Under `docs/users/guides/`, update both `<topic>.md` and `<topic>_zh.md` in the owning batch. Proposed interfaces, file names and example values below guide implementation. They do not describe commands or fields already shipped.

- Follow the test → failure → implementation → pass → commit steps in each batch. The assertion block specifies what the test must observe using its own fixture. Run each named command from the root. Treat missing dependencies as setup errors.
- Before each commit, review the diff and guides, stage only the batch, then run `git diff --cached --check` and `pnpm check`. Require exit 0. Also run `pnpm check:package` where specified. Commit with the listed title and push to the active PR branch according to repository instructions. If a check is unavailable, record why it remains unverified.
- The first test scenario uses the real `policy.wikiskill` with a deterministic evaluator, a scripted Agent backend and temporary files. Use [the Manager test fixture](../../../tests/helpers/manager-fixture.ts) and [existing Reflection cases](../../../tests/unit/reflection-strategy.test.ts) as references. At the T4 gate substitute only external dependencies. No alternate Policy interpreter or fake activator.

## A · Make one generated Operation useful in the current round

### Records shared between batches

| Record             | Owner and minimum fields                                                                                                                                                                         | When to invalidate or reject                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `PluginGrants`     | T1 locks the editing modes, evidence view, services, downstream aliases, limits and dependency policy for each scope.                                                                            | A missing grant denies the operation. The plugin cannot widen a grant.                                                    |
| `DraftSnapshot`    | T3 holds `draftId`, parent Revision, next execution boundary and tree digest. `BindingChange` records intent, alias, expected previous identity, workspace, implementation, contract and config. | Any source, test, resource or dependency change invalidates the affected checks. An obsolete parent requires a new draft. |
| `PluginArtifact`   | T2 owns source and build identity. Record logical plugin ID, contract ID and schema digests, config schema, capabilities, concurrency, entry, lock and content digests.                          | Bindings reuse the artifact only by digest. No experiment grants or call state travel with it.                            |
| `PreparedRevision` | T4 links a validated Policy and continuation to the complete binding map, artifact digests and disposable prepared instances. Only durable data enters the activation record.                    | A mismatch at publication releases the prepared instances. No process ID identifies a durable version.                    |
| `WorkerCall`       | T4 assigns Revision, binding, attempt, input, deadline and authorized scope to a host-owned call ID. T6 associates child requests. T7 schedules it.                                              | Revoke handles on completion. A result arriving after cancellation cannot publish new effects.                            |

The handoff is ordered by ownership. T2 can validate one source tree without a draft. T3 can prepare a draft without publication. T4 introduces live dispatch. T5–T10 broaden that same path.

### T1 · Separate edit authority from execution authority

- **Create**　`src/contracts/plugin-evolution.ts`, `src/runtime/evolution/plugin-grants.ts`, `tests/helpers/adaptive-wikiskill.ts`
- **Edit**　`src/contracts/operation.ts`, `src/contracts/recipe.ts`, `src/contracts/runtime-evolution.ts`, `src/contracts/index.ts`, `src/runtime/loaders/recipe.ts`, `src/runtime/evolution/validation.ts`, `src/runtime/evolution/schema.ts`, `src/runtime/manager/definition-lock.ts`, `scripts/check-package.mjs`
- **Test**　`tests/unit/adaptive-grants.test.ts`
- **Guides**　[configuration](../../users/guides/configuration.md), [reflection](../../users/guides/reflection.md), [writing-plugins](../../users/guides/writing-plugins.md)

**Interfaces**　Extend `OperationDefinition` with optional `capabilities` and `concurrency`. Add `resolvePluginGrants(input: GrantInput): PluginGrants`. Input combines validated `pluginRuntime`, Reflection targets and the original bindings. Return immutable per-target limits and edit modes.

- [ ] Write `locks execution and editing independently` with these observations.

```ts
assert.deepEqual(legacy.pluginEdits, []);
assert.equal(importOnly.canExecute, true);
assert.deepEqual(importOnly.pluginEdits, []);
assert.equal(denied.workerStarts, 0);
assert.match(denied.reason, /pluginRuntime/);
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-grants.test.ts` and confirm the failure. The loader does not yet recognize the new grants.
- [ ] Build a one-round WikiSkill fixture with disjoint synthetic splits, one training failure, a unique missing-header marker and an Agent transcript. Verify the unchanged flow first. Defer the assertion on the generated step to T4.
- [ ] Parse the two files in design section 4 separately. No `pluginRuntime` means no dynamic execution. No `targets.plugins` means no code editing, even with `reflection: true`. Require `create` plus `targets.policy` to introduce a dependency and consumer. Keep State, triggers, credentials and resources independently protected.
- [ ] Validate nonnegative `maxAddedBindings` and `maxRepairAttempts` (repair defaults to zero), positive `workerTimeoutSeconds` and exact npm versions. Count distinct active additions including imports before building. Reject unknown services, duplicate modes, incompatible exclusions and protected aliases.
- [ ] Pin control implementations before overrides. Lock resolved grants and build inputs without secrets. Test that changing grants invalidates resume and old recipes still load. Check public types from the installed `arsi/contracts` entrypoint.
- [ ] Re-run the focused command and `pnpm check:package`. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Lock dynamic plugin grants independently of Reflection edits`.

### T2 · Build, test and seal a single TypeScript Operation

- **Create**　`src/runtime/services/plugin-execution/build.ts`, `src/runtime/services/plugin-execution/executor.ts`, `src/runtime/services/plugin-execution/ipc.ts`, `src/runtime/services/plugin-execution/worker.ts`, `src/runtime/services/plugin-execution/proxy.ts`
- **Edit**　`package.json`, `pnpm-lock.yaml`, `scripts/check-package.mjs`
- **Test**　`tests/unit/adaptive-plugin-build.test.ts`
- **Guides**　[writing-plugins](../../users/guides/writing-plugins.md)

**Interfaces**　`buildPlugin(input: BuildInput, signal: AbortSignal): Promise<BuildResult>` consumes captured files, toolchain and grants. `PluginExecutor.prepare(artifact: PluginArtifact, scope: WorkerScope, signal: AbortSignal): Promise<PluginWorker>` owns startup. Its handle provides `execute(call: WorkerCall): Promise<JsonValue>` and `dispose(): Promise<void>`.

- [ ] Write `seals only the tested input and loads outside the host` with these observations.

```ts
assert.notEqual(loaded.pid, process.pid);
assert.equal(loaded.digest, sealed.digest);
assert.notEqual(edited.inputDigest, preview.inputDigest);
assert.equal(edited.canActivate, false);
assert.equal(typeError.workerStarts, 0);
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-plugin-build.test.ts` and confirm the failure. A sealed build cannot be loaded by an independent Worker yet.
- [ ] Declare runtime dependencies with `pnpm add --save-prod --save-exact typescript@5.9.3 esbuild@0.28.2 @types/node@24.10.1`. Keep a single entry per package. Verify production-only installation, type resolution and execution from a temporary consumer.
- [ ] In `build.ts` reject unsafe paths, links and unresolved imports before compilation. Start with local files and public contracts. Key builds by source, tests, resources, dependency lock, platform, Node, TypeScript, esbuild, Worker API and options. Use a strict TypeScript Program with no emit, then bundle `dist/plugin.mjs` and `dist/plugin.mjs.map` for Node ESM. Bound and map diagnostics to source locations.
- [ ] Implement `child_process.fork` with a minimal environment, dedicated cwd and IPC. Separate versioned request correlation from transport. A disposable Worker extracts the definition, loads, creates, runs fixture tests and disposes. Validate JSON schemas, handshake, sample I/O, and invalid responses on the host. Permit only simulated `readEvidence` at this stage.
- [ ] Seal the exact tested sources, tests, `plugin.json`, `dependencies.lock` and outputs by digest. Store diagnostics and grants separately. Recheck final captured bytes, invalidate stale reports and reject tampering. Exercise failed tests, timeout, startup cancellation and process cleanup. Never import generated definitions in the host.
- [ ] Re-run the focused command and `pnpm check:package`. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Build and validate sealed TypeScript plugins in child processes`.

### T3 · Give Reflection a single editable workspace and seven tools

- **Create**　`src/runtime/evolution/plugin-tools.ts`
- **Edit**　`src/contracts/plugin-types/agent.ts`, `src/contracts/runtime/services.ts`, `src/plugins/shared/agent-editing/index.ts`, `src/runtime/services/agent-execution/execute-round.ts`, `src/runtime/services/agent-execution/edit-snapshot.ts`, `src/runtime/evolution/reflection.ts`, `src/runtime/evolution/strategy.ts`, `src/plugins/reflection-agent/service.ts`, `src/plugins/reflection-agent/prompt.md`
- **Test**　`tests/unit/adaptive-plugin-tools.test.ts`
- **Guides**　[reflection](../../users/guides/reflection.md), [writing-plugins](../../users/guides/writing-plugins.md)

**Interfaces**　Add `runPluginTool(request: PluginToolRequest, snapshot: DraftSnapshot, signal: AbortSignal): Promise<PluginToolResult>`. Use a discriminated request per tool. Return diagnostics and the resulting snapshot identity. Only scaffold and bind can return host edits.

- [ ] Write `keeps development independent of binding and live state` with these observations.

```ts
assert.deepEqual(scaffold.bindingNames, []);
assert.equal(bound.require.analyzer.contract, 'contract.failure-analysis');
assert.deepEqual(repeated.changes, bound.changes);
assert.equal(stale.applied, false);
assert.equal(active.revision, parent.revision);
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-plugin-tools.test.ts` and confirm the failure. The editing session has no scaffold or binding action.
- [ ] Keep `inspectFiles` read-only. Pass validated tool arguments through Agent delivery and the round executor. Gate the new handler on grants. For mutations compare `draftId` and the current tree digest, then apply a host-validated patch once to the same editing session. Cancellation or a conflicting edit leaves the tree unchanged.
- [ ] Use `plugin_inspect` for definitions, dependencies and accessible sources. `plugin_scaffold({id, contract})` creates types, `schema.ts`, `service.ts`, `index.ts` and a test template under `plugins/<workspace>/`. Include `contract.ts` only for a new contract. Reflection owns the implementation and tests through existing file tools.
- [ ] Run `plugin_build`, `plugin_test` and `plugin_validate` against one captured digest. Show type errors, failed cases, load checks and missing capabilities separately. A green preview never publishes anything. Let Reflection fix a broken implementation within the same session.
- [ ] Have `plugin_bind({binding, plugin, config})` derive the authorized add, modify or replace intent from source and parent identity. Maintain one entry per alias in host-owned `plugins/changes.json` and derive `require`. Repeating the same request is idempotent. Leave consumer edits to Reflection. Disallow direct edits to registration metadata.
- [ ] Extend `policy_validate`, `policy_inspect` and `policy_diff` with effective requirements and diagnostics. Preserve ordinary Reflection when plugin tools are disabled. Verify that a drafted source can remain unbound during development and cannot implicitly activate.
- [ ] Re-run the focused command. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Add draft-scoped plugin development and binding tools to Reflection`.

### T4 · Activate one Revision and prove same-round use

- **Create**　`src/runtime/evolution/plugin-revision.ts`
- **Edit**　`src/runtime/registry/index.ts`, `src/runtime/policy/policy.ts`, `src/runtime/policy/continuation.ts`, `src/runtime/evolution/strategy.ts`, `src/runtime/evolution/reflection.ts`, `src/runtime/evolution/records.ts`, `src/runtime/manager/activation.ts`, `src/runtime/manager/instances.ts`, `src/runtime/manager/calls.ts`, `tests/helpers/adaptive-wikiskill.ts`, `src/runtime/manager/index.ts`, `src/runtime/services/plugin-execution/proxy.ts`, `src/runtime/services/plugin-execution/ipc.ts`
- **Test**　`tests/unit/adaptive-wikiskill.test.ts`
- **Guides**　[writing-policies](../../users/guides/writing-policies.md), [reflection](../../users/guides/reflection.md)

**Interfaces**　`preparePluginRevision(draft: DraftSnapshot, parent: RevisionView, signal: AbortSignal): Promise<PreparedRevision>` resolves sealed artifacts and effective contracts. Activation takes ownership of prepared instances on publication. Failure disposes them. Baseline registration stays immutable.

- [ ] Write `uses a generated analyzer in the unfinished WikiSkill round` with these observations.

```ts
assert.deepEqual(trace.steps, ['train', 'diagnose', 'propose', 'validate']);
assert.deepEqual(trace.revisions, ['R0', 'R1', 'R1', 'R1']);
assert.equal(trace.loadedDigest, trace.sealedDigest);
assert.equal(trace.diagnoseInput.measurementRef, trace.trainRef);
assert.equal(trace.proposerInput.goal, trace.diagnoseOutput.goal);
assert.ok(trace.proposerPrompt.includes(trace.trainingMarker));
assert.equal(trace.trainingDebits, 1);
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-wikiskill.test.ts` and confirm the failure. The current Policy retains the original requirements and cannot dispatch the new alias.
- [ ] Select the four named calls in the first search iteration and label actual Revision IDs R0/R1. Feed the T1 Agent only training evidence. It must use T3 to write and test `failure.analyzer`, add `contract.failure-analysis` and bind `analyzer`. Configure a changed proposal so validation runs. Generate the marker in the evaluator, never in the script or plugin.
- [ ] Replace the fixed-requirements assumption of `Policy.withBody` for authorized drafts. Compile the complete definition against a revision-local registry view. Preserve the public Policy interface and completed work. For the first live path proxy `readEvidence([measurementRef])` to the Manager using the admitted training scope. Require resolved dependencies and reject untrusted inputs. Reject unsupported operations until their adapters exist.
- [ ] At `before-step: propose` run due Memory first. Insert `diagnose` on the pending side. Connect `steps.train.output.measurementRef` to its input, then `steps.diagnose.output.goal` to the original Proposer. Enforce the original objective and a nonempty goal up to 2,000 characters in the fixture. Exercise missing evidence too.
- [ ] Revalidate captured bytes, grants, continuation and parent. Prepare one serial resident Worker per new binding version and scope. Persist immutable artifacts and the whole Revision, including flow, bindings, contracts, State, triggers, resources and continuation. Publish one activation against the expected parent. Advance frame and bindings from that record. Keep old calls pinned. Initialize authorized State additions only once and apply new triggers from the next boundary. Test that rollback retains committed State values.
- [ ] Reject an outdated parent, a changed file after testing, a moved completed step and cancellation before publication. No active change or leaked process is allowed. A semantic no-op creates no activation. Lose the acknowledgement after publication, restart and read back the same activation before dispatch. Verify one training receipt and one charge.
- [ ] Re-run the focused command. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Activate dynamic bindings and pending Policy steps atomically`.

## B · Resolve dependent Operations and run them safely

The T4 gate requires four separate observations from the same experiment. Match the sealed artifact to the write receipt, its digest to a Worker handshake, the dispatched call to its accepted input, and the returned diagnosis to the actual subsequent Proposer prompt. Repeat with a different marker to exclude a constant output. Validate rejection of an unpublished binding. Only then broaden the service surface.

### T5 · Resolve forward references and enforce every dependency edge

- **Create**　`src/runtime/evolution/plugin-bindings.ts`
- **Edit**　`src/runtime/loaders/binding.ts`, `src/runtime/evolution/plugin-tools.ts`, `src/runtime/evolution/plugin-revision.ts`, `src/runtime/evolution/evidence.ts`, `src/runtime/manager/calls.ts`, `src/runtime/manager/invoke-agent.ts`, `src/runtime/manager/instances.ts`
- **Test**　`tests/unit/adaptive-plugin-bindings.test.ts`
- **Guides**　[configuration](../../users/guides/configuration.md), [writing-plugins](../../users/guides/writing-plugins.md)

**Interfaces**　`resolvePluginBindings(changes: BindingChange[], parent: RevisionView, grants: PluginGrants, phase: "draft" | "final"): BindingGraph`. Nodes carry a contract digest, implementation, normalized config, effective grants and `pending` or `ready` status. Final resolution may return only ready nodes.

- [ ] Write `rechecks dependents and rejects indirect privilege expansion` with these observations.

```ts
assert.equal(first.analyzer.status, 'pending');
assert.equal(resolved.analyzer.status, 'ready');
assert.deepEqual(wrongContract.activations, []);
assert.equal(viaBuiltin.agentCalls, 0);
assert.equal(heldOut.evidenceReads, 0);
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-plugin-bindings.test.ts` and confirm the failure. Resolving an alias later does not yet recheck its dependents.
- [ ] Require generated definitions to enumerate `capabilities.services` and `capabilities.bindings`. For `{agentRef: 'contract.agent'}` read the alias from validated `config.agentRef`. Resolve the contract ID and both schema digests. Check implementation `configSchema` and existing `binding_schema`. For an Agent call, require `invokeAgent` in the service declaration and grant, plus the resolved alias in `invoke`. Test renaming the referred Agent.
- [ ] Allow only missing future nodes to remain pending. Recompute dependents after each bind. Reject known mismatches, forbidden targets and cycles immediately. At `policy_validate` and publication reject unresolved edges, unused additions, conflicting IDs and aliases without consumers. Count indirect consumers. Preserve `memory` as a dedicated target outside `require`.
- [ ] For `modify` require matching source, logical ID and contract. For `replace` retain alias and contract and require destination permission. Check an authorized clean-room replacement and a rejected change of output schema. No indirect change to a trusted control Agent.
- [ ] At each dispatch intersect caller, callee, data scope and Recipe limits. Check the downstream alias against `invoke` and its operation against service grants. Apply the same limits to built-ins. Reject recursion, forged measurement references and unknown or held-out evidence even through Policy inputs and nested Proposer calls.
- [ ] Re-run the focused command. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Resolve staged plugin dependencies and enforce transitive grants`.

### T6 · Adapt scoped Runtime services and callback lifetimes

- **Create**　`src/runtime/services/plugin-execution/rpc.ts`, `src/runtime/services/plugin-execution/leases.ts`
- **Edit**　`src/runtime/services/plugin-execution/proxy.ts`, `src/runtime/services/plugin-execution/ipc.ts`, `src/runtime/services/plugin-execution/worker.ts`, `src/runtime/manager/index.ts`, `src/runtime/manager/invoke-agent.ts`, `src/runtime/manager/calls.ts`, `src/runtime/manager/delivery.ts`, `src/runtime/evolution/memory.ts`
- **Test**　`tests/unit/adaptive-plugin-rpc.test.ts`
- **Guides**　[writing-plugins](../../users/guides/writing-plugins.md)

**Interfaces**　`PluginTransport.send(message: RpcMessage): Promise<void>` and the corresponding incoming stream carry versioned JSON. `servePluginRequest(scope: CallScope, request: ServiceRequest): Promise<JsonValue>` uses the host-owned parent. Keep the public `RuntimeContext.withInstance<T>` signature.

- [ ] Write `reclaims leases on cancellation and rejects a replayed service write` with these observations.

```ts
assert.equal(crash.activeLeases, 0);
assert.equal(cancelled.releaseCount, 1);
assert.equal(replay.commits, 1);
assert.equal(forged.admitted, false);
assert.equal(sibling.result, 'completed');
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-plugin-rpc.test.ts` and confirm the failure. The Worker lacks a scoped lease adapter.
- [ ] Keep `RuntimeContext` proxy, bidirectional RPC and Node IPC independent. Correlate session, request, call, attempt and response type. Use protocol messages for load, create, execute, service, cancel and dispose. Reject stale sessions, malformed responses, cross-run handles and unsolicited results. Bound bytes, outstanding requests and logs. Keep diagnostics off the protocol channel.
- [ ] Forward JSON operations such as `readEvidence` directly after T5 checks. Adapt `withInstance(candidateRef, capability, use)` as acquire → run `use` in Worker → release in `finally`. The host owns the real lease, deduplicates release and reclaims on death. Keep Agent tools, callbacks, resource capture and delivery checks with their owners. Reject unmapped API methods by name.
- [ ] Admit candidate proposals through Application validation and commit. The host finalizes Evaluator measurements, checks Selector references, publishes Memory and validates business Agent deliveries. Grant artifact handles only for the requested objects. Never transfer raw fact stores, unrestricted artifact readers, functions or credentials.
- [ ] Persist effect identities before dispatch. Test duplicate writes, cancellation during acquire, delayed replies after call completion and crash after dispatch. Reuse confirmed results and mark unresolved writes unknown. Enforce the original budget for nested calls.
- [ ] Re-run the focused command. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Proxy scoped plugin services and reclaim remote leases`.

### T7 · Control concurrency and replace a stuck Worker

- **Create**　`src/runtime/services/plugin-execution/worker-lifecycle.ts`
- **Edit**　`src/contracts/plugin-evolution.ts`, `src/runtime/manager/instances.ts`, `src/runtime/manager/calls.ts`, `src/runtime/manager/cleanup.ts`, `src/runtime/services/plugin-execution/executor.ts`, `src/runtime/services/plugin-execution/rpc.ts`
- **Test**　`tests/unit/adaptive-worker-lifecycle.test.ts`
- **Guides**　[configuration](../../users/guides/configuration.md), [writing-plugins](../../users/guides/writing-plugins.md)

**Interfaces**　`schedule(call: WorkerCall, signal: AbortSignal): Promise<JsonValue>` uses a host queue. `drain(reason: string, deadline: number): Promise<void>` stops admission. A session identifies the binding version. Each admitted call separately pins its Revision and attempt.

- [ ] Write `drains healthy siblings before starting a replacement` with these observations.

```ts
assert.equal(serial.peak, 1);
assert.equal(capped.peak, 2);
assert.deepEqual(events, [
  'cancel:A',
  'finish:B',
  'stop:old',
  'start:new',
  'run:C',
]);
assert.equal(lateReply.accepted, false);
assert.equal(cleanup.openHandles, 0);
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-worker-lifecycle.test.ts` and confirm the failure. A serial instance cannot admit two concurrent requests.
- [ ] Key resident instances by experiment, binding, artifact, normalized config, effective permissions, resolved dependencies and data scope. Reuse through unrelated Revisions. Change any identity input to prepare a distinct instance. Test two runs with identical aliases. Derive split from trusted task IDs and separate writable directories, sessions and handles. Reject unknown or mixed splits when isolation is required.
- [ ] Compute `min(definition.concurrency?.maxInFlight ?? 1, recipeCap)` where `recipeCap` comes from `pluginRuntime.added.maxInFlight` or `pluginRuntime.bindings.<name>.maxInFlight` and defaults to no extra limit. Accept only positive integers. Test a declaration of four capped at two. Queue on the host with per-request IDs, contexts, receipts, abort signals and the earliest applicable deadline. Remove cancelled queued calls before dispatch.
- [ ] Drive `starting → ready → draining → stopped` with a separate crash path. Send cancellation only to A and its descendants. If A ignores the grace period, stop accepting requests, allow B to finish under a bounded deadline, then terminate and await the old process before running C on a replacement. For cooperative cancellation retain a usable instance.
- [ ] Use explicit barriers to test both sibling completion and drain expiry. Preserve confirmed receipts and propagate unknown effects to T9. Test disposal during startup and cancellation during shutdown. Close listeners, timers, directories and leases. Keep experiment scheduler concurrency independent.
- [ ] Re-run the focused command. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Enforce per-binding concurrency and bounded Worker draining`.

## C · Modify existing implementations, recover and reuse them

### T8 · Create matched source snapshots and edit private copies

- **Create**　`src/runtime/loaders/plugin-sources.ts`, `src/runtime/services/plugin-execution/dependencies.ts`, `src/shared/excerpt.ts`, `src/shared/artifact-entries.ts`
- **Edit**　`scripts/build.mjs`, `scripts/check-package.mjs`, `scripts/check-architecture.mjs`, `src/contracts/plugin-evolution.ts`, `src/runtime/loaders/plugins.ts`, `src/runtime/services/plugin-execution/build.ts`, `src/runtime/evolution/plugin-tools.ts`, `src/plugins/proposer-agent/execution-context.ts`, `src/plugins/shared/agent-editing/project.ts`, `src/runtime/services/facts/evidence-packets.ts`, `src/runtime/storage/index.ts`, `src/runtime/evolution/memory.ts`, `src/runtime/evolution/candidate-evidence.ts`
- **Test**　`tests/unit/adaptive-plugin-sources.test.ts`
- **Guides**　[configuration](../../users/guides/configuration.md), [writing-plugins](../../users/guides/writing-plugins.md)

**Interfaces**　`resolvePluginSource(id: string, implementationDigest: string): PluginSourceSnapshot` returns verified relative files, entry, resources and origin. `collectDependencies(snapshot: PluginSourceSnapshot, changed: string[]): DependencyLock` feeds T2 for both copied and blank projects.

- [ ] Write `modifies only the copied proposer and rejects stale source identity` with these observations.

```ts
assert.equal(copy.pluginId, original.pluginId);
assert.notEqual(copy.artifactDigest, original.artifactDigest);
assert.equal(copy.contractDigest, original.contractDigest);
assert.deepEqual(after.sharedDigests, before.sharedDigests);
assert.equal(staleSource.workerStarts, 0);
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-plugin-sources.test.ts` and confirm the failure. The installed package lacks editable source snapshots.
- [ ] Extract the pure `excerpt` and `excludedArtifactEntries` helpers from their Runtime modules into shared files, migrate consumers and remove the two corresponding architecture exceptions. Do not ship storage, Manager or control logic to satisfy these imports.
- [ ] Emit eligible built-in snapshots and a manifest under `dist/plugin-sources/` in the main package. Accept explicit `pluginRuntime.sourceDirectories` relative to the Recipe for external entries. Verify registered ID, implementation digest and source tree identity. Fail closed on missing or ambiguous matches for `modify`. Keep independently authorized `replace` available.
- [ ] Use TypeScript resolution for imports, type dependencies, re-exports and literal dynamic imports. Supplement with declared resources for prompts, JSON, YAML and computed paths. Reject unbounded imports and undeclared resources. Preserve the original relative tree. Keep contracts and shared files read-only. Copy a selected helper privately into `internal/` and rewrite only local imports.
- [ ] Recheck changed imports and affected dependents while editing. Recompute the complete closure before sealing. Resolve only preauthorized exact package versions and lock transitive versions and integrity. Use a prepared isolated pnpm store keyed by lock and platform. Reject missing dependencies without fetching packages, running lifecycle scripts or editing the checkout.
- [ ] From a packaged consumer, modify a copied `proposer.agent`, exercise its edited helper, then replace it from scratch using T2 again. Verify each via an actual call under the new binding version. Verify different implementation IDs for replacement, unchanged contract and untouched Memory, Reflection and repository sources. Test a missing asset, a link escape, unauthorized npm import and a stale external directory.
- [ ] Re-run the focused command and `pnpm check:package`. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Package verified plugin sources and preserve private dependency trees`.

### T9 · Diagnose, repair and resume the original obligation

- **Create**　`src/runtime/evolution/plugin-repair.ts`
- **Edit**　`src/plugins/watchdog-agent/schema.ts`, `src/plugins/watchdog-agent/service.ts`, `src/plugins/watchdog-agent/skills/experiment-recovery/SKILL.md`, `src/runtime/watchdog/supervisor.ts`, `src/runtime/watchdog/worker.ts`, `src/runtime/watchdog/records.ts`, `src/runtime/watchdog/recovery.ts`, `src/runtime/evolution/runner.ts`, `src/runtime/manager/retry.ts`, `src/runtime/manager/activation.ts`, `src/runtime/policy/checkpoint.ts`
- **Test**　`tests/unit/adaptive-plugin-repair.test.ts`
- **Guides**　[watchdog](../../users/guides/watchdog.md), [reflection](../../users/guides/reflection.md)

**Interfaces**　Extend the Watchdog decision with `request-repair`. `repairPlugin(request: RepairRequest, signal: AbortSignal): Promise<RepairOutcome>` binds incident, Revision, binding, step path, call, attempt and filtered evidence. Outcomes are repaired, rolled back or blocked. Runtime owns activation.

- [ ] Write `repairs one invocation without losing confirmed work or replaying unknown writes` with these observations.

```ts
assert.notEqual(repaired.attemptId, failed.attemptId);
assert.equal(repaired.inputDigest, failed.inputDigest);
assert.equal(afterRestart.repairCount, 1);
assert.equal(unknown.dispatchCount, 1);
assert.equal(partialForeach.replayedItems, 0);
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-plugin-repair.test.ts` and confirm the failure. The Watchdog decision schema rejects the repair request.
- [ ] Classify infrastructure errors, reproducible defects and unknown external outcomes from receipts. Retry confirmed transient failures only through the existing retry owner. Reconcile unknowns first and block when proof is missing. A low reward alone is training feedback.
- [ ] In `repair` mode with active Reflection and a remaining allowance, persist the incident and increment the counter before requesting a bounded Reflection edit. Pin the trusted Agent and filter evidence. Limit edits to the faulty implementation or allowed config. Forbid deleting the step, changing its input, swapping its contract or recursively editing recovery. Test disabled, basic and exhausted modes.
- [ ] Use the ordinary T2–T5 checks and activation before the next normal trigger. Persist the resulting Revision, issue a linked new attempt and retain earlier usage. Reuse successful child calls only for matching scope and request. Inject crashes before publication and after publication but before in-memory adoption. Never double-charge.
- [ ] On exhaustion activate the nearest compatible committed ancestor as a new Revision. Retain committed State and unfinished obligations. If unsafe, block with a reason. Complete partially finished `foreach` items under their original Revision and switch only at a serial boundary. If an item cannot finish there, block without replaying siblings.
- [ ] Re-run the focused command. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Recover failed plugin calls through bounded Reflection repairs`.

### T10 · Export both forms and expose evidence of use

- **Create**　`src/runtime/evolution/portable-plugin.ts`
- **Edit**　`src/contracts/recipe.ts`, `src/contracts/observation.ts`, `src/runtime/evolution/portable.ts`, `src/runtime/loaders/strategy.ts`, `src/runtime/loaders/recipe.ts`, `src/runtime/manager/index.ts`, `src/runtime/services/revision-observation.ts`, `src/entries/cli/commands.ts`, `src/entries/web/evolution.ts`, `web/features/experiments/evolution.tsx`, `scripts/check-package.mjs`
- **Test**　`tests/unit/adaptive-plugin-portability.test.ts`
- **Guides**　[reflection](../../users/guides/reflection.md), [runtime-events](../../users/guides/runtime-events.md), [configuration](../../users/guides/configuration.md)

**Interfaces**　`exportPlugin(revisionId: string, binding: string, directory: string): Promise<void>` and full strategy export use the same directory writer. `loadPluginPackage(directory: string, grants: PluginGrants): Promise<PluginArtifact>` reauthorizes and rebuilds for a new experiment.

- [ ] Write `reauthorizes portable code without importing source-run state` with these observations.

```ts
assert.equal(strategy.pluginCopies, 1);
assert.equal(single.contractDigest, exported.contractDigest);
assert.deepEqual(imported.previousReceipts, []);
assert.equal(untrusted.workerStarts, 0);
assert.equal(loadedOnly.observedUse, 'unknown');
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-plugin-portability.test.ts` and confirm the failure. The existing exporter cannot restore a generated implementation in a clean install.
- [ ] Keep `rsi.strategy/v1` for existing data-only exports. Use an explicit new format for code-bearing strategies. Collect transitive dependencies once per digest under `plugins/<digest>/`. Include validated metadata, relative sources, resources, tests and lock. Exclude secrets, original grants, evidence, paths, Memory history, checkpoints and usage. Reject code in resource-only apply.
- [ ] Extend `arsi reflection export <revisionID> --to <directory>` with optional `--binding <alias>` for a committed binding. Accept `bindings.<name>.package` mutually exclusively with `plugin`. A single package must satisfy the existing requirement and cannot inject new steps. Validate local `policy.revision` and portable `policy.package` consistently.
- [ ] Verify paths, digests, declarations, target permissions, dependency availability and a trusted recovery Agent before loading code. Resolve contracts before compiling the Policy. Rebuild with T2 and T8. Initialize new State from declarations and require separate editing permission. For same-experiment resume pin the original executable identity and block unverifiable rebuilds.
- [ ] Round-trip both forms in a clean install without the original checkout. Reject tampering, stale paths, missing grants and replacement of the sole trusted Agent. Expose proposal, build, activation, load, call, observed consumption, costs and repair or rollback events through existing CLI and Dashboard queries. Redact payloads. Distinguish unknown usage from zero.
- [ ] Re-run the focused command and `pnpm check:package`. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Export reusable plugins and expose Revision usage evidence`.

## D · Verify G3 with WorkBuddy Office

T11 first delivers an offline report test and an opt-in runner. Its commit can pass with no model credentials. The two live phases are subsequent acceptance activities. No live phase is part of `pnpm check`.

### T11 · Prepare one G3 protocol and two real phases

- **Create**　`tests/integration/adaptive-office.test.ts`, `tests/helpers/adaptive-office-report.ts`
- **Test**　`tests/unit/adaptive-office-report.test.ts`
- **Guides**　[running-experiments](../../users/guides/running-experiments.md)

**Interfaces**　`summarizeG3(protocol: OfficeProtocol, receipts: readonly RunReceipt[]): G3Report` consumes public observations. Link experiment, Revision, binding, artifact, step path, attempt and downstream receipt. The report classifies development, actual use and measured task outcomes separately.

- [ ] Write `reports only G3 and separates activation from observed use` with these observations.

```ts
assert.deepEqual(report.groups, ['G3']);
assert.equal(loadOnly.observedUse, 'unknown');
assert.equal(autonomousNoEdit.pluginChanges, 0);
assert.equal(skippedValidation.protocolMatched, false);
assert.equal(missingUsage.knownTokens, null);
```

- [ ] Run `node --import tsx --test tests/unit/adaptive-office-report.test.ts` and confirm the failure. A trace with a load event alone cannot yet be classified by the G3 report.
- [ ] Build a fixture with activation but no subsequent call, a complete chain, an autonomous no-change run, unknown usage and a changed task list. Verify that score changes never stand in for plugin use. Flag missing or changed evaluation and selection receipts against an external frozen protocol.
- [ ] Require an explicit run manifest for the integration entrypoint. Validate distinct run IDs, the original bundle digest, disjoint Office splits, evaluator and selector, models, budgets, deadlines and plugin grants. Fail before requests when a field is missing. Store raw evidence under `.rsi/` and emit a redacted report.
- [ ] Use the existing [original Office Bundle](../../../examples/harness/dsh-gepa/baseline/bundle.yaml) and [WikiSkill Policy](../../../src/policies/wikiskill/policy.yaml). Construct a dedicated Office Recipe. Do not inherit TerminalBench tasks from the WikiSkill example or the GEPA prompt-only target. Record Candidate Skill paths under `plugins/office-base/skills/` separately from optimizer source and binding changes.
- [ ] Re-run the focused command. Require all cases to pass.
- [ ] Apply the batch checks and commit as `[feature] Add explicit G3 Office acceptance runs and evidence reports`.

### Live acceptance after T11

**G3 only** · Original DSH Office Bundle, WorkBuddy Office, `policy.wikiskill`, Wiki Memory, Reflection, Policy edits, State edits, plugin evolution and automatic repair enabled. Set `watchdog.mode` to `repair` with a positive bounded repair allowance. Keep the trusted recovery path, task splits, evaluator, scoring and selection fixed outside the editable draft. Limit optimizer and repair evidence to the training view. Exclude validation and test results. No G0, G1, G2, additional baseline run or A/B allocation. Keep WikiSkill's internal baseline, candidate validation and selection.

| Stage                   | Input to Reflection                                                                                                                                                                                        | Evidence required to report success                                                                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local prerequisite      | Deterministic cases T1–T10, using T4 as the reference trace                                                                                                                                                | Actual compiler, IPC, Manager, Worker's output, failure injection and clean installation all checked. No live inference.                                                                                         |
| G3 phase 1 · directed   | Ask a real model to develop a failure analyzer and connect it before `propose`. Supply neither source code nor a finished contract.                                                                        | Reflection designs, builds and tests it. A single activation changes the remaining flow. Match the four T4 observations and resulting proposal to receipts in that running experiment.                           |
| G3 phase 2 · autonomous | Start from the same original Bundle with fresh State, Memory and revisions. Give only the objective, allowed history, tools and grants. Supply no plugin name, example, phase 1 output or mandate to edit. | Record its actual decision, created, modified or replaced plugins, flow and State changes, and subsequent use. Report a voluntary no-change honestly. Claim autonomous plugin use only with downstream evidence. |

- [ ] Before model calls confirm the concrete versions, task IDs and counts, scoring rules, rounds, concurrency, budgets, deadlines and grants for this run. Keep two independent run IDs and the same frozen evaluation protocol. No inherited evaluation allowance. Keep the manifest outside version control.
- [ ] Build once with `pnpm build`. Set `MANIFEST_PATH` to the approved local file. Each phase supplies its own `RECIPE` and `EXPERIMENT_ID` from that file. The planned runner uses `pnpm arsi doctor "$RECIPE"` before `pnpm arsi run "$RECIPE" --id "$EXPERIMENT_ID"`. Invoke it once per phase with `G3_MANIFEST="$MANIFEST_PATH" G3_PHASE=directed node --import tsx --test tests/integration/adaptive-office.test.ts`, then change `directed` to `autonomous`. Do not run the underlying CLI separately.
- [ ] Require phase 1 engineering and use evidence before phase 2. For a failure identify configuration, implementation, infrastructure or uncertain effects, preserve the failing evidence and apply T9. Resume only from a compatible committed checkpoint. Record any new run ID and charges. Stop on unresolved outcomes or exhausted budget.
- [ ] For each phase report the configured reward metric, whole-task success with denominator, frozen holdout result, known and unknown usage, wall time, build and test overhead, failures, repairs and rollbacks. Include the actual changed Skill paths, implementation and contract digests, proposed and activated revisions and downstream receipt IDs. State whether each task result matches the frozen protocol. Missing evaluation stays unmeasured.

**Interpretation** · Distinguish engineering success (build, test, load and activation), online evolution (subsequent use in the same unfinished experiment), and measured quality or efficiency. The phases answer different questions. G3 describes absolute results and the search trajectory. No causal attribution to individual mechanisms or claim of a reproducible improvement follows from this single group.

## Actual verification of this plan

On 2026-12-24, both documents passed `pnpm check:docs`, Prettier and `git diff --cached --check`. A local consistency check matched 18 decisions, 11 batches, file paths, commands and 11 TypeScript assertion examples per language. It checked relative links, existing edit targets, proposed path collisions and example syntax. The examples require future fixtures and did not run as tests.

The baseline command `node --import tsx --test tests/unit/wikiskill-policy.test.ts tests/unit/reflection-strategy.test.ts` passed all 15 existing tests. A separate static check compiled the design's WikiSkill flow with a manually registered contract and rejected a missing contract, an extra input field, an empty goal and an oversized goal.

Only this plan was added. T1–T11 remain unimplemented. No generated plugin was executed, no real model or G3 evaluation was started, and no change in quality was measured.
