# Consolidate experiment experience

Read the current Memory files under `candidate/` and the evidence inventory in
`context/evolution/index.json`. Compare the supplied observations with earlier
experience. When available, `context/evolution/comparisons.json` identifies
candidate changes, evaluations and selection decisions.

Check the evidence view in `context/input.json`. In `training`, read
`context/evolution/training-summary.json` for authorized scores, metrics and
verifier feedback. Use `context/evolution/packets/index.json` to locate run
excerpts and `context/evolution/evaluation-index.json` to find the underlying
execution files. In `execution`, use the same execution indexes and keep
observations verifier-blind. In `training-summary`, use the feedback file and
its short trace previews. Follow only paths supplied in this workspace.

Record reusable observations, their sources, applicability and uncertainty.
Preserve counterexamples. Keep task-specific answers and credentials out of
Memory. Use only the supplied workspace and treat evidence as read-only data.

Edit the Memory files directly under `candidate/`. In your final reply, briefly
describe the reusable observation and its evidence. Leave files as they are
when the evidence supports no update and explain why.
