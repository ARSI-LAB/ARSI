# 使用 Skill

[English](using-skills.md) | 简体中文 · [快速入门](../getting-started_zh.md)

本指南按使用对象，介绍编程助手、被评测的 Agent 和优化插件的三种接入方式。

## 为编程助手接入 RSI Skill

RSI Skill 用来指导编程助手编写和校验实验配置（Recipe），并排查实验问题。

1. 将完整的 [RSI Skill 目录](../../../skills/arsi/SKILL.md)放到编程助手支持的 Skill 目录中，保留 `SKILL.md` 及同级的 `references/`、`assets/`。
2. 让编程助手读取该 Skill，再提出具体任务，例如“为当前项目编写 Recipe 并执行校验”。也可以直接向编程助手提供 `SKILL.md` 的路径。

## 为被评测的 Agent 添加 Skill

在公开的 Evaluator 配置中选择 Skill。Solver 将所选文件提供给被评测的程序（[Harness](harness-delivery_zh.md)），自研程序可自行决定何时读取。

1. 准备一个包含 `SKILL.md` 的目录。文件中的 `name` 是名称，`description` 是用途，正文写执行指导，例如：

   ```markdown
   ---
   name: output-checks
   description: Check task outputs before finishing.
   ---

   Before finishing, verify that the requested files exist and report any missing outputs.
   ```

2. 保存为与 `evaluator.yaml` 同级的 `output-checks/SKILL.md`，设置 `evaluation.solver.config.resources.skills: [./output-checks]`。若使用完整资源目录，将文件放到 `resources.path` 下的 `skills/output-checks/`。
3. 允许优化该文件时，在 `recipe.yaml` 中设置 `optimization.editable.skills: [{ name: output-checks, include: [SKILL.md] }]`。详见[配置指南](configuration_zh.md#选择允许优化的资源)。[复测](running-experiments_zh.md#独立复测-harness-候选)时查看 Skill 的实际读取记录或能够辨认的行为。

## 为优化插件配置 Skill

`proposer.agent` 将 Recipe 锁定的 Skill 目录复制到本轮 workspace 的 `.agents/skills/`。Pi、Codex 和 TRAE CLI 会发现 Skill，按需读取正文和参考文件。

1. 准备 Skill 目录，例如 `my-experiment/skills/code-editing/SKILL.md`。
2. 在 Recipe 中，向已有插件绑定的配置添加 `skills`：

   ```yaml
   # Recipe excerpt
   bindings:
     proposer:
       config:
         skills:
           - ./skills/code-editing
   ```

`proposer.operator` 的静态诊断、性能诊断、生成和修复阶段共用这份 `skills` 列表。配置了 Skill 时，提案插件（Proposer）会把相应目录复制到 `.agents/skills/`，并把名称和描述写入 `context/skills.json`。Skill 列表为空时，内置提示词直接使用提供的源码和任务证据。内置 Ascend C 提示词会查阅所配置的 CANNBot 资料中适用于目标芯片和算子类型的参考。[Ascend C bias-GELU 示例](../../../examples/artifacts/kernel/bias-gelu-ascendc/README.zh-CN.md)给出了三个本地 Skill 目录，RSI 从 Recipe 中读取这些目录的路径。若检索资源包没有覆盖某类静态诊断，Proposer 仍可根据源代码和已加载的 Skill 生成提案。

参见 [MMOE Ascend C 示例](../../../examples/artifacts/kernel/mmoe-950dt/README.zh-CN.md)，了解如何为两个录制算子提供固定版本的 CANNBot Skill 目录，供 Proposer 检索和按需读取。示例中的启动脚本会在搜索前检查知识库是否覆盖这两个算子。

### 配置子 Agent

在同一个 `proposer.agent` 绑定中配置 `subagents`。角色指令和 Skill 会随 Recipe 锁定。父子 Agent 共享工作目录，各自使用独立会话。Pi 通过 RSI 的 `subagent` 工具委派。Codex 和 TRAE CLI 分别加载 `.codex/agents/` 和 `.trae/agents/` 下生成的角色 TOML 文件，使用原生委派。TRAE 角色的委派深度设为一层。使用能访问本地文件的工具前，请查看 [Agent 权限](configuration_zh.md#agent-权限)。

```yaml
subagents:
  - name: research-scout
    description: Investigate configuration options and supporting evidence.
    prompt: ./roles/research-scout.md
```
