# Use skills

English | [简体中文](using-skills_zh.md) · [Getting started](../getting-started.md)

This guide covers three ways to provide skills: to a coding Agent, to the evaluated Agent, and to optimization plugins.

## Give a coding Agent the ARSI skill

Install the `arsi` CLI and put the complete [ARSI skill directory](../../../skills/arsi/SKILL.md) in your Agent's skill location. Keep `SKILL.md`, `references/`, `assets/` and `scripts/` together. The project needs no ARSI checkout. Use a CLI and Skill from the same build.

When GitHub access is already allowed, the Agent can [check for a newer ARSI release](../../../skills/arsi/scripts/check-update.mjs) at handoff. It skips offline tasks and scheduled checks. The script caches public release metadata for 24 hours in `~/.cache/arsi/update-check.json`. A notice compares the latest release with the Skill's release baseline. The installed CLI may differ. Updates require your approval.

Start with a symptom, such as “Our support staff keep reassigning tickets. Can we try a better way using last week's tickets?” The Agent can inspect authorized examples and ask whether tickets go to the wrong team or stay unassigned. Agree on the outcome, unacceptable regressions and editable copies.

When another Agent could help, the assistant checks supported `contract.agent` plugins with `arsi list plugins` and uses its own tools to check the execution host. Finding an executable only establishes its presence. The assistant explains alternatives, data access, possible costs and remaining checks. Choose a tool or delegate the choice. Local comparisons can often avoid extra model calls.

For a new experiment your Agent writes two files by default. The [TypeScript Policy](../../../skills/arsi/references/typescript-policy.md) (`policy.ts`) determines what to measure first, what to reject, when to stop and which result to deliver. The Recipe (`recipe.yaml`) references it via `policy.file` and supplies data, plugin bindings and budgets. Before starting, review the actual baseline, alternatives, sample split, acceptance rules, execution method, model, time and usage limits, concurrency, side effects and outstanding checks. You can change these settings and review the updated plan. Confirm launch and optional monitoring separately. The Skill guides this conversation. Direct CLI commands do not prompt for approval.

The assistant [selects components](../../../skills/arsi/references/plugin-selection.md) from the installed catalog, including trusted team extensions. Even when a built-in Policy covers a similar workflow, the assistant writes the agreed rules in the local TS file. If only business scoring is missing, it adds just that [local plugin](writing-plugins.md). Requests to use a specific Policy, reproduce a starter, adjust settings only or resume preserve the chosen workflow.

### Try the offline starter

In a new working directory, inspect the installed capabilities and export into a new directory. This example needs no model or network access. The export includes YAML and TypeScript examples. The commands below select `recipe-ts.yaml`. TypeScript and extensions execute inside ARSI. Review and trust the files before loading them.

```sh
arsi list recipes
arsi recipe schema
arsi recipe export recipe.skill-search --to demo
arsi policy check demo/policy.ts --recipe demo/recipe-ts.yaml --plugin-dir demo/extension
arsi recipe inspect demo/recipe-ts.yaml --plugin-dir demo/extension
arsi doctor demo/recipe-ts.yaml --plugin-dir demo/extension --json
arsi run demo/recipe-ts.yaml --plugin-dir demo/extension --id demo-01
arsi show demo-01 --summary
arsi measurements demo-01
```

The catalog gives each starter's description, Policy input and output schemas, budget and plugin directories. For other starters use the returned Recipe path and repeat `--plugin-dir` for each returned directory. Review unchecked diagnostics. The offline example measures a text predicate going from 0 to 1. It demonstrates execution only.

`arsi recipe inspect` loads and validates the Recipe, showing resolved bindings, Policy ID and digest, budgets, Watchdog mode and enabled evolution modules. It omits plugin configuration and input data. Review local files for model, data scope and concurrency. Inspection skips diagnostics and evaluations. Load only trusted extensions because loading can execute code. Full `doctor` checks may start native tools, probe networks or prepare images. Verify authorization first.

