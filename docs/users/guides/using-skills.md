# Use skills

English | [简体中文](using-skills_zh.md) · [Getting started](../getting-started.md)

This guide covers three ways to provide skills: to a coding Agent, to the evaluated Agent, and to optimization plugins.

## Give a coding Agent the RSI Skill

The RSI Skill guides a coding Agent through writing experiment configurations (Recipes), validating them, and troubleshooting experiments.

1. Place the complete [RSI Skill directory](../../../skills/arsi/SKILL.md) in a skill location supported by your coding Agent, keeping `SKILL.md` and its sibling `references/` and `assets/` directories.
2. Ask the coding Agent to read the RSI Skill, then give it a concrete task, such as “Write a Recipe for this project and validate it.” You can also give the coding Agent the path to `SKILL.md` directly.

## Add a skill to the evaluated Agent

Select a skill in the public Evaluator configuration. The Solver makes the selected files available to the [Harness](harness-delivery.md), the program under evaluation. A custom program chooses when to read them.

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

`proposer.operator` uses the same `skills` list for static and performance diagnosis, generation and repair. When skills are configured, the proposal plugin (Proposer) copies their directories into `.agents/skills/` and writes their names and descriptions to `context/skills.json`. With an empty skill list, the prompts work from the supplied source and task evidence. The built-in Ascend C prompts consult configured CANNBot references for the relevant target chip and operator family. See the [Ascend C bias-GELU example](../../../examples/artifacts/kernel/bias-gelu-ascendc/README.md) for the three local skill directories that RSI reads from the Recipe. A static category absent from the configured retrieval bundle can still guide a proposal using the source and any mounted skills.

The [MMOE Ascend C example](../../../examples/artifacts/kernel/mmoe-950dt/README.md) gives both recorded kernels a catalog of pinned CANNBot skills that the Proposer can search and read on demand. Before the search starts, the example launcher checks that the catalog covers both operators.

### Configure specialist agents

Set `subagents` in the same `proposer.agent` binding. RSI locks role prompts and skills with the Recipe. Parent and child sessions share the project directory. Pi delegates through the RSI `subagent` tool. Codex and TRAE CLI use native delegation with role files generated in `.codex/agents/` and `.trae/agents/` respectively. ARSI configures one level of delegation for TRAE roles. Review [Agent permissions](configuration.md#agent-permissions) before using tools that access local files.

```yaml
subagents:
  - name: research-scout
    description: Investigate configuration options and supporting evidence.
    prompt: ./roles/research-scout.md
```
