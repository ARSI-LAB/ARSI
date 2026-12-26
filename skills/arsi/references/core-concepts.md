# Runtime ownership

Use this reference to identify which component owns an experiment record or operation before you implement a plugin, run an experiment or recover it.

| Component   | Responsibility                                                                           |
| ----------- | ---------------------------------------------------------------------------------------- |
| Registry    | Explicit contracts, operations and Policy registrations                                  |
| Runtime     | Assembly: context, registry, manager, dispose                                            |
| Manager     | Controlled calls, immutable candidate/measurement facts, budgets, checkpoints and leases |
| Application | Target and baseline validation, edit commit, instance acquire/release                    |
| Policy      | Pure orchestration, branching, loops and persistent state                                |
| Recipe      | Concrete Application, Policy, bindings, resources and budgets                            |

A Candidate identifies immutable content (`artifactRef`) and parent lineage. An Instance leases execution resources for that Candidate. A Measurement identifies candidate, evaluation conditions, metric definitions/values and evidence; existence of a candidate does not mean it has been evaluated. Keep selected candidate and measurement together.

Memory consolidates experiment calls into findings in a named project library. Eligible `ctx.invokeAgent` calls receive recommendations and can search that library. Reflection proposes revisions to plugin resources. The Runtime records per-call consolidation results and validates and activates revisions. Verify improvement with comparable evaluations.

In an embedded host, load or register extensions, assemble the Recipe with `Recipe.load`, and await `manager.run()`. Inspect the result, facts and cleanup before disposing the host. Use `arsi doctor` in the intended execution environment for prerequisite checks. The [SDK](programmatic.md) can supervise the experiment using the same Recipe as [`arsi run`](cli.md). The [dashboard](web.md) reads the experiment records. There are no saved-Recipe CRUD, preview tokens, pause/continue or `runs.start` APIs.

Each experiment keeps its records, checkpoints and artifacts under `.rsi/experiments/<experiment-id>/`. New experiments lock their Recipe/Policy definitions and resources; recovery uses those locked definitions and confirmed activations. Existing checkpoints from the earlier DSL cannot resume under the new format. An embedding host can choose a separate `directory`; CLI uses cwd/.rsi.

Failures, cancellation and unknown effects are different from a valid evaluation with score zero. Query stored evidence rather than re-running to inspect results. The starter illustrates baseline → child → measurements → selection → release with no model or external evaluator.