### Check progress from a conversation

Keep the launch directory and experiment ID. The Agent can call `arsi show <id> --summary` for observed status, limits and usage. A saved run without a fresh execution lock can be `unconfirmed`. Check the owner before retrying. Use `arsi measurements <id> --offset 0 --limit 50` to compare metrics and coverage, following `nextOffset` until null.

Check the final Policy selection with `arsi show <id>`. Use `arsi measurements <id> --items <measurement-ref>` for paginated item metrics when recorded. For Harness experiments, use `arsi export-harness <id> <directory>` to export the selection into a fresh directory. The assistant can prepare a business report without parsing internal storage.

For a continuing experiment the Agent can offer read-only checks through its host scheduler. Agree on frequency, destination and stopping conditions separately from launching the experiment. The Agent should verify the scheduled task, report its ID and stop monitoring at completion. Without a scheduler, ask for a manual check. The foreground `arsi run` process needs its own owner throughout execution.

## Add a skill to the evaluated Agent

Select a skill in the public Evaluator configuration. The Solver makes the selected files available to the evaluated Harness. A custom program chooses when to read them.

1. Prepare a directory containing `SKILL.md`. Its `name` identifies the skill, `description` explains its purpose, and the body contains the instructions. For example:

   ```markdown
   ---
   name: output-checks
   description: Check task outputs before finishing.
   ---

   Before finishing, verify that the requested files exist and report any missing outputs.
   ```

2. Save it as `output-checks/SKILL.md` beside `evaluator.yaml`. Set `evaluation.solver.config.resources.skills: [./output-checks]`. For a complete resource tree, put it in `skills/output-checks/` under `resources.path` instead.
3. To allow edits to this file, use `optimization.editable.skills: [{ name: output-checks, include: [SKILL.md] }]` in `recipe.yaml`. See the [configuration guide](configuration.md#select-editable-resources). Check the actual skill read or a distinctive action in the [replay](running-experiments.md#replay-a-harness-evaluation).

## Configure skills for optimization plugins

`proposer.agent` copies the locked skill directories into `.agents/skills/` in the workspace for the current call. Pi, Codex and TRAE CLI discover the skills and read their instructions and references as needed.

1. Prepare a skill directory, such as `my-experiment/skills/code-editing/SKILL.md`.
2. Add `skills` to an existing plugin binding's configuration in the Recipe:

   ```yaml
   # Recipe excerpt
   bindings:
     proposer:
       config:
         skills:
           - ./skills/code-editing
   ```

`proposer.operator` uses the same `skills` list for static and performance diagnosis, generation and repair. When skills are configured, the Proposer copies their directories into `.agents/skills/` and writes their names and descriptions to `context/skills.json`. With an empty skill list, the prompts work from the supplied source and task evidence. The built-in Ascend C prompts consult configured CANNBot references for the relevant target chip and operator family. See the [Ascend C bias-GELU example](../../../examples/artifacts/kernel/bias-gelu-ascendc/README.md) for the three local skill paths. RSI uses the Recipe's local directories. A static category absent from the configured retrieval bundle can still guide a proposal using the source and any mounted skills.

The [MMOE Ascend C example](../../../examples/artifacts/kernel/mmoe-950dt/README.md) gives both recorded kernels a catalog of pinned CANNBot skills that the Proposer can search and read on demand. The launcher checks knowledge coverage before search.

### Configure specialist agents

Set `subagents` in the same `proposer.agent` binding. RSI locks role prompts and skills with the Recipe. Parent and child sessions share the project directory. Pi delegates through the RSI `subagent` tool. Codex and TRAE CLI use native delegation with role files generated in `.codex/agents/` and `.trae/agents/` respectively. ARSI configures one level of delegation for TRAE roles. Review [Agent permissions](configuration.md#agent-permissions) before using tools that access local files.

```yaml
subagents:
  - name: research-scout
    description: Investigate configuration options and supporting evidence.
    prompt: ./roles/research-scout.md
```
