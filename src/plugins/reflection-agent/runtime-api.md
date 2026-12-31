# Strategy Runtime API

Use this reference while editing `candidate/`. Search for a method or
heading and read the relevant section. These interfaces run inside the
Policy or a local plugin **after activation**. During Reflection use the
supplied files and development tools. The reference grants no access to
additional facts, services, task data or credentials.

| Task                                                          | Section                                      |
| ------------------------------------------------------------- | -------------------------------------------- |
| Change a binding, setting, import or dependency               | Strategy files and configuration             |
| Design a search loop or coordinate calls                      | Policy context · Sessions and coordination   |
| Read history, preserve large values or write notes            | Facts, artifacts and Memory                  |
| Add a business operation, lease an instance or record results | Local plugins · Application and measurements |
| Continue an unfinished experiment                             | Migration and recovery                       |
| Adapt working code                                            | Examples · Verification                      |

## Strategy files and configuration

Start at `candidate/<editConstraints.entry>` using the relative entry from
`context/input.json`. The directory containing `policy.ts` can be nested.
Keep the entry location, registered Policy ID, experiment inputs and
delivery obligations stable. Leave `strategy.layout.json` to the Runtime.

- `policy.ts` default-exports `definePolicy({ id, async run(ctx) { ... } })`.
  Optional fields include `description`, `require`, `inputSchema`, `input`,
  `configSchema`, scalar `config` defaults, `stateSchema`, `state`,
  `outputSchema`, `defaults` and `migrateState`. Use an explicit schema for
  structured configuration. Declare Policy metadata in `definePolicy`.
- `bindings.ts` may default-export `defineBindings({ ... })` or a factory
  receiving `{ application }`. It must supply every selected local
  implementation on each load. Keep imports and factories deterministic.
- `config.json` contains exactly `policy` and `bindings`. Each binding is
  `{ "plugin": "...", "config": {} }` with its full effective configuration.
  Edit this file even if you also change defaults. A revision cannot rely
  on deleted values being restored. Keep resource paths relative to their
  declaration and inside the draft.
- `require` maps binding names to contract IDs. Respect explicit
  requirements when replacing an implementation. The loader can infer
  missing requirements from selected bindings. Update callers, schemas,
  resources and configuration together. Delete obsolete requirements.
- A registered implementation uses its registered ID. Select a local
  implementation with `local.<logical-id>`, without a revision suffix.
  A local plugin ID defaults to the declaring binding name. Keep IDs
  unique across distinct implementations. Use names beginning with a
  letter followed by letters, digits, underscores, dots or hyphens.
  Avoid reserved binding names `application`, `memory`, `reflection`,
  `watchdog`, `acceptance`, `constructor` and `prototype`.

### Imports and dependencies

Use ordinary strict TypeScript. Import `definePolicy`, `defineBindings`,
`definePlugin` and types such as `PolicyContext`, `PluginContext`,
`JsonObject` and `JsonValue` from `arsi/policy`. Public contracts are
available from `arsi/contracts`. The loader also recognizes `arsi`,
Node built-ins, relative imports inside selected sources and packages
declared in the entry directory's `package.json`. Use relative module
imports such as `./rank.js` for `rank.ts`. A bundled module's
`import.meta.url` points to the generated module near the entry.

The experiment fixes `permissions.dependencies` at startup. Let the
Runtime perform dependency installation during checks.

| Mode               | Installation rules                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `locked` (default) | Preserve installation inputs and `pnpm-lock.yaml`. Declared packages require a lock. Installation uses the frozen lock and disables scripts.        |
| `registry`         | Registry package versions are allowed. Avoid external sources and resolution overrides. The installer can regenerate the lock and disables scripts. |
| `unrestricted`     | Other dependency sources and install scripts are possible within the experiment's authorization.                                                    |

Keep generated files, private configuration and credentials out of the
draft. Native Node access inherits worker privileges. Use only permitted
resources. Keep module initialization free of external effects.

## Policy context

`run(ctx)` is asynchronous. Return JSON compatible with `outputSchema`
and the experiment's delivery pointers. Check the existing Policy before
changing result fields. A delivered measurement must describe the selected
candidate.

