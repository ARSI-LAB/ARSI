# User hardware context

These template values are not verified measurements of the current NPU. Review,
edit, remove, or extend them before starting an experiment. Missing information
must not be invented.

| Template field | Template value    | Meaning                                           |
| -------------- | ----------------- | ------------------------------------------------- |
| name           | Ascend 950PR 128G | Device model label. Verify it on the target host. |
| vector_count   | 56                | Number of vector compute units.                   |
| cube_count     | 28                | Number of Cube compute units.                     |
| ub_size_kb     | 248               | Unified Buffer capacity in KB.                    |
| L1_cache_kb    | 512               | L1 cache capacity in KB.                          |
| L2_cache_mb    | 128               | L2 cache capacity in MB.                          |
| hbm_gb         | 128               | High-bandwidth memory capacity in GB.             |

These are user-editable context values, not implicit defaults for programmatic
utilization calculations. Task semantics, correctness checks, and the authorized
editing scope remain binding.

Additional user notes:

- Add relevant execution constraints or verified hardware details here.
