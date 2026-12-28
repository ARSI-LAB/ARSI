# Harness 示例

[English](README.md) | 简体中文

先按 `<harness>-<policy>` 选择目录。`runtime` 保持程序固定，只优化原生资源。`source` 仅修改用户提供的源码工程。`joint` 在同一候选中修改源码和独立资源。已有 DSH 策略保留各自的 Recipe 结构。

| Harness   | Policy    | 优化对象  | 示例                                                    | 改动与准备工作                                                                                    |
| --------- | --------- | --------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Codex     | Greedy    | `runtime` | [runtime](codex-greedy/runtime/recipe.yaml)             | 从空基线创建 Skill。先登录 Codex，设置 `CODEX_MODEL`。                                            |
| Codex     | Greedy    | `runtime` | [installed](codex-greedy/runtime/installed/recipe.yaml) | 在独立安装目录中准备 `skills/verify`、`arithmetic@local` 和 `agents.max_threads`，写回前核对 ID。 |
| Codex     | Greedy    | `runtime` | [plugin](codex-greedy/runtime/plugin/recipe.yaml)       | 只修改插件内一个 Skill，保护清单和参考文件。                                                      |
| Codex     | Greedy    | `runtime` | [SWE-bench Pro](#swe-bench-pro)                         | 在 Docker 中用一道 Ansible 任务优化 Codex Skill。                                                 |
| Qwen Code | Greedy    | `runtime` | [runtime](qwencode-greedy/runtime/recipe.yaml)          | 在副本中修改 verify Skill。检查和运行都加 `--home "$PWD/home"`。                                  |
| Custom    | Greedy    | `source`  | [source](custom-greedy/source/recipe.yaml)              | 修改 Node.js 算术函数。优化端使用已配置的 Codex CLI。                                             |
| Custom    | Greedy    | `source`  | [Python](custom-greedy/python/recipe.yaml)              | 修复 `main.py` 中的乘法逻辑。确保 `PATH` 中有 `python3`，优化端使用已登录的 Codex CLI。           |
| Custom    | Greedy    | `joint`   | [joint](custom-greedy/joint/recipe.yaml)                | 同时优化上下文选择和 Skill 路由。用 Node.js 24 构建导出的工程。                                   |
| DSH       | Greedy    | `joint`   | [joint](dsh-greedy/joint/recipe.yaml)                   | 分页读取部署日志，同时优化读取工具和插件指令。                                                    |
| DSH       | WikiSkill | `runtime` | [recipe](dsh-wikiskill/README.md)                       | 从 Terminal-Bench 4.0 任务中提炼 Skill。                                                          |
| DSH       | Harness²  | `runtime` | [recipe](dsh-harness2/README.md)                        | 组合并比较 WorkBuddy 候选。                                                                       |
| DSH       | GEPA      | `runtime` | [recipe](dsh-gepa/README.md)                            | 进化搜索 Office 插件提示词。                                                                      |
| DSH       | Gym RSI   | `runtime` | [recipe](dsh-gym-gaia/README.md)                        | 使用 Gym 托管的运行时在 GAIA 任务上搜索。                                                         |

## 运行 Greedy 示例

在所选目录运行命令。`evaluator.yaml` 配置程序、资源和任务。`recipe.yaml` 选择策略、优化端和可编辑范围。Pi 优化端默认从环境读取 `MODEL_NAME`、`MODEL_ENDPOINT` 和 `MODEL_API_KEY`，使用 Chat Completions。Codex 使用 API 时需要 Responses。原生登录示例单独设置 `CODEX_MODEL`，不要把凭证写进工程。

```sh
arsi doctor recipe.yaml
arsi run recipe.yaml --id review
arsi show review
```

指定安装目录或可执行程序时，检查与运行使用相同参数。若本机发现了无法识别的启动脚本，将原生程序所在目录放在 `PATH` 前面，或在评测文件中设置 `runtime.path`。Greedy 平分保留当前候选。交付成果位于 `.rsi/experiments/review/result/`。参见[编辑权限](../../docs/users/guides/configuration_zh.md#选择允许优化的资源)、[独立复测](../../docs/users/guides/running-experiments_zh.md#独立复测-harness-候选)和[成果交付](../../docs/users/guides/harness-delivery_zh.md)。

## DSH 联合优化

在 [evaluator.yaml](dsh-greedy/joint/evaluator.yaml) 中将 `runtime.path` 指向可信的 DSH 源码工程，准备工程指定的 Node.js 和 pnpm 版本。示例使用内置构建，定制工程可用 `runtime.build` 覆盖构建步骤，保留 DSH 原生 CLI 和 SDK 布局。

任务要求连续读取两页部署日志，找出失败和回滚的版本。[recipe.yaml](dsh-greedy/joint/recipe.yaml) 仅允许修改 `read-render.ts` 和 `log-review/review.md`。检查模型收到的插件指令、两次 `read` 调用和首次返回的 `next_offset`。平分时可用 `arsi export-harness review proposed --candidate <ref>` 单独导出 `output.lastCandidateRef` 对应的候选。独立运行时重新构建 `source/`，在隔离的 DSH 配置目录安装同一候选的 `resources/plugins/log-review`。

## SWE-bench Pro

先准备 Docker，确认可以访问 SWE-bench Pro 2.0 数据集和任务镜像。设置上面的三个模型环境变量，确保同一服务同时支持 Codex 的 Responses 和 Pi 的 Chat Completions。运行会产生模型和容器开销。

进入 [swebench-pro](codex-greedy/runtime/swebench-pro/) 目录，按上面的命令运行。[evaluator.yaml](codex-greedy/runtime/swebench-pro/evaluator.yaml) 固定 Codex 版本和一道 Ansible 任务。[recipe.yaml](codex-greedy/runtime/swebench-pro/recipe.yaml) 关闭本机资源发现和 Watchdog，从空基线开始，只允许优化 Skill。Greedy 比较基线与一轮候选的任务成功率。单题用于验证流程，评估收益请另用独立验证集。
