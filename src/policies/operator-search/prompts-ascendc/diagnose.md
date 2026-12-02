# Diagnose Ascend C source

Trace the public `kernel_function` adapter through the supplied source bundle to
the device kernel. Read the task contract and any supplied hardware context.
Follow the actual build, tiling and launch path. A host wrapper can bind scalars,
allocate outputs or enqueue a kernel without doing the numerical work itself.

Look for a concrete opportunity in one of the supported categories:

- `core_partition` covers a work split or block assignment visible in the host
  tiling and the kernel's indexing.
- `pass_merge` covers compatible passes that spill and reload an intermediate
  through global memory (GM). Account for every consumer and rounding boundary.
- `loop_invariant_hoisting` covers a repeated address calculation, load or
  computation whose inputs remain constant over the loop.
- `masked_accumulator` covers masked lanes that already contribute a neutral
  value. Check tails and the effective accumulation precision.

Return JSON matching outputSchema, with `issues` as the only field. Each issue
needs `issue_type`, `issue_summary`, `problematic_code` and `evidence`. Quote each
range exactly from one supplied source file, including indentation and newlines.
Merge duplicates. Return `{"issues":[]}` when no supported issue has an exact
source range. Keep this stage read-only. Static source cannot establish a
measured pipeline bottleneck or a speedup.
