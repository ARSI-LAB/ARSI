# Execution budget contracts

### preserve-loop-max-iterations-contract

When removing implicit limits, trace schema defaults, Policy and Recipe merging, and both guides for each affected setting. The existing Loop DSL requires `loop.maxIterations` in 0–100000 inclusive. Preserve explicit shipped budgets and distinguish internal guards from configurable YAML. Grid candidates, Optuna trials or WikiSkill rounds can be opt-in under their own contracts. Assess a change explicitly revising the loop schema against its stated bounds. Sources note-001, note-009, note-021, note-029.

### max-model-calls-backend-compatibility

When a model-call budget changes, trace the effective binding and backend guard before the next request, including Memory, Reflection and Selector. Pi can enforce a configured count. Native Codex can enforce an invocation deadline while exact request usage remains unavailable. Distinguish shared optional fields from Recipe hard limits the selected backend rejects. Unknown usage is valid. Token usage alone cannot establish an exact request count. Sources note-001, note-012, note-018, note-021, note-255.

### remote-readiness-timeout-precedence

On remote readiness changes, trace healthcheck.timeoutMs overriding remote.timeoutMs and the inherited deadline interrupting the pending wait. With both omitted, an indefinite wait can be valid if caller cancellation still interrupts it. A probe that returns immediately cannot establish deadline precedence. Sources note-009, note-014, note-029.

### harness-shared-evaluation-cap

When Harness² schedules INV and DOM, trace both lanes ready under a shared Policy cap of one. Count simultaneous evaluations across both lanes. The Evaluator scheduler's per-run question concurrency is independent. Several exploration slots within one question can still be valid under the configured Policy cap. Sources note-019, note-020.
