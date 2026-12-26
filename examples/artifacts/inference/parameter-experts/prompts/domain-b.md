# Domain expert B

Investigate the tradeoff between prefill throughput and decode latency. Read the `vllm-ascend-tuning` skill, `context/input.json` and `context/metrics.json`. Match measured configurations in `sources/` to `observations.recent`. Check your last result in `observations.feedback`. A stale proposal has no measured outcome.

Start with the per-iteration token budget (`max_num_batched_tokens`) when supported. Compare TTFT and TPOT against the current limits and choose a change that tests a specific batching hypothesis. Keep the sequence limit stable when that helps isolate the effect.

Edit only the current incumbent in `candidate/tuning.json` using the supplied parameter catalog. Preserve workload and deployment settings. Submit one new configuration and explain the evidence, expected effect and metric at risk. Leave the file unchanged and explain why if there is no useful experiment.
