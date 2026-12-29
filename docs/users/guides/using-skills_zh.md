# 使用 Skill

[English](using-skills.md) | 简体中文 · [快速入门](../getting-started_zh.md)

本指南按使用对象，介绍编程助手、被评测的 Agent 和优化插件的三种接入方式。

## 为编程 Agent 接入 ARSI Skill

安装 `arsi` CLI，将完整的 [ARSI Skill 目录](../../../skills/arsi/SKILL.md)放到 Agent 支持的 Skill 目录中。保留 `SKILL.md`、`references/`、`assets/` 和 `scripts/`。项目中无需 ARSI 源码。建议使用同一次构建的 CLI 和 Skill。

已获准访问 GitHub 时，Agent 可以在交付结果时[检查 ARSI 是否发布了新版本](../../../skills/arsi/scripts/check-update.mjs)。离线任务和定时巡检会跳过检查。脚本会将公开的发布信息缓存在 `~/.cache/arsi/update-check.json` 中，有效期为 24 小时。提醒依据是最新正式版与 Skill 发布基线的比较结果，本机 CLI 版本可能不同。更新前需要你明确同意。

可以直接描述痛点，例如“客服同事经常要重新分派工单，能拿上周的单子试试有没有更好的办法吗？”助手可以查看获准使用的样例，追问是派错了组，还是系统没能自动派单。双方确定目标、不能接受的退化和可修改的副本。

助手在确实需要另一位 Agent 参与时，用 `arsi list plugins` 查看支持的 `contract.agent` 插件，再用自己的工具检查执行环境。找到可执行文件只说明程序存在。助手会说明可选方案、数据去向、费用和仍需核实的条件。你可以选择工具或委托助手推荐。能够直接在本机比较的方案可以省去额外的模型调用。

新实验默认由你的 Agent 编写两份文件。[TypeScript Policy](../../../skills/arsi/references/typescript-policy.md)（`policy.ts`）定义先测什么、哪些结果应淘汰、何时停止和如何选出最终方案。`recipe.yaml` 通过 `policy.file` 引用它，指定数据、插件和预算。启动前可以核对实际配置，包括原做法和备选方案、数据划分、验收规则、执行方式、模型、时间和用量上限、并发数、影响范围和仍未验证的事项。修改条件后可以重新核对方案。启动和定时巡检分别确认。以上对话由 Skill 引导，直接执行 CLI 命令不会弹出确认提示。

助手会从已安装的插件和可信团队扩展中[选择组件](../../../skills/arsi/references/plugin-selection.md)。即使内置 Policy 能处理同类任务，助手也会把这次约定的规则写进本地 TS 文件。如果缺少业务评分能力，只补充相应的[本地插件](writing-plugins_zh.md)。如果你明确要求使用指定 Policy、复现模板、只调配置或续跑，助手会保留指定流程。

### 试跑离线模板

在新的工作目录中查看已安装的能力，将模板导出到新目录。此例无需模型或网络。导出目录中同时包含 YAML 示例和 TS 示例。以下命令选择 `recipe-ts.yaml`。TS 和扩展代码在 ARSI 进程内执行，只加载已审阅、可信的文件。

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

目录会列出各模板的用途、Policy 输入输出 Schema、预算和插件目录。其他模板使用导出结果中的 Recipe 路径，每个插件目录分别传一次 `--plugin-dir`。留意未检查的诊断项。离线示例中的文本匹配得分从 0 变为 1，只能说明执行流程有效。

`arsi recipe inspect` 加载并校验 Recipe，显示实际绑定、Policy 标识和摘要值、预算、Watchdog 模式以及启用的演化模块。它省略插件配置和输入数据。具体模型、数据范围和并发仍需结合本地文件核对。该命令不运行诊断或评测，但加载扩展本身可执行代码。只加载可信扩展。完整的 `doctor` 可能启动原生工具、探测网络或准备镜像，需先确认这些操作在授权范围内。

### 通过对话查询进度

保留启动目录和实验 ID。Agent 可以通过 `arsi show <id> --summary` 查询当前状态、预算和用量。已记录为运行中但没有有效执行锁的实验可能显示为 `unconfirmed`，重试前先核对执行进程。使用 `arsi measurements <id> --offset 0 --limit 50` 对比指标和覆盖情况，用 `nextOffset` 继续翻页，直到它为 null。

用 `arsi show <id>` 核对 Policy 的最终选择。按需用 `arsi measurements <id> --items <measurement-ref>` 分页读取已记录的逐项指标。在 Harness 实验中，用 `arsi export-harness <id> <directory>` 将选中版本导出到新目录。助手可据此制作业务报告，无需解析内部存储文件。

对持续运行的实验，Agent 可以询问是否通过宿主调度器定时只读巡检。启动实验和配置巡检分开授权。确认频率、通知位置和停止条件后，Agent 应核对已创建的任务、返回任务 ID，并在实验结束时停止巡检。如果宿主没有调度器，可以随时让 Agent 手动查询。前台的 `arsi run` 需要单独保持运行。

## 为被评测的 Agent 添加 Skill

在公开的 Evaluator 配置中选择 Skill。Solver 将所选文件提供给被评测的 Harness，自研程序可自行决定何时读取。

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

`proposer.operator` 的静态诊断、性能诊断、生成和修复阶段共用这份 `skills` 列表。配置了技能时，Proposer 会把相应目录复制到 `.agents/skills/`，并把名称和描述写入 `context/skills.json`。技能列表为空时，内置提示词直接使用提供的源码和任务证据。内置 Ascend C 提示词会查阅所配置的 CANNBot 资料中适用于目标芯片和算子类型的参考。[Ascend C bias-GELU 示例](../../../examples/artifacts/kernel/bias-gelu-ascendc/README.zh-CN.md)给出了三个本地技能路径。RSI 使用 Recipe 指定的本地目录。若检索资源包没有覆盖某类静态诊断，Proposer 仍可根据源代码和已加载的技能生成提案。

参见 [MMOE Ascend C 示例](../../../examples/artifacts/kernel/mmoe-950dt/README.zh-CN.md)，了解如何为两个录制算子提供固定版本的 CANNBot 技能目录，供提案器检索和按需读取。启动脚本会在搜索前检查知识库的覆盖范围。

### 配置子 Agent

在同一个 `proposer.agent` 绑定中配置 `subagents`。角色指令和 Skill 会随 Recipe 锁定。父子 Agent 共享工作目录，各自使用独立会话。Pi 通过 RSI 的 `subagent` 工具委派。Codex 和 TRAE CLI 分别加载 `.codex/agents/` 和 `.trae/agents/` 下生成的角色 TOML 文件，使用原生委派。TRAE 角色的委派深度设为一层。使用能访问本地文件的工具前，请查看 [Agent 权限](configuration_zh.md#agent-权限)。

```yaml
subagents:
  - name: research-scout
    description: Investigate configuration options and supporting evidence.
    prompt: ./roles/research-scout.md
```
