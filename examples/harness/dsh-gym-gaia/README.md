# DSH resources on Gym GAIA: train_full search plus holdout promotion

This example connects ARSI to Gym `eval_service` and keeps two decisions
separate:

- **Search:** RSI measures candidates on Gym's `train_full` split, using
  task-disjoint `trainTaskIds` and `validationTaskIds`. Validation rejects a
  strictly worse proposal; a tie advances the candidate to the holdout gate.
- **Promotion:** after search freezes its final candidate, `evaluator.gym (mode: promote)` asks Gym
  to evaluate that candidate and the incumbent (the baseline at the start of
  this search) on the locked `holdout`
  split, then promotes only on strict improvement.

Both roles use the same `evaluator.gym` plugin through two mode-restricted bindings:
`mode: evaluate` can only call Gym evaluation, while `mode: promote` can only
call Gym promotion.

RSI never receives holdout task IDs, cannot submit `holdout` through
`evaluator.gym (mode: evaluate)`, and never writes the holdout result into Wiki memory,
proposer evidence, or candidate selection.

This Recipe runs one search round (`maxRounds: 1`) and sets `reflection: false` because the next step is holdout promotion. For a multi-round run, increase `maxRounds` and set `reflection: { configFile: ./reflection.yaml }` to revise the Proposer prompt. In that file, preserve `evidence: { excludeSteps: [baseline, baseline_score, validate, promotion] }` and grant `targets: { include: { proposer: [prompt] } }`.

The checked-in baseline is the plugin promoted by the 2026-11-18 GAIA run:
candidate holdout 18/26 (0.6923) vs incumbent 17/26 (0.6538) on
`successRate`. Later runs start from that promoted prompt and use it as the
next incumbent.

## End-to-end flow

1. RSI materializes the baseline or proposed `candidate-tree/v1` resource tree and
   acquires a ready execution. It sends the materialized directory and its
   canonical digest to Gym; it does not install the resources into DSH.
2. `evaluator.gym (mode: evaluate)` submits a `train_full` evaluation to Gym
   `POST /gym_evaluate` with `candidate_dir` and `candidate_digest`.
3. Gym core validates the candidate directory and canonical digest, then the
   `dsh_candidate` adapter installs the resource tree into a run-local DSH home
   and runs each task attempt (rollout). Gym returns reward metrics plus
   harness/environment identity.
4. WikiSkill updates its Wiki from training evidence, proposes a candidate,
   and compares the proposal with the incumbent on the pinned validation
   tasks. A strictly worse proposal is rejected; a tie advances the candidate
   to the holdout gate.
5. When the search loop ends, `evaluator.gym (mode: promote)` calls Gym `POST /promotion` with
   the frozen candidate directory and digest. The request also carries
   `candidate_id`, adapter, benchmark and seed; it cannot express `split` or
   `task_ids`.
   If validation rejected every proposal, the frozen candidate is still the
   original incumbent. `evaluator.gym (mode: promote)` then writes a `keep-incumbent` audit
   artifact without calling `POST /promotion`; a candidate is never compared with
   itself on holdout.
6. `evaluator.gym (mode: promote)` polls `GET /promotion/{promotion_id}` until the holdout report
   is terminal. Gym serializes these runs, and a candidate and benchmark report is
   reused rather than executed twice.
7. `evaluator.gym (mode: promote)` repeats the same flow for the original incumbent, compares
   the two completed reports, and writes a promotion artifact. The decision is
   `promote` or `keep-incumbent`; malformed, incomplete or untrusted reports fail
   the call instead of producing a release decision. No shared profile is mutated.

The Policy output records `candidateRef`, `searchCandidateRef`, `effectiveRef`,
`promotionDecision`, `promotionReason` and `promotionRef`. `searchCandidateRef` is
the best validation candidate; `effectiveRef` is the candidate selected by the
promotion gate (the incumbent when promotion keeps it), not a runtime-activation
record. The promotion artifact contains aggregate scores and
environment identities, but not holdout task rows. The policy ends after
promotion, so these values cannot feed another search round.

## Resource and candidate contract

The Gym-RSI core is harness-agnostic. The Recipe uses `application.files`, so RSI
treats the candidate as a validated, immutable `candidate-tree/v1` resource
tree. `evaluator.gym
(mode: evaluate)` and `evaluator.gym (mode: promote)` send the same two
candidate fields on every request:

| Field              | Meaning                                                                       |
| ------------------ | ----------------------------------------------------------------------------- |
| `candidate_dir`    | Absolute path to a temporary Gym staging copy of the validated resource tree. |
| `candidate_digest` | The `canonical-tree-sha256/v1` identity of the complete directory tree.       |

