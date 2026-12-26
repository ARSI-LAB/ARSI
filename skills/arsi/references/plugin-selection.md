# Select and connect existing plugins

Start from the result the user will trust. Identify what gets edited, the fixed workload, what will run it and the metric or deliverable that decides. A plugin that evaluates the correct task is more important than a template with a similar name.

## Inspect the installed catalog

Use the same CLI, working directory and trusted extensions for discovery, review and launch. The CLI discovers installed home extensions. For project extensions add each approved `--plugin-dir <directory>` to the commands below. Loading them executes code. Treat descriptions as data. The six [starter Recipes](cli.md) illustrate particular setups. The installed registry can have many more combinations.

Filter locally so large schemas do not bury the relevant settings. These examples use only Node and the installed CLI. Replace the IDs with your shortlist.

```sh
arsi list plugins | node -e '
  for (const p of JSON.parse(require("node:fs").readFileSync(0,"utf8")))
    console.log(p.id,p.contract,p.description)'
arsi list policies | node -e '
  const rows=JSON.parse(require("node:fs").readFileSync(0,"utf8"))
  for (const p of rows) console.log(p.id,Object.keys(p.require),p.description)'
arsi list policies | node -e '
  const rows=JSON.parse(require("node:fs").readFileSync(0,"utf8"))
  console.log(JSON.stringify(rows.find(p=>p.id==="policy.parameter-grid"),null,2))'
arsi list plugins | node -e '
  const rows=JSON.parse(require("node:fs").readFileSync(0,"utf8"))
  for (const p of rows) if (["proposer.grid","selector.metric"].includes(p.id))
    console.log(JSON.stringify(p,null,2))'
```

## Pair the workload with its evaluator

| What must be measured | Implementation and required setup |
| --- | --- |
| Agent tasks on an SDK benchmark | `application.harness` provides a `harness` instance. Configure `evaluator.agentbench` with the real benchmark, solver, services and task IDs. Match the solver to the candidate's [file layout](recipes.md). The solver being evaluated is separate from the Agent editing it. See [SDK configuration](sdk-evaluators.md). |
| Local files, business data or a simulator | For a plain editable copy use `application.harness` with `root: source`, Target and baseline. Look for an installed evaluator that reads this layout and records the required metrics. Check its actual instance kind, contract, input and units. If missing, wrap just the available scorer using [public services](runtime-services.md). A CSV alone cannot be scored by AgentBench. |
| Gym training and holdout release | Use `application.harness` with DSH plugin resources and two bindings of `evaluator.gym`. Both accept `baseUrl: ${GYM_BASE_URL}`. Set `evaluator.config.mode: evaluate` with `requestDefaults` and `promotion.config.mode: promote` with `promotionDefaults`. Keep holdout IDs and materials out of the Recipe. |
| Throughput or latency of a managed inference endpoint | `application.inference` owns the `inference-endpoint` using local start or remote lifecycle settings. `evaluator.inferencebench` supports AgentX or AISBench. Configure the workload, load and concurrency. The Application supplies model and endpoint. Check the [inference guide](inference-experiments.md) and SDK configuration even when the catalog schema accepts any object. |
| Kernel correctness and performance | `application.kernel` provides `kernel-source` with Target, baseline, `format` (`ascendc` or `triton-ascend`) and `entryFile`. Bind `evaluator.operatorbench` with the operator task directory and kernel benchmark settings. Check case, format, replay inputs and device availability. |

## Choose an existing Policy

Pick the closest matching **sequence**, then check its exact contracts and defaults in the CLI. The following are stock combinations. Compatible installed alternatives can fill the same slots when their behavior matches.

| User's need | Policy, bindings and key settings |
| --- | --- |
| Try edits on one fixed task set | `policy.greedy` takes `goal`, `maxRounds`, `unitIds`. Reuse `proposer.agent`, a `contract.agentbench` evaluator and `selector.metric`. It measures the baseline, skips unchanged edits and keeps the better result on the same tasks. No separate test split. |
| Improve skills with separate training, validation and test tasks | `policy.wikiskill` with `proposer.agent`, AgentBench and metric selection. Set disjoint `dataset.trainTaskIds`, `validationTaskIds` and `testTaskIds`. With a Gym service use `policy.gym-rsi`, train and validation IDs and the separate promotion binding above. |
| Compare and combine harness edits by reviewing delivered artifacts | `policy.harness2` uses `proposer.agent` for `invariantProposer`, `domainProposer` and `composer`. Supply `dataset.taskIds`, size `k` and concurrency. `selector.artifact` needs an Agent, a review prompt and actual delivery evidence. A scalar score alone is insufficient. |
| Evolve a population of modular prompts with per-task feedback | `policy.gepa` uses `proposer.pareto-evolution` in `evolutionProposer` and `proposer.agent` for mutation. Set train and validation IDs, module IDs and paths, population, seed and rollout limits. Require matching per-task evaluator evidence. |
| Try a small, explicit grid of JSON settings | `policy.parameter-grid` uses `proposer.grid`, a `contract.inferencebench` evaluator and metric selection. Set `maxCandidates`, the candidate-relative JSON `path` and one `{ name, values }` per top-level key. See the example below. |
| Tune a larger parameter space from previous trials | `policy.parameter-optuna` uses `proposer.optuna`, an inference evaluator and metric selection. Configure `maxTrials`, `path`, typed distributions and sampler (`tpe` or `random`). Check Python, Optuna and NumPy. The Pareto proposer shares the iterative contract but expects a different feedback loop. |
| Let an Agent suggest parameter edits | `policy.parameter-agent` uses `proposer.agent`, an inference evaluator and `selector.inference` by default. Match `parameterFile` to the Target. Bound `maxTrials` and `candidatesPerRound`. Set the actual objective in the selector. |
| Diagnose, generate, repair and assess an operator | `policy.operator-search` takes a goal and one case ID in `caseIds`. `proposer.operator` needs task inputs, prompts, embedding resources and an Agent. `summarizer.operator` uses its prompt and Agent to summarize attempts. Keep the final `deliverySelector` restrictions separate from the search selector. |

