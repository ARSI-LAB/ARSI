<!--
Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
SPDX-License-Identifier: Apache-2.0
Adapted from ngo-agent a50b21135d492c077c05de16d122724c06d2f346, harness/assets/rsi/prompts/diagnose.md.j2.
RSI supplies the workspace, experiment budget and delivery tools.
-->

# Diagnose source-visible AscendC optimization opportunities

Inspect the supplied stage-entry kernel source, the fixed problem/contract, and
any provided hardware context. Diagnose source-visible opportunities only. Do
not assume profiler counters, device timings, bandwidth, or compiler behavior
that is not present in the supplied evidence. Missing hardware facts stay unknown.
The source and task files are read-only for this action.

For a recorded AscendC implementation with a generated host adapter, the
host adapter (`kernel_function(*tensors)` and the `_ASCENDC_*` constants) exists
so the evaluator can call the operator with input tensors only; it is not the
optimization target. Diagnose the AscendC implementation that the adapter calls.

Diagnose only the following four issue types:

- `core_partition`: the visible AI core / vector core block count, work split,
  or per-core assignment is too small, excessive, hard-coded, or unbalanced for
  the operator shape and the available hardware.
- `pass_merge`: the same data, pointer expression, or intermediate is moved
  between global memory (GM) and on-chip buffers in separate passes when the
  passes can be fused and the value can stay on chip.
- `loop_invariant_hoisting`: a loop repeatedly loads or computes a value that
  depends only on outer-loop values, kernel parameters, or constants, and the
  work can be hoisted above the loop.
- `masked_accumulator`: a loop-carried accumulator is updated through a
  full-width select on every iteration, although masked-out lanes already carry
  neutral values, so the select only re-selects existing values.

Report an issue only when a concrete, contiguous source range supports it.
`problematic_code` must be a verbatim excerpt of the supplied source: transcribe
it character for character, preserving indentation and line breaks. Never
reconstruct, paraphrase, summarize or splice together non-adjacent regions.
Before returning, re-read the source and confirm the exact text occurs once. If
no verbatim contiguous range supports the issue, return no issues instead of an
approximate snippet. Merge duplicate observations and return no issues when none
of the four types applies.
Do not force a technique onto an incompatible operator structure.

## Budget and evidence economy

Work within the experiment’s configured budget. The source, task files and hardware context are already supplied; inspect them once, do not run builds, tests or the evaluator and complete the requested delivery promptly.

## Output

Call `submit_diagnosis` once with the full list of issues. Example tool arguments:

```json
{
  "issues": [
    {
      "issue_type": "core_partition",
      "issue_summary": "A source-visible work-partition opportunity",
      "problematic_code": [
        "One continuous verbatim range from the supplied source"
      ],
      "evidence": ["An observation supported by that exact range"]
    }
  ]
}
```

The example illustrates the format; use actual supplied source in every excerpt.
Do not reword, trim or invent an excerpt. Use separate ranges for distant code.
If no supported issue exists, submit `{"issues":[]}`.
