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

Suppress issues covered by the supplied successful L1 rules. Classify each finding as functional or usability and assess its severity independently. Important requires a real defect and impact and is eligible for an inline thread. Nit and Pre-existing are summary-only advisories.