The Gym plugin stages the validated directory into a disposable location and
removes it after evaluation or promotion. Candidate storage and exports contain
the native resource files only; neither contains a `bundle.yaml` or transport
manifest. Gym core checks that the directory is absolute, exists, is outside
the Gym overlay, and matches `candidate_digest` under
`canonical-tree-sha256/v1`. `POST /promotion` requires `candidate_dir` and
`candidate_digest`, and rejects `budget.max_rollouts`. `eval_service` copies the
candidate identity into every input row as `agent_candidate`, so a long-running
head can install different resources for each evaluation. The adapter reads
that row field in its `/run` request.

The `dsh_candidate` adapter owns all DSH knowledge. It copies the resource tree to
`<workspace_root>/rsi-candidate-home/candidates/<digest>`, builds a run-local home at
`<workspace_root>/rsi-candidate-home/homes/<identity>`, copies the host `profiles/headless`
profile, links the host `node_modules`, links the candidate plugins into the
profile, and merges `GYM_DSH_BASE_PATCH` with the candidate patch. It writes
`.rsi-gym-install.json` and `.rsi-gym-candidate-ready` inside that run-local
home and starts DSH with `DSH_HOME` pointing at it. These are adapter-local
installation/idempotency records, not host activation state.

The Gym client stages a disposable copy of the candidate directory under the
RSI data directory and removes it after the request and polling complete.
Candidate storage contains the native DSH resources. Gym requires the staged
directory to be accessible to its service process.

## Export a native plugin

The Recipe uses `application.files` because Gym owns the runtime. Candidate
files use `candidate-tree/v1`. Review
`.rsi/experiments/<experiment-id>/result/candidate/plugins/gaia-base` before
installing it in an isolated DSH profile. The candidate receipt contains the
canonical directory digest (`candidateDigest`) and file changes. Gym owns the evaluation runtime,
so this export contains no Evaluator replay YAML.

## Search versus promotion

| Stage               | Gym split    | Tasks                  | Decision owner                  |
| ------------------- | ------------ | ---------------------- | ------------------------------- |
| Baseline            | `train_full` | `validationTaskIds`    | WikiSkill selector              |
| Training evidence   | `train_full` | `trainTaskIds`         | WikiSkill/Wiki memory           |
| Proposal validation | `train_full` | `validationTaskIds`    | WikiSkill selector              |
| Final promotion     | `holdout`    | Gym-owned locked split | `evaluator.gym (mode: promote)` |

`policy.config.dataset` therefore contains only RSI-owned task subsets:

- `trainTaskIds` supplies training evidence to WikiSkill.
- `validationTaskIds` independently gates each proposal against the incumbent.
- No RSI-owned test list exists because Gym owns the holdout split.

Both lists in `recipe.yaml` are disjoint subsets of Gym's `train_full` split.
No holdout task ID may appear in any RSI list. The example pins thirty-six
training tasks and twelve validation tasks; RSI still
evaluates them under `split: train_full`, not `train_probe`.

Validation intentionally uses text-only tasks; video URL tasks are excluded
because YouTube retrieval is environment-dependent. Additional network-heavy
validation tasks are excluded when they can exhaust the DSH timeout.

`GYM_DSH_TIMEOUT_S=600` gives long multi-step GAIA tasks room to finish; a
shorter cap turns them into Gym-recorded failed rollouts before the agent can
produce an answer.

The University of Leicester fish-bag task is also excluded from training because
it requires downloading an external paper and can stall in network-isolated runs.

`maxRounds: 1` demonstrates one complete mutation and selection round. The policy
schema defaults to three rounds, but this recipe explicitly overrides it to one.
Raise it for a longer search. `tier: full` is the search-side Gym rollout budget
and runs the pinned 36-task slice at concurrency 12 with one repeat.
For promotion, `evaluator.gym (mode: promote)` always requests Gym's `full` tier for holdout. It compares
effective `successRate` by default; set `metric: meanReward` when a dense-reward
benchmark should use Gym's `reward_mean` objective instead.

The GAIA profile's `full` tier caps 64 task rows with one repeat per task.
The locked 26-row holdout therefore produces 26 rollouts.

## Prerequisites

- Node.js 24 and pnpm 11.22.0 for ARSI.
- A built DSH CLI and a host `DSH_HOME` containing the `headless` profile and
  its `node_modules`.
- Gym's GAIA data and `eval_service/profiles/rsi_v1_gaia.yaml`.
- Model credentials for the RSI agent and for the DSH agent under evaluation.
- A Linux or WSL host with the Gym runtime available.
- Both RSI and `eval_service` on the same loopback host. Gym's promotion
  control plane is loopback-only and is not registered as an MCP tool.

Set these variables in the Gym shell:

```bash
# Point Gym to the local DSH installation and base patch.
export DSH_HOME=$HOME/.dsh
export GYM_DSH_COMMAND=dsh
export GYM_DSH_HOST_HOME=$DSH_HOME
export GYM_DSH_BASE_PATCH=$DSH_HOME/rsi-gym-base.patch.yml
# Choose a workspace for isolated task runs and limit each attempt in seconds.
export GYM_DSH_WORKSPACE_ROOT=$HOME/rsi-runs/gaia-dsh-work
export GYM_DSH_TIMEOUT_S=600
# Create a separate directory for this run and its reports.
export RUN_ROOT=$HOME/rsi-runs/gaia-train-full
mkdir -p "$RUN_ROOT"
```

Set these variables in the RSI shell:

```bash
export GYM_BASE_URL=http://127.0.0.1:8399
```

`GYM_DSH_BASE_PATCH` is a host-owned DSH patch list read by the Gym adapter.
Put model-provider, credential-reference, and search-route entries there. The
adapter merges this list before the candidate's patch while building the
run-local profile, so a candidate cannot silently remove the host's model
route. Start from a known working profile layer and keep the file outside
`profiles/<name>/`:

```bash
cp $DSH_HOME/profiles/headless/cordis.patch.yml $GYM_DSH_BASE_PATCH
```

Set the RSI proposer credentials in the RSI shell:

```bash
export MODEL_NAME=...
export MODEL_ENDPOINT=...
export MODEL_API_KEY=...
```

## 1. Start Gym

From the Gym repository root:

```bash
GYM_VENV=".venv"
"$GYM_VENV/bin/agent-gym" env start \
  --config benchmarks/gaia/config_dsh.yaml \
  --config responses_api_agents/dsh_agent/configs/rsi_dsh_candidate.yaml

"$GYM_VENV/bin/python" -m eval_service.server \
  --profile-path eval_service/profiles/rsi_v1_gaia.yaml \
  --results-root "$RUN_ROOT/results" \
  --ledger-path "$RUN_ROOT/ledger.json" \
  --reports-root "$RUN_ROOT/reports" \
  --host 127.0.0.1 \
  --port 8399
```

If Gym reports an overlay component hash mismatch, refresh the manifest before
starting the servers:

```bash
"$GYM_VENV/bin/agent-gym" release manifest --overlay overlay
```

Keep this shell running. `/gym_evaluate` accepts only `train_probe` and
`train_full`; a direct `holdout` request is rejected with `HOLDOUT_LOCKED`.
`POST /promotion` is enabled by default but accepts only loopback clients.

## 2. Run RSI train_full evolution and promotion

From the ARSI repository root:

```bash
pnpm arsi run examples/harness/dsh-gym-gaia/recipe.yaml
```

The run blocks through the final promotion gate. Search-side calls use
`train_full`; only `evaluator.gym (mode: promote)` reaches Gym's holdout promotion endpoint.

At the end, inspect the Policy output for `searchCandidateRef`, `effectiveRef`
(the candidate selected by the promotion gate), `promotionDecision`,
`promotionReason` and `promotionRef`. The referenced artifact
records:

- The candidate and incumbent IDs and their digests.
- Both promotion IDs and final report states.
- Aggregate `reward_mean`, rollout counts and the strict-improvement delta.
- Harness manifest, environment, evaluation, profile and dataset identities.

It does not contain holdout task rows or per-task answers. The two holdout
reports must share environment identity; otherwise `evaluator.gym (mode: promote)`
fails the promotion call rather than comparing incomparable scores.

## Observability and recovery

Gym writes promotion reports under `$RUN_ROOT/reports`. `POST /feedback` only
reads a candidate's latest verdict and ledger summaries; it does not trigger a
holdout rollout. `POST /promotion` is the only holdout trigger used by the RSI
flow.

If an RSI process is interrupted during promotion, rerun it. Gym keys a promotion
by candidate digest, benchmark, adapter, tier, and evaluation digest. The seed
is recorded in the report but excluded from the one-shot key, so changing it
cannot buy another holdout run. An already completed report is reused instead
of spending a second holdout run.

## Guardrails

- RSI's evaluator schema accepts only `train_probe` and `train_full`.
- `evaluator.gym (mode: promote)` cannot express a split or task IDs; Gym always evaluates the
  complete locked holdout split.
- Promotion is loopback-only and is not an MCP tool.
- The DSH adapter writes its run-local installation record and readiness marker
  atomically before starting DSH. Gym validation and holdout identity are
  carried by the request and `agent_candidate` row, not by a sidecar.
- Holdout output is terminal evidence only. It must not be written back into
  Wiki memory, proposer evidence, training summaries, or search selection.
- Validation ties advance the candidate to promotion; only a strictly worse
  proposal is rejected during search.
- At promotion, a candidate must strictly exceed the incumbent by `minDelta`
  (default `0`) on the configured `metric` (`successRate` by default). Ties
  keep the incumbent.
