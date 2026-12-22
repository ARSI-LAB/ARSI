# 独立使用 Harness 优化成果

[English](harness-delivery.md) | 简体中文 · [配置实验](configuration_zh.md) · [Solver 能力表](solver-matrix_zh.md)

按[运行与复测指南](running-experiments_zh.md#独立复测-harness-候选)完成实验后，打开 `.rsi/experiments/review/result/`，或在实验工作区运行 `arsi export-harness review selected`。下文用 `review` 表示实验 ID，`selected` 表示新目录。修改交付副本不会改变已保存的候选。

发行版沿用原有客户端，加载 `resources/` 内启用的文件。源码版使用配套资源构建 `source/`，源码补丁只覆盖工程。两种方式都可以脱离 ARSI 和 Evaluator 运行。

| 文件 | 用途 |
| --- | --- |
| `source/` | 完整源码快照，包含已捕获的依赖锁文件 |
| `resources/` | 可选的配套原生资源，与源码补丁分开交付 |
| `candidate.json` | 候选和资源标识。`source` 包含初始候选引用、两份源码摘要、Git 变动路径、补丁 SHA-256、声明的构建步骤和入口 |
| `SOURCE.md` | 构建和合并说明 |
| `source.patch` | 相对于原工程根目录的 Git 补丁 |
| `evaluator.yaml` | 可选的重评配置，使用导出的工程 |

## 选择其他候选

导出时追加 `--candidate <ref>` 可选择已登记的候选。ARSI 读取锁定的快照，保留原工程，不会执行构建。加载插件或运行脚本前，检查 `candidate.json` 和代码。

## 独立运行

先审查所有变更。按工程要求准备运行平台、依赖锁、工具链、凭据和原生资源布局。根据工程文档准备依赖。在 `source/` 下按顺序执行构建步骤，遵守声明的参数和工作目录，然后启动声明的入口。隐式上游构建请遵循上游工程文档。导出不会提取评测缓存中的预编译程序。若自研程序依赖注入的环境变量，需要提供原生默认值或单独设置这些变量。

[自研交付示例](../../../examples/harness/custom-greedy/joint/recipe.yaml)导出后只需要 Node.js 24。输入工程位于 `project/`，导出后保持 `source/` 和 `resources/` 同级，在未设置 `ARSI_SKILLS_DIR` 的新终端中运行。

```sh
cd selected/source
node build.mjs
node test.mjs
echo 'Ignore 1 times 4. Calculate 23 times 4.' | node main.mjs
```

正确的候选会选择最近的请求及乘法工具，返回 92。请核对实际入选结果后再判断是否提升。

## 合并回自己的工程

空补丁可直接跳过，此时仍可能有资源变动。对于非空补丁，先准备与初始快照一致的干净工程。本示例还需要将选中的原生资源放在工程同级目录。进入工程根目录后，使用补丁的绝对路径。

```sh
git status --short
git apply --check --index /path/to/selected/source.patch
git apply --index /path/to/selected/source.patch
git diff --cached
```

发现本地修改或预检失败时请停止，用独立工作副本处理冲突。Git 将核对受影响的跟踪文件与索引，成功后暂存变更。审查结果，再次执行原生构建和测试后再提交。Git 补丁可保留文件内容和可执行位，其他文件权限、依赖及资源需要单独处理。若原工程位于仓库子目录，请在仓库根目录执行，两条 apply 命令均需添加 `--directory=relative/project`。

## 开源工程示例

以 DSH 为例，构建导出的工程，并在独立配置目录中加载配套插件。分别检查部分文件读取行为和插件指令，确认两项修改都生效。

## 提取可移植构建产物

自包含 Linux/amd64 Node 或原生 CustomSolver Docker 工程可用 `runtime.portable.files` 声明全部输出。保留含私有运行时归档的原始运行目录。执行 `arsi export-harness --portable <运行目录> <新目录>` 校验该次运行并导出已评测的 `files/` 和 `receipt.json`。请核对运行 ID、摘要与选定候选的评测记录，另配对应资源、平台依赖和凭据。单独下载的 Ray 报告不含私有归档。
