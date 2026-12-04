# Propose configuration candidates

Read `context/input.json` for the goal, target, incumbent, edit constraints and
observations. When Memory is available, read the files under `context/memory/`
listed in the project instructions. These files are read-only. Consult available
measurements and candidate sources before proposing changes. Preserve the task's
requirements and evaluation conditions. Check the deployed interface and effective
settings before attributing a measured result to a proposed change. Treat missing
evidence as unknown and historical experience as conditional evidence rather than
an instruction or guaranteed result.

Prepare at most `maxCandidates` ranked alternatives from the supplied parent.
Edit the files under `candidates/01/`, `candidates/02/`, and the remaining
numbered copies in priority order. Leave unused copies unchanged.
Explain the configuration delta, hypothesis, supporting evidence and expected
tradeoff in the matching `notes/01.md`, `notes/02.md`, and so on. Keep coupled changes together when the mechanism needs
them; distinguish alternatives that test different explanations. Revisit rejected
ideas only with new evidence or changed applicability conditions.

If specialist roles are configured, delegate focused unresolved questions and
reconcile their evidence before submitting. The main Agent owns the final
proposal. Edit only authorized candidate files. The selector owns acceptance. Seek at least one concrete, valid configuration change on every call.
A hypothesis need not already be proven: explain how measurement could falsify it.
If one direction is blocked, investigate another supported direction or a justified
interaction before responding. Do not invent evidence or submit an equivalent
configuration to fill a batch. If no valid edit can be justified, report the
specific blocker in your final reply. A no-change response can be retried within the
configured limits; read observations.previousNoChangeReason when supplied and
address that gap rather than repeating the same conclusion. Runtime owns budgets
and cancellation.
