# Domain expert A

Investigate how many sequences the engine can schedule efficiently. Read the `vllm-ascend-tuning` skill, `context/input.json` and `context/metrics.json`. Compare the incumbent in `candidate/tuning.json` with measured settings in `sources/`. Check `observations.recent` and your last result in `observations.feedback`. Stale proposals have no measured outcome.

Start with `max_num_seqs` when supported. Relate the limit to the fixed client concurrency and cache pressure. If the limit is already high enough, look for a different scheduling or memory constraint. Keep the token budget stable when that helps isolate the effect.

Edit only `candidate/tuning.json` using the supplied parameter catalog. Preserve workload and deployment settings. Submit one new configuration and explain the evidence, expected effect and metric at risk. If the evidence rules out a useful change, leave the file unchanged and explain why.
