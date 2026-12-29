# Evaluation stability

## Choose evidence before spending the budget

Define the primary metric, direction, target, allowed regressions and final acceptance rule before screening. Separate absolute differences from relative lift. A single observation leaves repeatability unknown. A small pilot range is a screening heuristic and cannot establish determinism. Compare the range with the improvement that would change a decision.

- For deterministic checks, compare one complete measurement per side. Skip trajectory comparisons when there is no behavioral question.
- For noisy rankings, reuse compatible pilot runs. Alternate fresh baseline and challenger runs in AB and BA order. Pair by design and preserve that order in the two arrays. Do not sort scores into pairs.
- For simultaneous changes across many tasks, investigate environment, backend, caching and time effects before editing the target. Keep infrastructure failures separate from valid low scores. Regrade an unchanged artifact only when supported and authorized.
- For expensive evaluation, screen cheaply only when the screen predicts the target. Extra subset trials inform diagnosis. Never pool a subset score with a full-workload score.

## Choose a development template

Both examples assume a maximized scalar score and use only development tasks. Bind a single-edit proposer, AgentBench evaluator and metric selector. Reserve independent verification separately. Do not copy example thresholds to metrics with different units.

[Adaptive repeats](../examples/policies/harness/adaptive-repeats/policy.ts) takes two baseline samples, screens up to `rounds` independent edits and retains at most two close contenders. The screening band is the larger of the observed baseline range and `margin` in absolute score units. Each contender gets one fresh pair. Continue while the mean difference stays within the band or signs conflict, up to `maxPairs` per contender. Promote only for development when the selector accepts and wins exceed losses. A noisy one-off screen can still miss a good edit. Use a larger pilot when that risk matters.

[Reliability-guided search](../examples/policies/harness/reliability-guided-search/policy.ts) includes a [WorkBuddy Office Recipe](../examples/policies/harness/reliability-guided-search/recipe.yaml). Copy its entire directory. It uses Docker, DSH, a signed-in Codex proposer and a separate verifier Agent. Set `MODEL_NAME`, `MODEL_ENDPOINT`, `MODEL_API_KEY` and their `VERIFIER_` counterparts. The editable resource is `baseline/skills/office-delivery/SKILL.md`. Use only development IDs in `policy.config.dataset.trainTaskIds`. This array selects the evaluated tasks and authorizes their training evidence. The Recipe enables `evaluation.includeTaskAnswer` to publish the question as `task-input`. Use it only when recording native task data is authorized. The SDK may retain the answer privately.

The verifier diagnoses the first batch before two more baseline runs. Set `itemMetric` to a scalar item metric with the same direction as the objective and `minRange` in that metric's units. Rank items meeting the threshold by best observed score minus mean. For the leading item, the verifier receives the worst run as subject and the best as previous for the same candidate. Without a qualifying item, it diagnoses the two remaining runs together. Invoke the proposer immediately after this diagnosis so the runtime can verify the source of `trainingAnalysis`. Budget for all subject tasks, the configured differential limit and up to seven evaluation batches. High and low refer to observed performance, not chronology.

Check the earliest consequential divergence, counterexamples and evidence coverage. Preserve alternative explanations. Favor a reusable skill, tool or workflow change within the agreed scope. Test on fresh full development pairs and report the affected item alongside collateral losses. The example uses two pairs when investigating instability, one otherwise. Stable inputs skip the additional verifier call. A single high score is no proof that a repair will generalize.

## Read the selector result

Pass `incumbentMeasurementRefs` alone to profile one group or add `candidateMeasurementRefs` for paired analysis. Both groups must contain distinct completed measurements from the current experiment with comparable keys and one candidate per side. Use separate reports across experiments. Identify missing runs before calling. Unequal counts cannot promote. `statistics.paired.differences` is direction-adjusted so positive favors the challenger. Inspect all decision references. A returned `measurementRef` points to one real run.

Request `itemMetric` only with available item evidence. Inspect the incumbent variance share and extreme run references. This share ignores covariance. For arithmetic means, inspect leave-one-item-out differences for sign reversals. Never drop items to improve the official result. For other objectives use a valid metric-specific decomposition or report that influence is unknown.

## Confirm independently

Freeze the finalist and workload before opening confirmation. With automatic evolution use a separate evaluation-only experiment with Memory and Reflection disabled, no proposer and no training feedback path. Recompute matched results externally when controls and trials belong to different experiments. Keep confirmation details out of future prompts and experience. Report incomplete pairs, signed effects, uncertainty and the number of distinct tasks and runs. For binary outcomes compare success rates. For repeated tasks resample matched tasks with all their runs intact and examine sensitivity to shared round effects. Adaptive screening results alone cannot substantiate a stable lift.
