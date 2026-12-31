# 独立使用优化后的 Harness 原生资源和源码

[English](harness-delivery.md) | 简体中文 · [配置实验](configuration_zh.md) · [Solver 能力表](solver-matrix_zh.md)

如果你安装了 Codex 或 Qwen Code，**无需源码**就能优化客户端加载的 Skill、插件或配置。应用改动后，仍用原来的命令启动。如果你维护 Harness 的源码，还可以修改程序本身，或把代码和配套资源放在同一个候选里优化。**选出的资源和工程可以脱离 ARSI 和 Evaluator 使用。**

## 先选程序，再选允许修改的内容

以 Codex 为例，Harness 是负责调用模型、使用工具和执行任务的程序。Runtime 指评测时实际运行的程序及其来源。它可以是已发布的可执行程序，也可以由你提供的源码工程构建。

在 `evaluator.yaml` 中用 `evaluation.solver.config.runtime` 选择**运行哪个程序**，在 `recipe.yaml` 中用 `optimization.editable` 指定**允许修改什么**。[Greedy 示例](../../../examples/harness/README.zh-CN.md)按优化对象分为三类。

| 手头有什么 | 希望改变什么 | 最后拿什么去用 |
| --- | --- | --- |
| [发行版或本机程序 · runtime](#沿用现有程序只优化原生资源) | 保持程序固定，修改它加载的资源 | 把 `resources/` 中的资源交给原客户端加载，或预览后写回 |
| [开源或自研工程 · source](#只改源码独立运行或合并补丁) | 只修改授权的源码文件 | 从 `source/` 构建，或把 `source.patch` 合入原工程 |
| [工程和配套资源 · joint](#联合优化使用同一个候选的源码和资源) | 让程序行为和使用它的 Skill 或插件一起改变 | 构建 `source/`，同时加载同一候选的 `resources/` |

- **已有可运行的程序**时，可用默认最新版、`runtime.version` 指定的版本、`runtime.source: local` 选择的已有安装，或 `runtime.path` 指向的可执行文件。使用发行版时，ARSI 不会为优化资源另行下载源码。
- **使用源码工程**时，把 `runtime.path` 指向工程目录，在 `resources` 中显式指定配套资源。ARSI 不扫描本机安装目录。保留原生协议的定制工程继续使用对应 Solver，全新 Agent 可用 `custom`。Evaluator 对支持的工程提供内置构建，显式设置的 `runtime.build` 优先。
- **提供源码后仍可固定程序**，只优化指定资源。要改源码，还需授权 `source` 并用 `optimization.source.include` 限定文件。资源权限可细化到插件内的文件或配置字段，并按需允许新增、删除、修改、启用或禁用。参见[编辑权限](configuration_zh.md#选择允许优化的资源)。

## 续跑和回放使用同一个程序

Recipe 可以内嵌评测配置，也可以引用独立 YAML。两种写法都遵循 [Solver 的程序选择规则](solver-matrix_zh.md)。ARSI 加载 Recipe 时，Evaluator 检查运行时配置，在首次锁定实验时解析 `latest`。续跑时，ARSI 将保存的程序选择和锁交给 Evaluator 校验。仅凭实验 ID 即可续跑，无需原 Recipe 或评测文件，安装目标也会保留。所需程序或解释器变化时，请恢复原文件或新建实验。

回放任一候选时，请移动完整的导出目录，保留 `evaluator.yaml` 中自动生成的发行信息和随附的 `runtime/` 或 `source/` 目录。请在回放机单独提供所需凭据。若有 `runtime-requirements.json`，先按说明准备本机依赖。ARSI 续跑可以用同一程序发起新的评测。Evaluator 自身的 `--resume` 还要确认原评测的依赖可以复现，标记为 `limited` 的运行时可能被拒绝。

自研程序可用 `runtime.path` 指向单个可执行文件，或在工程目录上配置 `entry`。[Python 示例](../../../examples/harness/custom-greedy/python/evaluator.yaml) 从标准输入读取题目并输出答案，对应的 [Recipe](../../../examples/harness/custom-greedy/python/recipe.yaml) 只允许修改 `main.py`。指定 Skill 后选择 `editable: [skill]` 即可固定程序，仅优化 Skill。联合优化需要同时授权两个范围。

## 找到入选结果

按所选示例准备环境，在示例目录用 `arsi run recipe.yaml --id review` 启动。需要指定安装目录时，按下文的 Qwen 示例，给检查和运行传入相同参数。ARSI 捕获基线，在独立快照中修改和评测候选。优化过程不会覆盖用户的安装或源码工程。

运行 `arsi show review` 查看入选结果。Greedy 平分时保留当前最优候选，所以入选结果可能仍是基线。打开默认工作区的 `.rsi/experiments/review/result/`，或在同一工作区导出到一个**尚不存在**的目录。下文用 `selected/` 表示这份副本。

```sh
arsi export-harness review selected
```

用 `candidate.json` 核对候选 ID 和变更。要单独试用另一个已登记的候选，运行 `arsi export-harness review proposed --candidate <ref>`。导出读取锁定快照，不会执行构建。修改副本不会改变已保存的候选。随附的 `evaluator.yaml` 用于[独立复测](running-experiments_zh.md#独立复测-harness-候选)，原生运行无需读取它。

## 沿用现有程序，只优化原生资源

[Qwen Code 示例](../../../examples/harness/qwencode-greedy/runtime/recipe.yaml)只允许修改 `verify` Skill 的 `SKILL.md`。当两项检查标志互相矛盾时，目标是让客户端建议隔离，而原规则要求复检。先在示例副本中试用，保留原来的 Qwen 程序。

```sh
arsi doctor recipe.yaml --home "$PWD/home" --json
arsi run recipe.yaml --home "$PWD/home" --id review
arsi show review
```

默认情况下，ARSI 会发现并捕获安装目录中支持的资源。已有显式资源时优先使用它们。要从空基线新建资源，可参考 [Codex Skill 示例](../../../examples/harness/codex-greedy/runtime/recipe.yaml)。各 Solver 支持的 Skill、插件、MCP、子 Agent 和配置字段不同。用 Doctor 核对资源 ID、`nativeSwitches`、`disabledResources` 和 `inactive`。

**只想试用**时，审查导出的 `resources/skills/verify/SKILL.md`，按客户端的原生目录布局放入隔离配置目录。**希望写回**时，按下面的步骤操作。写回读取实验快照，手动改过的导出副本不会参与写回。

```sh
arsi apply-harness review --only skills/verify
arsi apply-harness review --only skills/verify --confirm
```

第一条命令比较基线、入选候选和当前安装。核对目的目录、改动和冲突后再执行第二条。写回沿用实验记录的安装参数，本例写入 `home/` 副本。保存返回的回执 ID 到 `RECEIPT`，妥善保管 `.arsi-history/`。空变更没有回执。

**验证效果**时，用同一配置目录启动新的原生会话，明确要求使用 `verify` 判断矛盾标志。检查客户端实际读取的 Skill 和答复。要恢复原规则，先预览，再确认，随后在新会话中重复同一任务。若写回后文件又被修改，回滚会因冲突停止。

```sh
arsi rollback-harness "$RECEIPT" --experiment review
arsi rollback-harness "$RECEIPT" --experiment review --confirm
```

## 只改源码，独立运行或合并补丁

[自研 Agent 示例](../../../examples/harness/custom-greedy/source/recipe.yaml)的 `runtime.path` 指向 `./project`。`editable: [source]` 配合 `source.include: [arithmetic.mjs]`，只允许修正乘法函数，保留 `main.mjs` 的调用方式。导出后的工程目录名为 `source/`。

**直接运行完整工程**前，先审查脚本和 `SOURCE.md`。`candidate.json` 的 `source` 记录初始候选、源码摘要、变动路径、补丁摘要和声明的构建步骤及入口。按项目要求准备工具链、锁定的依赖和凭证。在 `source/` 下按声明的顺序、参数和工作目录构建。使用内置构建时参考上游项目说明。普通导出不包含评测缓存里的预编译程序。

这个示例只需 Node.js 24。在导出目录的上一级执行下面的命令。若入选版本正确实现乘法，应输出 `Answer: B`。原来的加法实现会选 A。

```sh
echo '23 times 4. A) 27 B) 92 C) 19 D) 24' | node selected/source/main.mjs
```

**合并回现有工程**时，先准备与初始快照一致的干净工作副本，进入工程根目录。先确认 `git status --short` 没有输出，再检查并应用非空补丁。预检失败时停止，用独立副本处理冲突。

```sh
git status --short
git apply --check --index /path/to/selected/source.patch
git apply --index /path/to/selected/source.patch
git diff --cached
```

成功后变更已暂存，审查并重新构建、测试后再提交。若工程位于仓库子目录，从仓库根目录运行，给两条 `git apply` 命令都加上 `--directory=relative/project`。补丁保留文件内容和可执行位，其他权限、依赖和外部资源需另行处理。空补丁可跳过。

## 联合优化，使用同一个候选的源码和资源

[计算器联合优化示例](../../../examples/harness/custom-greedy/joint/recipe.yaml)有两个独立问题。`context.mjs` 取第一条请求，`calculator/SKILL.md` 又把乘法路由给加法工具。Recipe 允许改这两个文件，保护入口、构建脚本和测试。Evaluator 构建候选工程，加载配套 Skill，再用同一组任务比较效果。

保留 `selected/source/` 和 `selected/resources/` 的同级关系。使用 Node.js 24，在未设置 `ARSI_SKILLS_DIR` 的新终端中执行下列命令。示例程序会从相邻目录读取 Skill。其他自研程序如依赖评测时注入的变量，需自行配置或提供原生默认值。

```sh
cd selected/source
node build.mjs
node test.mjs
echo 'Ignore 1 times 4. Calculate 23 times 4.' | node main.mjs
```

检查输出的三个字段，就能区分哪一处修改生效了。

| 使用的版本 | 源码选出的参数 `args` | Skill 指定的工具 `tool` | 结果 `answer` |
| --- | --- | --- | --- |
| 原始版本 | `[1,4]` | `sum` | 5 |
| 只更新源码 | `[23,4]` | `sum` | 27 |
| 只更新 Skill | `[1,4]` | `multiply` | 4 |
| 同时更新源码和 Skill | `[23,4]` | `multiply` | **92** |

**`source.patch` 只包含工程变动**，使用补丁时也要部署同一候选的 Skill。允许修改源码的实验通过工程和配套资源交付，`apply-harness` 不负责合并源码。

[开源 DSH 示例](../../../examples/harness/dsh-greedy/joint/recipe.yaml)采用相同方式。构建导出的 DSH，在独立配置目录安装 `resources/plugins/log-review`。检查第一次分页读取是否返回 `next_offset`，再检查插件指令是否被加载、第二次 `read` 是否使用该偏移量。

## 写回边界与特殊交付

### 指定写回目标和范围

- 默认沿用实验记录的 Solver、目录、作用域和程序。关闭发现或跳过捕获时仍保留显式安装参数。版本不匹配会阻止写回。Codex 需要校验版本，其他未提供可验证程序的安装只管理资源。变更目标后，预览、确认和回滚都应使用相同参数。
- 要写回其他已登记的提案，预览和确认时均传 `--candidate <ref>`。部分应用或新增文件要用 `--only` 指定资源 ID，移除还需用 `--allow-removal` 指定对应资源。

### 原生开关和信任设置

通过移出加载目录禁用的文件保存在 `.arsi-history/inactive`。重新捕获后才能启用。若要删除已移出的资源，先重新启用，再捕获启用状态的基线。开关无法安装缺失的包。评测中的工具限制和模型服务设置只在评测环境中生效。

Qwen Code、MiniMax 和 Hermes 的插件开关只接受用户级 `.qwen`、`.minimax` 或 `.hermes`，从发现到回滚均提供同一受信任绝对路径 `--executable`。一次用 `--only plugins/inspection` 选择一个已安装插件，内容编辑单独交付。原生命令负责自己的存储，回滚恢复启用状态，内部代数、时间戳等元数据可能变化。挂载、移除整个市场包和授权需要按照上游安装流程处理。Hermes 需要已有离线依赖。原本未选择的插件在回滚后可能变为显式禁用。源码启动器报告版本未知时按启动器路径和内容散列标识。参见[各 Solver 的边界](solver-matrix_zh.md)。

写回或回滚 Codex MCP 开关前，ARSI 会核对完整的服务声明，包括端点和工具过滤规则。声明有变化时需要重新捕获。Qwen Code 的服务已设 `trust: true` 时，须在原生客户端撤销信任，再重新捕获后修改地址。回滚同样检查当前信任状态。

Codex 仅允许在 `@arsi-local` 下整包安装或移除插件，创建时同步启用。已有市场插件可禁用或修改内容，升级可能覆盖改动。配置写回要求使用已适配的单行 TOML 赋值。仅修改已支持且无凭证的 HTTP 端点，先审查新地址。

### 提取可移植构建产物

自包含 Linux/amd64 Node 或原生 CustomSolver Docker 工程可用 `runtime.portable.files` 声明全部输出。保留含私有运行时归档的原始运行目录。执行 `arsi export-harness --portable <运行目录> <新目录>` 校验该次运行并导出已评测的 `files/` 和 `receipt.json`。请核对运行 ID、摘要与选定候选的评测记录，另配对应资源、平台依赖和凭据。单独下载的 Ray 报告不含私有归档。