| Member                                                          | Use                                                                                                                                                       |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.input` and `ctx.config`                                    | Read-only Policy input and effective configuration.                                                                                                       |
| `ctx.application.initialCandidate` and `ctx.application.config` | Initial candidate reference and optional read-only Application configuration. Honor any explicitly supported Policy input override.                       |
| `ctx.state`                                                     | Mutate fields of the checkpointed JSON object. Keep the search cursor, incumbent, measured alternatives and pending work here.                            |
| `ctx.signal`                                                    | Observe cancellation. Use `throwIfAborted()` before expensive or irreversible work.                                                                       |
| `ctx.reportProgress({ name, current, total? })`                 | Report progress for display. Save the actual cursor in state.                                                                                             |
| `ctx.workspace` and `ctx.sharedWorkspace`                       | Policy-owned directory and a directory shared with plugins. Coordinate ownership of mutable files. Workspace writes survive independently of checkpoints. |

### Managed calls

`await ctx.invoke(binding, input, { step, signal })` calls a business
binding by name, such as `proposer`. The options and both fields are
optional. Use `step` to nest one call under a named Step and `signal`
to cancel that call. Registered operations enforce their contract.
For local operations a generic result type on `invoke<T>`
describes the expected value and provides no runtime validation. Validate
external data before use.

The Runtime owns admission, call receipts, operation limits and cancellation.
Respect per-binding concurrency. Bound parallel work by both budget and
capacity. A rejected promise or a winning `Promise.race` branch leaves
other calls running. Pass an explicit signal to cancel unwanted work and
await cleanup. Distinguish business rejection, no change, cancellation,
execution failure and unknown effects. Never count failures as successful
observations or retry an uncertain write blindly.

## Sessions and coordination

Group meaningful optimization work with
`await ctx.session.run(name, async () => { ... })`. Update the cursor and
selected references **inside** the callback before normal completion.
Session names may repeat. Each new Session gets its own ID. Sessions
cannot nest.

For manual control, await `ctx.session.start(name)` and `ctx.session.end()`.
`ctx.session.current` gives the ID or `default` outside an explicit Session.
If `ctx.session.resumable` contains `{ id, name }`, use
`await ctx.session.resume(id)` to continue that Session in a new attempt.
Finish any open Session before returning from `run`.

`await ctx.step(name, callback)` groups calls for observation and evidence
filters. Steps do not save progress or trigger handoff. Retain Step and
binding names relied on by existing evidence filters where possible.

| Awaited operation           | Effect                                                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.once(key, initialize)` | Share an in-flight initialization and checkpoint its JSON result for reuse by key. A crash before publication can repeat the initializer. |
| `ctx.yield()`               | Offer an opportunity for generation. Do not rely on it for a checkpoint or activation.                                                    |
| `ctx.checkpoint(name?)`     | Save progress and offer a generation opportunity. Execution continues on the current revision.                                            |
| `ctx.safePoint()`           | Coordinate outstanding work, save progress and allow a pending revision to take over.                                                     |
| Normal Session completion   | Save progress, count the completed Session and allow activation. A failed or cancelled attempt does not count.                            |

Reflection eligibility depends on the configured trigger, evidence,
pending revisions and budget. No Policy call forces a revision. Avoid
overlapping coordination requests. A coordinator waits for other managed
work, so a parallel callback must never wait for that coordinator to return.
Own and stop any background tasks you create.

## Facts, artifacts and Memory

Policy and local plugin contexts expose the same scoped query interfaces.

- `await ctx.facts.get(kind, id)` returns a visible JSON object or
  `undefined`. Use call IDs for `calls` and record references for
  `candidates`, `measurements` and `acceptance`.
- `await ctx.facts.list(kind, filters?)` returns an array.
  `for await (const row of ctx.facts.iterate(kind, filters))` streams it.
  Filters include `binding`, `status`, `sessionId`, slash-separated `step`,
  and nonnegative integer `offset` and `limit`. Derive order from the
  records if order matters.
- Visibility depends on delivered calls, provenance and authorized task
  scope. Nested work becomes visible through its delivered parent.
  A missing record may be outside the view. `acceptance` exposes only
  authorized successful validation feedback. Use only pagination filters
  for this collection. Hidden tests and raw acceptance evidence stay private.
- `await ctx.artifacts.put(jsonValue)` returns a Strategy artifact handle.
  Store the handle in state. `await ctx.artifacts.read(handle)` checks
  ownership and visibility. Raw artifact IDs, candidate references and
  measurement references are different kinds of identifiers.
- When authorized, the Policy can call
  `await ctx.memory.write({ id, text, refs })`. Use a stable note ID,
  nonblank text up to 4096 characters and optional full candidate or
  measurement references. Await the contributing calls first. Notes inherit
  visibility from delivered work even if `refs` is omitted. An identical
  repeat preserves the original note. A conflicting body is rejected.
  Leave uncertain writes to Runtime recovery.

## Local plugins

Use a function for pure local logic. Use a local plugin for a separately
managed operation with its own config, services, state or lifecycle.

`definePlugin` accepts either `execute(input, ctx)` with optional
`dispose()`, or `create(config, setup)` returning an instance with those
methods. `setup` supplies `bindingId`, `event` and `signal`. Execution
handles arrive in `execute`. Dispose owned listeners and resources.
Do not retain per-call handles between invocations.

