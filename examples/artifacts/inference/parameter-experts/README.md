# Parallel experts for vLLM Ascend tuning

The [Recipe](recipe.yaml) uses a [TypeScript Policy](policy.ts) to run three independent Proposers against one AISBench endpoint. Each Proposer edits one copy of `candidate/tuning.json` or leaves it unchanged. The [single-agent example](../parameter-agent/README.md) supplies the same baseline, target and tuning skill for comparison.

| Expert                          | Agent binding | Initial focus                                             |
| ------------------------------- | ------------- | --------------------------------------------------------- |
| [Global](prompts/global.md)     | `agent`       | Combine findings and remeasure the complete configuration |
| [Domain A](prompts/domain-a.md) | `agentA`      | Sequence limits, concurrency and cache pressure           |
| [Domain B](prompts/domain-b.md) | `agentB`      | Token budget, batching and latency                        |

## Search and review

1. Measure the baseline, check feasibility and save the `baseline` checkpoint.
2. Start one call per active expert in parallel. Each call receives the current best configuration, the last ten completed attempts, its own last outcome and measured source files. It can propose one candidate or report `no-change`.
3. Process submissions in arrival order on one endpoint. The queue checks each candidate, measures it, runs selection and updates the best configuration before starting the next experiment. An expert waits only for its own result before deciding what to try next.
4. Once all calls finish, save a `review` checkpoint if another stage will run. [Memory](memory.yaml) consolidates findings and [Reflection](reflection.yaml) can revise the three expert prompts for the next stage. A slow call can delay this boundary.

### Sharing experiment slots

With the default four calls and three experts, each expert starts once. If the global expert wins first, it yields the fourth call. A peer whose proposal is now stale can use that call to try a new configuration based on the winner.

While peers are active, an expert finishes its stage after a win or after `ceil(attemptsPerStage / expert count)` calls. A lone expert can use the remaining calls. A `no-change` response or a confirmed Proposer failure ends that expert's stage. Unused slots expire.

Every Proposer call counts toward the stage limit. Two cases skip both measurement and selection.

| Trial status | Queue check                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stale`      | The parent has been superseded. The next call starts from the new best configuration.                                                                                                 |
| `duplicate`  | The same `candidateRef` already has an accepted or rejected result in this run. `duplicateOf` points to the original stage and attempt. Failed experiments remain eligible for retry. |

The queue checks the full trial history. A candidate reference includes the parent and the exact artifact. Formatting changes or a different parent can produce a different reference.

### Stopping and recovery

One stage of only `no-change` responses still allows a review if another stage is available. Two consecutive such stages end the run. A failure, a duplicate, a stale proposal or a measured candidate breaks the streak. The result includes `stagesCompleted`, `stopReason` (`consecutive-no-change` or `max-stages`), the best candidate, its measurement and the trial history. Memory reviews remaining calls on completion. Reflection runs only at `review`.

On recovery, the Runtime replays recorded calls within the interrupted stage. For example, if selection was interrupted after the measurement was saved, selection resumes with that measurement.

## Configure and run

From the repository root, check the trusted Policy and Recipe without starting a model or a server.

```sh
dir=examples/artifacts/inference/parameter-experts
pnpm arsi policy check "$dir/policy.ts" --recipe "$dir/recipe.yaml"
```

- Set `policy.config.experts` to a subset such as `[global]` to run fewer experts. Keep the declared bindings. The defaults allow up to three stages with four Proposer calls **across the team** per stage. Set `attemptsPerStage` at least as high as the number of active experts. Allow up to one baseline measurement plus `stages × attemptsPerStage` candidate measurements.
- All three agents use the default Codex model. To change one, add `options: ['-c', 'model="your-model"']` to its binding's `config`. Memory and Reflection also use `agent`.
- Follow the [deployment instructions](../parameter-agent/README.md#usage). Keep the sibling directories when copying the example, or update the relative paths. Point the Recipe at your working baseline and an implemented [lifecycle script](../shared/scripts/remote-vllm.py) with parameter discovery. Set the endpoint, credentials, SSH access, tokenizer and AISBench paths for your hosts.
- The objective is request throughput with P90 TTFT at most 1000 ms and P90 TPOT at most 100 ms. If you change the selector, set `policy.config.goal` to match. When the baseline is infeasible, the selector can accept reduced violations. Check the final `status` before deploying a result.

Once the environment is ready, run the prepared Recipe from your experiment directory.

```sh
arsi doctor /path/to/parameter-experts/recipe.yaml
arsi run /path/to/parameter-experts/recipe.yaml --id parameter-experts-01
```
