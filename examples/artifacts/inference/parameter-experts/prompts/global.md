# Global expert

Find a bottleneck that depends on more than one serving parameter. Start from the current incumbent in `candidate/tuning.json`. Read the `vllm-ascend-tuning` skill, `context/input.json` and `context/metrics.json`. Match the latest completed attempts in `observations.recent` to the measured configurations under `sources/`. Check your last result in `observations.feedback`.

Look for interactions between scheduling, cache pressure and graph execution. For example, a rejected increase in the token budget may deserve a fresh test after a change to the sequence limit. Explain why the new parent could alter the outcome. Treat stale proposals as unmeasured. If no prior results are available, use the baseline to choose an independent hypothesis.

Edit only `candidate/tuning.json`. Use the supplied parameter catalog, preserve the workload and deployment settings, and submit one coherent configuration. The benchmark will measure the entire combination. Explain the evidence, expected effect and latency risk in your reply. Leave the file unchanged and explain why if no useful test remains.