- Set `contract` for an explicit public input/output contract. Without a
  contract a local operation may exchange native in-process values. Use
  `observe({ input, output })` for a small, sanitized JSON observation.
  Observations may be omitted or truncated and cannot restore live objects.
- `configSchema` validates plugin settings. `concurrency` is a positive
  integer limiting concurrent calls. Declare `inject: ['analysis']` to
  call `await ctx.services.analysis.invoke(input, options)`. Alternatively,
  `ctx.invoke(binding, input, options)` calls a business binding. Both
  support an optional `{ signal }`. System bindings are Runtime-owned.
- `ctx.config`, `ctx.state`, `ctx.signal`, `ctx.facts` and `ctx.artifacts`
  have the corresponding plugin scope. `ctx.workspace` belongs to the
  binding. `ctx.sharedWorkspace` is shared with the Policy and other plugins.
  Only JSON state is checkpointed. Serialize conflicting state updates.
- `ctx.experimentId`, `ctx.callId`, `ctx.bindingId` and `ctx.idempotencyKey`
  identify the execution. Use the supplied identity for owned effects.
  A later call after recovery may be a new operation. Reconcile durable
  outcomes before repeating external work.

### Application and measurements

The following operations belong to the **plugin** context.

- `await ctx.applicationMetadata()` returns `target`, `capabilities` and
  `initialCandidateRef`. Check the target and capability before acting.
- `ctx.application(input)` permits `validate` with `parentCandidateRef`
  and `artifactRef`, or `commit` with `parentCandidateRef` and `editRef`.
  Both support `editConstraints`. Use valid Application references and
  permissions. A commit can return `created` or `no-change`. Preserve the
  returned candidate identity. The Application owns edits and validation.
- `await ctx.withInstance(candidateRef, capability, async execution => ...)`
  brackets instance acquisition and release. Await all uses inside the
  callback. Never retain an instance after return or release it manually.
- `await ctx.recordMeasurement(value)` records an actual Measurement for
  this experiment and call and returns its reference. Supply the candidate,
  correct ownership IDs, evaluator identity, status, coverage, comparison
  key, metrics and required provenance and artifact references. The Runtime
  validates the record and its artifacts. Prefer an existing Evaluator when
  it already owns this protocol. Keep proxy scores separate from verified
  measurements and independent acceptance.
- `await ctx.charge(metric, amount)` debits a finite nonnegative amount
  for work whose accounting the plugin owns. Managed calls already count
  toward operations. Avoid double charging and account for authorized
  extra evaluations. No Strategy method raises experiment limits.
  Budget exhaustion, cancellation and unknown outcomes can stop execution.

## Migration and recovery

The Runtime can prepare a checked revision while the old Policy still
owns execution. At handoff it uses the **latest checkpoint**, which may
be newer than the observations that motivated the change. Invalid
migration or preparation keeps the current revision. On a successful
switch the old context loses managed access, instances retire and the
new `run(ctx)` starts at the entry. Use `finally` for local cleanup.

- A new Policy inherits the saved JSON state. Initial `state` only seeds a
  new experiment. To change shape, supply a pure synchronous
  `migrateState(previous)` returning a JSON object valid under the new
  `stateSchema`. Preserve the current cursor, references and pending work.
- A plugin inherits its state by default when both binding name and logical
  plugin ID match. Otherwise it starts empty. A plugin `migrateState` can
  explicitly convert previous state at the same binding name. A newly named
  binding receives an empty object. Plugin instances are recreated even
  after configuration-only revisions.
- On re-entry, handle saved work before starting another round. Code after
  an activation boundary may never run on the previous revision. A checkpoint
  cannot reverse file writes, external effects or budget consumption.

For example, when adding an archive to a Policy whose prior state already
contains the search cursor, preserve all previous fields and initialize
only the new field. Validate the new shape with the Policy state schema.

```ts
import type { JsonObject } from 'arsi/policy';

export function migrateState(previous: JsonObject): JsonObject {
  return { ...previous, archive: previous.archive ?? [] };
}
```

Pass the function as `migrateState` on the definition. Use a more specific
return type and validate old fields when a typed Policy requires them.

## Examples

### A local analyzer and a bounded archive

These four files form a small example Strategy. The analyzer counts
complete measurements for each candidate. A pure helper shortlists the
least sampled candidates and keeps the original order on ties. This can
help allocate a follow-up evaluation when repeat measurements are allowed.
It makes no claim about solution quality. Adapt the operation to a real
consumer and keep the existing Policy ID and delivery contract.

**`archive.ts`**

```ts
export function shortlist(
  pool: string[],
  counts: Map<string, number>,
  width: number,
): string[] {
  if (!Number.isSafeInteger(width) || width < 1) {
    throw new Error('width must be a positive integer');
  }
  return [...new Set(pool)]
    .sort((a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0))
    .slice(0, width);
}
```

