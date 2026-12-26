# 复测 batch-128 MMOE Ascend C 算子

[English](README.md) | 简体中文

从 Ascend C 的 RSI 原生实验分别生成 Embedding-Concat 和 ReLU 的实验配置（Recipe）。复用原始录制输入、模型、检索配置、精度校验、评测超时和两次完整回放。生成的 Recipe 省略顶层 `budget` 和 OpenCode Agent 的 `timeoutMs`，Runtime 继续统计操作和评测次数。

原始导出配置为每个算子安排 3 次静态尝试和 10 个指标轮。每个指标轮根据性能采样证据诊断瓶颈，判断是否尝试修改。某轮没有改动、没有新假设或连续未提升时，实验 Policy 会继续后续轮次。必需的 profile 采集失败仍可结束指标搜索。Policy 可以为一个通过正确性校验、比当前最优慢超过 5% 的未采纳静态候选采集性能数据。前 9 个指标轮中，每个通过正确性校验但未被采纳的不同候选也会采样一次，供下一轮提案参考。

## 生成配置包

在已安装 pnpm 依赖的本版本 RSI 检出中执行。原实验的结果目录须包含 `evidence/{embedding-concat,relu}/effective-recipe.yaml` 和 `evidence/common/device-mapping.json`。两个负责提议内核修改的插件（Proposer）使用设备记录里的型号和逻辑设备编号作为硬件上下文。第三个参数为本地 [CANNBot Skills 仓库](https://gitcode.com/cann/cannbot-skills)。默认使用提交 `2818cd2159ca0c14d4f30f70a940047862771acb`，也可在生成配置包时通过 `CANNBOT_SKILLS_REVISION` 选择该仓库中另一个版本。

在本示例的源码目录中执行以下命令。

```sh
node ./prepare-kit.mjs "$results" "$new_kit" "$cannbot_skills_checkout"
```

配置包记录两个仓库的版本，从 Git 导出固定版本的 CANNBot Skills 仓库，并按仓库相对路径索引 `SKILL.md`。提案器在诊断、生成和修复阶段使用 `cannbot-catalog` 技能搜索索引，按需读取相关技能和参考文件。实验目标要求 Agent 在说明中引用仓库路径，并将建议与源码或 profile 证据关联。Ascend C 提示词取自同一版本的 Policy。

## 在目标机器上准备和运行

将配置包复制到目标容器，保留原始录制目录的挂载路径。可将 `ARSI_CHECKOUT` 指向已构建的 `arsi-commit.txt` 对应版本，也可把该版本的 `dist/`、`package.json` 和目标平台的生产依赖放入 `$new_kit/cli/`。

启动器默认使用配置包内的 [runtime.example.sh](runtime.example.sh)。将机器相关设置放进本地 Bash 文件，并用 `MMOE_RUNTIME_ENV` 指定其绝对路径。例如可将以下配置保存为 `/path/to/mmoe-env.sh`，再替换为目标机器上的路径。

```bash
source /path/to/cann/set_env.sh
export PATH="/path/to/node24/bin:$PATH"
export OPENCODE_CONFIG=/path/to/opencode.json
export CANNBOT_KNOWLEDGE_ROOT=/path/to/cannbot-knowledge
export MMOE_PYTHON=/path/to/python-env/bin/python
```

查询芯片相关知识时，使用知识库 Registry 中的目标平台 ID。已知该 ID 时，可在本地环境文件中设置 `CANNBOT_KNOWLEDGE_PLATFORM`。

准备工作目录之前，检查生成的 `embedding.recipe.yaml` 和 `relu.recipe.yaml`，按需同步修改 OpenCode 可执行文件、embedding 解释器和模型资源、Evaluator Python 及 `profiling.msprofBin` 等机器相关路径。Evaluator 的设备编号和 profiling 的设备名应对应目标硬件。使用同一张 NPU 的实验应设置相同的 `MMOE_DEVICE_LOCK`。默认锁文件位于运行环境脚本所在目录的上一级，即该目录下的 `.rsi/serial.lock`。

每份生成的 Recipe 中，以下超时均以毫秒为单位，取 `0` 到 `2147483647` 之间的整数。将三项都设为 `0` 可分别关闭这些超时限制。

- `bindings.proposer.config.modelRequestTimeoutMs` 限制 Proposer 的模型请求时长。
- `bindings.summarizer.config.modelRequestTimeoutMs` 限制 Summarizer 的模型请求时长。
- `bindings.proposer.config.embedding.timeoutMs` 限制 embedding 工作进程的运行时长。

Evaluator SDK 另有三个以秒为单位的超时字段，均须为正值。若将 `benchmark.config.timeoutSeconds`、`benchmark.config.profiling.attemptTimeoutSeconds` 和 `run.timeoutSeconds` 都设为 `2147483`，每项超时约为 24.9 天。

```sh
export ARSI_CHECKOUT=/path/to/built/ARSI
export MMOE_RUNTIME_ENV=/path/to/mmoe-env.sh
export MMOE_DEVICE_LOCK=/path/to/experiment-state/npu0.lock
# Prepare the Embedding-Concat workspace without running it.
"$new_kit/rerun.sh" --prepare-only embedding "$previous_embedding" "$new_embedding"
# Run the prepared workspace with the same arguments.
"$new_kit/rerun.sh" --run-prepared embedding "$previous_embedding" "$new_embedding"
# Prepare and run ReLU in a separate workspace.
"$new_kit/rerun.sh" relu "$previous_relu" "$new_relu"
```

每个算子使用一个尚未创建的短路径工作目录。也可在命令末尾传入已有的运行环境脚本路径，该脚本须提供相同的环境并支持 `@python`。

首次调用设备前，启动脚本执行 `knowledge_query.py discover --json`，将知识库覆盖范围保存到 `.rsi/cannbot-query.json`。启动脚本为 RSI 及其 Agent 设置 `RSI_CANNBOT_SKILLS_ROOT`，指向配置包内共享的 `cannbot-skills` 目录。Doctor 检查配置的目录检索技能，结果保存在 `.rsi/rerun-doctor.json`。搜索期间可以对照 Agent 的索引调用和提案说明，确认具体采用了哪条建议。进入新工作目录后，用 `show` 查看实验结果，再运行独立的分析脚本，从同一份本地记录中读取搜索用量。

```sh
id=$(cat .rsi/rerun-id)
entries="${ARSI_CHECKOUT:-$new_kit/cli}/dist/src/entries"
"$new_kit/runtime.example.sh" node "$entries/cli/main.js" --plugin-dir "$new_kit/plugin" show "$id" --checkpoint
"$new_kit/runtime.example.sh" node "$entries/operator-search-usage.js" "$id"
```