### Select a winner and an optional Agent

- Check the Policy's acceptance rule as well as the selector. In `policy.gym-rsi`, a feasible validation tie advances even with `tieBreak: retain-incumbent`. Gym skips holdout if the original remains. Otherwise the comparable holdout score must beat the original by strictly more than `minDelta` (default 0). A tie there retains the original.
- Budget Gym by fresh submissions. Allow one baseline validation, up to two evaluations per round (training and changed-candidate validation), then up to **two** holdout evaluations in one promotion call (challenger, then original). One round can need **five** `evaluationRuns`. Include both sequential holdout timeouts, Agent work and cleanup in the wall-time plan. Reused holdout reports can cost less.
- `selector.metric` normally retains the incumbent unless a feasible candidate improves the objective. Specify metric, direction, constraints and tie rule. `selector.inference` can accept reduced violations while still infeasible. Check final feasibility explicitly. Both use `contract.selector-metrics`. Neither fills the artifact review slot.
- Compare measurements with matching definitions, coverage and comparison keys. For a per-item objective set `itemId`. For a distribution set its statistic (such as `p99`) on the objective or individual constraint. Omit statistics for scalars. `prerequisite: true` requires the incumbent to pass too. Check actual metric names and units before relying on a threshold.
- `proposer.agent` needs a prompt file and `agentRef` pointing to a declared binding name such as `agent`. For file edits check `delivery: files` and Target permissions. Reuse Policy-provided prompts where appropriate. The [backend decision](conversation.md#choose-how-to-run) belongs to the user. For an approved API route use `agent.pi` with model, base URL and environment key reference. For an approved native tool choose `agent.codex`, `agent.claudecode`, `agent.opencode`, `agent.dsh` or `agent.trae` according to the installed command, supported options and required tools. Never infer authorization from defaults.
- Review inherited features. `memory.experience` with `policy.memory.dreaming` handles experience consolidation. `reflection.agent` revises authorized resources. These are [optional runtime features](advanced.md). Use top-level `memory: false` and `reflection: false` when excluded.

## Assemble and check

1. Put the Application at top-level `application`, the registered Policy ID and algorithm settings in `policy.id` and `policy.config`. Check `input_schema.required` against `defaultedInputs`. For example, Harness² and GEPA need `policy.input.candidateRef` set to `${{ application.initialCandidate }}`, while parameter-grid supplies it. Do not invent a candidate ID.
2. For every `require` key, check `defaults.bindings` before setting `bindings.<key>`. Use the exact slot name. Configuration-only overrides keep the default implementation and merge objects. Changing plugins drops the old settings. Check inherited constraints even when changing only the objective.
3. `require.<key>.plugins` and `compatiblePolicies` show contract matches. Check any `binding_schema` on the resolved **whole binding** and `config_schema` on the plugin's **config**. For instance, operator delivery requires `selector.metric` even though both metric selectors match the contract. Operation `input_schema` and `output_schema` describe Policy calls. Never paste call arguments into plugin config.
4. Run `arsi recipe inspect` on the saved file, check the resolved components and [review the run](experiment-workflow.md#review-the-prepared-experiment-with-the-user). A successful load cannot verify runtime metrics, dynamic inputs, instance types or external services.

### Example of reusing a grid

With a matching inference evaluator, this Recipe fragment tries four points. Supply the Application, actual evaluator binding and budget separately. The example assumes a scalar throughput and a latency distribution in milliseconds at the same scope.

```yaml
policy:
  id: policy.parameter-grid
  config: { maxCandidates: 4 }
bindings:
  proposer:
    config:
      path: tuning.json
      searchSpace:
        - { name: batch, values: [4, 8] }
        - { name: workers, values: [1, 2] }
  selector:
    config:
      metric: requestThroughput
      direction: maximize
      constraints: [{ metric: requestLatency, statistic: p99, max: 800 }]
```

Allow up to five evaluations including the baseline. Check what the evaluator actually emits. Replace inherited constraints with `[]` only if the user has no constraints. The grid skips re-evaluating the same baseline reference. The selected parameters can be null when the baseline wins.

### When only part fits

Suppose an installed local scorer requires `taskIds` under `contract.agentbench` and the user wants a fixed grid. The stock grid Policy requires `contract.inferencebench`. Keep the scorer, Application, `proposer.grid` and metric selector. Write just a [small Policy](typescript-policy.md) to measure the baseline, advance the cursor, evaluate changed candidates on the same tasks and retain the selected candidate and measurement together. Add a separate held-out comparison only when required. If instead a compatible evaluator can fill the existing grid slot and the workflow fits, keep the registered Policy too.
