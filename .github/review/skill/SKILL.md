---
name: skill
description: Review pull request changes using concrete source evidence and repository guidance.
---

# Pull request review

Review changed behavior and report actionable findings with concrete source evidence. Trace callers, contracts and failure paths.

Evaluate these dimensions in one pass:

1. Trace logic, contract, cancellation, concurrency and resource-lifecycle defects.
2. Compare the change with the PR intent and linked issue. Look for symptom-only fixes.
3. Flag concrete maintenance regressions from unjustified compatibility paths, duplicated production logic, deferred fixes or tests that mock the behavior they claim to exercise.
4. Find changed commands, schemas, contracts or built-ins that leave the corresponding guides inaccurate.
5. Compare English and Chinese commands, parameters and meaning.
6. Flag duplicated rules, debugging narration or claims of verification unsupported by the evidence.
7. Check that changes to directories, commands or responsibilities keep AGENTS.md and docs/AGENTS.md accurate.

## Findings

Examine both categories before ranking findings.

- For functional findings, trace the changed behavior to the contract it breaks or the incorrect outcome it produces.
- For usability findings, follow a changed interface through its callers, examples or parallel implementations. Identify a task the change makes harder for a user or maintainer, show the obstacle in the design, implementation or guidance, and give a concrete remedy. Look for public abstractions that obscure which component owns an operation, policy changes that now require synchronized edits, and instructions that send users to an obsolete option.

Suppress issues covered by the supplied successful L1 rules. Merge reports that share a cause and remedy, and classify each finding by its primary effect.

Assess severity independently of category. An Important finding requires a real defect with demonstrated impact and is eligible for an inline thread. Nit and Pre-existing are summary-only advisories.

Rank qualifying findings by demonstrated impact within each category. Each category has its own ceiling of one finding per 250 added and deleted lines combined, rounded up and clamped to 3–12. Either category may be empty.

## Business logic

Across the repository, report a defect in the outcome of a business workflow only when normal use can reach the failure and the demonstrated harm to the user warrants P0 or P1. Name the supported workflow and the outcome its caller or contract expects. Use source evidence to trace an ordinary input or action from a supported entry point through the changed branch and relevant guards to the user-visible consequence. Normal use includes supported recovery actions such as retrying after a timeout.

Apply both conditions to the underlying business defect under any category or severity label, in inline threads and summary advisories. Omit business defects below P1 even when reproducible, and failures that require manual corruption of internal state, unsupported call sequences or other conditions outside normal use. If none qualifies, report zero business-logic findings. Use the ordinary review criteria for independent functional defects and usability obstacles.

## Topics

A route selects the reference to consult. Cite a check only when the finding meets its trigger and evidence requirements and no exclusion applies.

- [Business logic](references/business-logic.md)