**`bindings.ts`**

```ts
import { defineBindings, definePlugin } from 'arsi/policy';
import { shortlist } from './archive.js';

export default defineBindings({
  analyze: definePlugin({
    id: 'sampling',
    async execute(input: { pool: string[]; width: number }, ctx) {
      const counts = new Map<string, number>();
      for await (const row of ctx.facts.iterate('measurements')) {
        const ref = row.candidateRef;
        if (
          row.status === 'succeeded' &&
          row.coverage === 'complete' &&
          typeof ref === 'string'
        ) {
          counts.set(ref, (counts.get(ref) ?? 0) + 1);
        }
      }
      return { parents: shortlist(input.pool, counts, input.width) };
    },
  }),
});
```

**`policy.ts`**

```ts
import { definePolicy } from 'arsi/policy';

const state: { parents: string[]; complete: boolean } = {
  parents: [],
  complete: false,
};

export default definePolicy({
  id: 'policy.sampling',
  config: { width: 2 },
  state,
  async run(ctx) {
    if (!ctx.state.complete) {
      await ctx.session.run('sampling', async () => {
        const pool = [ctx.application.initialCandidate];
        for await (const row of ctx.facts.iterate('candidates')) {
          if (typeof row.ref === 'string') pool.push(row.ref);
        }
        const result = await ctx.step('shortlist', () =>
          ctx.invoke<{ parents: string[] }>('analyze', {
            pool,
            width: ctx.config.width,
          }),
        );
        ctx.state.parents = result.parents;
        ctx.state.complete = true;
      });
    }
    return { parents: ctx.state.parents };
  },
});
```

**`config.json`**

```json
{
  "policy": { "width": 2 },
  "bindings": {
    "analyze": { "plugin": "local.sampling", "config": {} }
  }
}
```

In a fresh experiment the pool may contain only the initial candidate.
In an existing search, pass a pool of eligible parents, restrict counts
to comparable conditions and preserve the archive in checkpointed state.
An evaluation failure still costs budget. Bound repeat attempts separately.

### Multiple proposals in a Harness search

This helper assumes an existing `contract.proposer` binding with batch
support. It requires an authorized parent and training measurement.
Reserve budget for two candidates before requesting two. A batch may
be smaller than requested.

```ts
import type { PolicyContext } from 'arsi/policy';

export async function proposePair(
  ctx: PolicyContext<{ proposer: 'contract.proposer' }>,
  parent: string,
  measurementRef: string,
  goal: string,
): Promise<string[]> {
  const proposal = await ctx.invoke('proposer', {
    parent,
    goal,
    evidenceRefs: [measurementRef],
    maxCandidates: 2,
  });
  if (proposal.status === 'no-change') return [];
  const candidates =
    proposal.status === 'batch' ? proposal.candidates : [proposal];
  return [...new Set(candidates.map((item) => item.candidateRef))];
}
```

Save the returned references as pending work and checkpoint before
expensive evaluation. With `contract.agentbench` call the bound Evaluator
with `{ candidateRef, taskIds }` on the same authorized tasks. Preserve
each returned `measurementRef` and check completion and comparability.
With `contract.selector-metrics` pass `incumbentMeasurementRef` and
`candidateMeasurementRef`. Save `selectedCandidateRef` and its matched
`measurementRef` together, retain useful rejected alternatives, and advance
the cursor before the next checkpoint. Reconcile any interrupted evaluation
before issuing a replacement.

## Verification

Use a local test such as `tests/archive.test.ts` beside the entry.

```ts
import assert from 'node:assert/strict';
import test from 'node:test';
import { shortlist } from '../archive.js';

test('prioritize distinct, less sampled candidates and preserve ties', () => {
  const counts = new Map([['a', 2]]);
  assert.deepEqual(shortlist(['a', 'b', 'b', 'c'], counts, 2), ['b', 'c']);
  assert.throws(() => shortlist(['a'], counts, 0), /width/);
});
```

All four development tools accept an empty object. Inspect the returned
`ok` and diagnostics.

1. `diffStrategy` lists changed paths. Read the edited files to review content.
2. `checkStrategy` loads the complete draft and checks types, imports,
   configuration, binding contracts, service grants and dependency policy.
   A failed check invalidates the previous result. Recheck every edit.
3. `testStrategy` runs the checked entry's `tests/**/*.test.ts` in a
   temporary copy using Node's test runner and frozen dependencies.
   The test loop has a shared 30-second deadline. Missing tests return
   `ok: false`. Keep tests local and deterministic. Report what actually ran.
4. `submitStrategy` seals the exact checked draft as pending. Inspect the
   returned revision ID. A later error does not undo a recorded submission.
   Leave an unchanged draft unsubmitted.

Check later execution records for activation and actual use before
attributing any observed improvement to the revision.
