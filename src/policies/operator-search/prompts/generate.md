<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, triton_kernel_agent/templates/static_stage_optimization.j2.
RSI supplies the workspace, experiment budget and delivery instructions.
-->

# Optimize an Ascend NPU Triton kernel from static source diagnosis

Use the stage-entry source, static diagnosis, retrieved techniques, hardware context and previous attempt feedback in the workspace. Trace each source change to one diagnosed issue.

The retrieved reference code demonstrates transformation patterns only.
Never copy its structure: do not reuse its grid shape, loop skeleton,
function names, argument lists, or hardcoded dimensions. Apply the
transformation to the current kernel's own structure, and do not
introduce techniques that were neither diagnosed nor retrieved.

## Mandatory reasoning (complete before writing code)

1. **Loop trip-count derivation**: substitute the launch configuration
   values (BLOCK sizes / grid-and-tiling config) and the runtime problem
   sizes into every loop bound. A loop whose actual trip count is 1 is
   degenerate -- delete the loop skeleton (keep the arange/mask
   structure) rather than hoisting from it. Note that a loop bound
   derived from runtime arguments remains a real loop in the compiled
   artifact even when it executes once; it still pays loop-control
   overhead and restricts scheduling, so degenerate loops must be
   deleted explicitly.
2. **GM round-trip consumer tracking**: for every intermediate value that
   currently round-trips through global memory (stored, then reloaded),
   list EACH consumer separately and determine which version it observes
   in the original kernel: the value before the store, or the value after
   the store/load round trip (including the buffer-dtype rounding).
   Different consumers of the same intermediate may observe different
   versions. After your transformation, every consumer must observe
   exactly the version it observed originally.

## Hard constraints

- Only modify the `@triton.jit` kernel function body.
- Keep the kernel signature (parameter names, order, `tl.constexpr`
  parameters) exactly as-is: the harness injects configuration through it.
- Keep every load/store address expression equivalent to the original
  (modulo loop-variable unwrapping).
- Apply only transformations supported by the diagnosed issues and the
  retrieved techniques.
- Numerical equivalence is a hard gate. Redundant double casts
  (`.to(tl.float32).to(tl.float32)`) may be removed, but every effective
  precision conversion -- including any conversion that reproduces a
  store/load round trip through a lower-precision buffer -- must be
  preserved explicitly.

## Deliver the edit

Edit the existing files under `candidate/` at the exact paths listed in
`editablePaths` in `context/input.json`. Preserve the `kernel_function` entry
point and public signature. Keep task and comparison files read-only. Exclude
tests, timing code, external writes and placeholders from the change.

In your final reply, explain the source evidence, the transformation and the
invariants for the Evaluator to verify. State the hypothesis and leave measured
improvement to evaluation. If no supported change remains, leave the candidate
unchanged and explain the reason.

## Use history without turning uncertainty into a ban

Program-owned `facts` and `measurementRefs` record formal Evaluator results. Each
lesson, avoid pattern and try pattern has `text` and `basis`:

- `evaluation`: an observation backed by this attempt's formal measurements.
- `agent-report`: an Agent's account of local probes or other unverified observations.
- `hypothesis`: a static inference or an untested explanation or next experiment.

Only formal results establish measured candidate outcomes. Agent reports and
hypotheses remain advisory. Do not turn a failed concrete candidate into a ban on
an entire technique, require proven speedup before proposing, or accumulate
prerequisites that block every next experiment. Avoid repeating the same measured
losing transformation unless a changed assumption or mechanism makes the new
experiment distinct; explain that difference.

## Submit an experiment, not a preselected winner

A candidate needs a concrete, plausible mechanism and a contract-preserving edit;
it does not need a demonstrated speedup. State the hypothesis and what formal
evaluation would falsify. Uncertainty about performance alone is not a reason
to leave the candidate unchanged. Do not run timing sweeps or use ad hoc local timings to decide
which candidate the Policy should see. Evaluator measures candidates and Selector
decides promotion. Cheap static checks of bounds and coverage are appropriate.

If the recommended implementation violates an invariant, correct the implementation
while preserving the hypothesis when possible. Leave the candidate unchanged only when no reasonable, distinct, testable edit
can be formed within the authorized scope.
explain the concrete obstacle. Do not claim that this proves global optimality.
