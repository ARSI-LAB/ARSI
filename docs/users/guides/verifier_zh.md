# 诊断 Harness 的 rollout

[English](verifier.md) · [配置](configuration_zh.md)

在自定义 Policy 的训练评测和提案之间显式调用 `verifier.harness`。它读取成功的训练测量，保留原始分数和候选，返回完整报告的制品引用以及交给 Proposer 的精简分析。

## 绑定独立 Agent

在 Policy 的 require 中加入 `reviewer: 'contract.agent'` 和 `verifier: 'contract.verifier'`，将下列绑定合并到 Recipe。可以选择支持工具调用的低成本模型。Verifier 配置只要求填写 `agentRef`，其余字段展示默认值。

```yaml
bindings:
  reviewer:
    plugin: agent.pi
    config:
      model: ${VERIFIER_MODEL_NAME}
      base_url: ${VERIFIER_MODEL_ENDPOINT}
      api_key: ${VERIFIER_MODEL_API_KEY}
  verifier:
    plugin: verifier.harness
    config:
      agentRef: reviewer
      rubric:
        enabled: true
        preset: harness-general
      rollout:
        concurrency: 2
        maxEvidenceBytes: 65536
        trajectory:
          toolResults: preview
          previewChars: 200
          allowEvidenceLookup: true
          maxToolResultBytes: 4096
      differential:
        enabled: true
        analysisMode: selective
        maxPairs: 10
        scoreDeltaThreshold: 0.05
      aggregation:
        topK: 5
        ranking: impact
```

## 配置行为 Rubric

默认的 `harness-general` 在原有逐题调用中评估需求理解、信息收集、规划、工具使用、技能使用、推理、验收、错误恢复、效率和交付。行为等级独立于原始得分。设为 `rubric: { enabled: false }` 可关闭。若只关注少数维度，可将配置替换为下例，并在 Recipe 旁创建 `office.yaml`。

```yaml
rubric:
  dimensions: [verification, tool-use, skill-use]
  extensions: [./office.yaml]
```

```yaml
# office.yaml
dimensions:
  - id: formula-integrity
    criterion: Check that required formulas survive saving and that recalculated values match independently derived expectations.
```

最多加载 5 个文件，每个最多 10 项，合计最多 20 个维度。扩展 ID 需唯一且不能占用内置 ID。

- `rollouts[].diagnosis.ratings` 中的 `pass`、`partial`、`fail` 需引用 1 至 3 个可见步骤。后两者也可引用有证据的问题序号（从 1 开始）。证据不足记为 `unknown`，不适用记为 `not-applicable`，两者都不计入已评估数。
- 对选中的同题对照，复用修改后评级，在原有对照调用中评估修改前轨迹。`differences[].behavior` 仅在两侧都有明确等级时判断变化。`behavior` 汇总各维度的等级计数和对照变化。选择性对照优先抽取退步案例，不能据此推算总体退步率。
- 为控制成本，过滤常规状态事件，压缩重复日志和成功回执。预算不足时先缩短长参数，再优先保留错误、相关调用、恢复和验收步骤。查看 `traceCoverage` 可区分过滤、预算省略和截短。模型看到的 C1 等评分编号仅在本条轨迹内有效，报告恢复原始编号。Proposer 收到维度统计和主要问题的改进方向，完整引用保留在报告里。

## 向 Proposer 传递分析

对于 DSH，SDK 可能把开始事件中的题面保存到 `trajectory.json`（ATIF v1.7）。如果 `task-input` 和开始事件均未提供题面，Verifier 会核对任务和尝试标识，读取紧随会话开始事件的第一条用户消息。它保留原生会话步骤编号，不从后续用户消息中提取题面。

在 Policy 配置 Schema 中声明并通过 `policy.config.dataset.trainTaskIds` 指定训练题，或使用评测协议的训练集。保持训练集与留出集分离。建议在 AgentBench 评测配置中设置 `evaluation.includeTaskAnswer: true` 以公开题目。Verifier 读取脱敏后的公开题目或 DSH 开始事件中的提示词。缺题时在模型调用前报错。私有参考答案不会作为证据传入。

将 `proposer.agent` 的 `evidenceView` 设为 `training-summary` 或 `training`。下面的 TypeScript Policy 片段按运行顺序传入测量引用。首次诊断可省略 comparisons。下一次提案以被分析的候选为父候选，原样传入分析和证据引用。

```ts
import type { PolicyContext } from 'arsi/policy';

declare const ctx: PolicyContext<{
  verifier: 'contract.verifier';
  proposer: 'contract.proposer';
}>;
declare const goal: string;
declare const candidateRef: string, parentRef: string;
declare const currentRun: string, parentRun: string;

const { trainingAnalysis, reportRef } = await ctx.invoke('verifier', {
  goal,
  subject: { candidateRef, measurementRefs: [currentRun] },
  comparisons: {
    parent: { candidateRef: parentRef, measurementRefs: [parentRun] },
  },
  hypothesis: 'The new spreadsheet skill verifies the saved workbook.',
});
const proposal = await ctx.invoke('proposer', {
  parent: candidateRef,
  goal,
  evidenceRefs: trainingAnalysis.evidenceRefs,
  observations: { trainingAnalysis },
});
```

## 理解报告与调用成本

- 每次被分析的运行中，每题调用一次模型，同一请求包含完整公开题目、精简轨迹、最终回复、原始分数、评分项和诊断。缺失分数保持未知。证据预算用于轨迹和反馈摘录，另计题目和请求格式开销。默认对成功和失败的工具返回值各取前 200 个 Unicode 码点，超长标记为 `truncated`。`previewChars` 可设为 1 至 4096。`errors-only` 仅预览错误，`omit` 关闭预览。独立的 `allowEvidenceLookup` 控制逐题按需回查，单次上限为 `maxToolResultBytes` 字节。
- 可选对照组为 `parent`、`baseline`、`leader` 和 `previous`。题目集合、题面、比较键和评分定义须一致。父候选须与记录的血缘一致。按列表顺序配对，单独统计未配对的运行。只有一对时无法判断稳定性。报告提供复测分数与配对差值的均值和范围。
- 所有配对都计算数值变化。默认在通过状态变化或分差绝对值达到阈值时选择模型复核，优先分析退化。模型同时看到两条轨迹和改动路径。设为 `all` 可在相同上限内考虑所有配对，设为 `maxPairs: 0` 可跳过额外复核。工具调用数变化仅反映活动量，不能代表费用。
- 存在多个问题时，再调用一次模型聚类。插件在每类内按 rollout 去重。可按频率 `frequency`、退化次数 `regression` 或关联失分 `impact` 排序。分数在 [0, 1] 内时，关联失分等于受影响样本距满分 1 的差值之和除以全部被分析样本数。问题可以重叠，关联失分不能证明因果关系。报告保留全部分组和前 1–20 项。提案摘要限 8192 字节，优先保留主要退化、改善和排名靠前的问题。可通过 `reportRef` 查看详情。
