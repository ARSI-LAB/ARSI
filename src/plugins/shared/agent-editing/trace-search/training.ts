import { redactText, secretValues } from '../../../../shared/secrets.js';
import { taskAlias } from './evidence.js';
import { projectJson } from '../project.js';
import type {
  JsonObject,
  RuntimeContext,
} from '../../../../contracts/index.js';
import { scalarMetric } from '../../../../shared/call-log.js';
import { object, string } from '../../../../shared/json.js';

type GradeDetails = {
  score: number | null;
  scoreKey: string | null;
  failedCheckIds: string[] | null;
  checksComplete: boolean;
};
export type TaskResult = {
  taskId: string;
  passed: boolean | null;
  comparisonKey: string | null;
  grade: GradeDetails | null;
};
type MeasurementRun = {
  ref: string;
  tasks: TaskResult[];
};
function gradeDetails(
  item: JsonObject,
  feedback: JsonObject,
  comparison: string[] | null,
): GradeDetails {
  const score = object(object(item.metrics ?? {}).score ?? {});
  const numericScore = scalarMetric(item.metrics, 'score') ?? null;
  const checks = Array.isArray(feedback.checks)
    ? feedback.checks.map((check) => object(check))
    : [];
  const checksComplete =
    feedback.checksComplete === true && feedback.truncated !== true;
  return {
    score: numericScore,
    scoreKey:
      comparison &&
      numericScore !== null &&
      typeof score.definitionRef === 'string'
        ? JSON.stringify([
            ...comparison,
            score.definitionRef,
            feedback.primaryReward ?? null,
          ])
        : null,
    failedCheckIds:
      checks.length || checksComplete
        ? [
            ...new Set(
              checks.flatMap((check) =>
                check.status === 'fail' && typeof check.id === 'string'
                  ? [check.id]
                  : [],
              ),
            ),
          ].sort()
        : null,
    checksComplete,
  };
}
type CandidateMeasurement = JsonObject & { ref: string };

export async function readCandidateMeasurements(
  ctx: RuntimeContext,
  candidateRef: string,
  refs: string[],
): Promise<CandidateMeasurement[]> {
  const measurements: CandidateMeasurement[] = [];
  for (const ref of refs) {
    ctx.signal.throwIfAborted();
    const m = await ctx.readMeasurement(ref);
    if (
      m.experimentId !== ctx.experimentId ||
      m.ref !== ref ||
      m.candidateRef !== candidateRef
    )
      throw new Error('Measurement belongs to another candidate: ' + ref);
    measurements.push({ ...m, ref });
  }
  return measurements;
}

export async function readRun(
  ctx: RuntimeContext,
  m: CandidateMeasurement,
  taskIds: string[],
): Promise<MeasurementRun> {
  const { ref } = m;
  const catalog = object(await ctx.artifacts.readJson(string(m.itemsRef)));
  if (!Array.isArray(catalog.items))
    throw new Error('Missing Measurement items');
  const items = new Map<string, JsonObject>();
  const ids = new Set(taskIds);
  for (const row of catalog.items) {
    const item = object(row);
    const id = string(item.id);
    if (!ids.has(id) || items.has(id))
      throw new Error(
        'Measurement contains unexpected or duplicate task IDs: ' + ref,
      );
    items.set(id, item);
  }
  const tasks: TaskResult[] = [];
  for (const taskId of taskIds) {
    const item = items.get(taskId);
    let passed: boolean | null = null;
    let comparisonKey: string | null = null;
    let grade: GradeDetails | null = null;
    if (
      m.status === 'succeeded' &&
      item?.status === 'succeeded' &&
      item.coverage === 'complete' &&
      item.evaluation
    ) {
      const feedback = object(
        await ctx.artifacts.readJson(
          string(object(item.evaluation).artifactRef),
        ),
      );
      if (feedback.itemId === taskId && feedback.scoreStatus === 'valid') {
        const comparison =
          typeof m.comparisonKey === 'string' &&
          typeof item.comparisonKey === 'string'
            ? [m.comparisonKey, item.comparisonKey]
            : null;
        grade = gradeDetails(item, feedback, comparison);
        if (typeof feedback.passed === 'boolean') {
          passed = feedback.passed;
          if (comparison)
            comparisonKey = JSON.stringify([
              ...comparison,
              feedback.passThreshold ?? null,
            ]);
        }
      }
    }
    tasks.push({ taskId, passed, comparisonKey, grade });
  }
  return { ref, tasks };
}
type TaskScore = {
  taskId: string;
  valid: number;
  passCount: number;
  key: string | null;
  continuousScores?: (number | null)[];
  meanScore?: number | null;
};
export function aggregateRuns(
  runs: MeasurementRun[],
  taskIds: string[],
): TaskScore[] {
  return taskIds.map((taskId, index) => {
    const values = runs.map((r) => r.tasks[index]);
    const valid = values.filter((v) => v && v.passed !== null);
    const keys = new Set(valid.map((v) => v.comparisonKey));
    const key =
      valid.length === runs.length && keys.size === 1
        ? (valid[0]?.comparisonKey ?? null)
        : null;
    const continuousScores = values.map((v) => v?.grade?.score ?? null);
    const finiteScores = continuousScores.filter(
      (score): score is number => score !== null && Number.isFinite(score),
    );
    const scoreKeys = new Set(values.map((v) => v?.grade?.scoreKey ?? null));
    const scoreKey =
      finiteScores.length > 0 &&
      finiteScores.length === values.length &&
      scoreKeys.size === 1
        ? (values[0]?.grade?.scoreKey ?? null)
        : null;
    return {
      taskId,
      valid: valid.length,
      passCount: valid.filter((v) => v.passed).length,
      key,
      continuousScores,
      meanScore: scoreKey
        ? finiteScores.reduce(
            (mean, score) => mean + score / finiteScores.length,
            0,
          )
        : null,
    };
  });
}
export type SplitResult = {
  trainRefs: string[];
  scores: TaskScore[];
  trainingRuns: MeasurementRun[];
};

export async function trainingResults(
  ctx: RuntimeContext,
  measurements: CandidateMeasurement[],
  taskIds: string[],
  k: number,
): Promise<SplitResult> {
  const trainRefs = measurements.map((m) => m.ref);
  if (trainRefs.length !== k || new Set(trainRefs).size !== k)
    throw new Error('Expected k distinct training Measurements');
  const trainingRuns = await Promise.all(
    measurements.map((m) => readRun(ctx, m, taskIds)),
  );
  return {
    trainRefs,
    scores: aggregateRuns(trainingRuns, taskIds),
    trainingRuns,
  };
}

function passStatus(
  s: TaskScore,
  k: number,
): 'unknown' | 'stablePass' | 'zeroPass' | 'partialPass' {
  if (!s.key || s.valid !== k) return 'unknown';
  return s.passCount === k
    ? 'stablePass'
    : s.passCount === 0
      ? 'zeroPass'
      : 'partialPass';
}
export type TrainingRow = {
  scoreHistory: (number | null)[];
  lastPassRound: number | null;
  targetedRounds: number;
  consecutiveTargets: number;
};

export function trainingRows(
  frames: TaskScore[][],
  targets: ReadonlySet<string>[],
  k: number,
): TrainingRow[] {
  const round = targets.length;
  if (frames.length !== round + 1) throw new Error('Missing training history');
  return frames[round]!.map(({ taskId }, i) => {
    let lastPassRound: number | null = null;
    let targetedRounds = 0;
    let consecutiveTargets = 0;
    const scoreHistory: (number | null)[] = [];
    for (let n = 0; n < round; n++) {
      const point = frames[n]![i];
      if (point?.taskId !== taskId)
        throw new Error('Training task order mismatch');
      // Preserve the H0-based position even for missing results. A single
      // rollout may have a score without a whole-task verdict.
      scoreHistory.push(
        k === 1
          ? (point.continuousScores?.[0] ?? null)
          : (point.meanScore ?? null),
      );
      if (point.passCount > 0) lastPassRound = n;
      if (targets[n]!.has(taskId)) {
        targetedRounds++;
        consecutiveTargets++;
      } else consecutiveTargets = 0;
    }
    return { scoreHistory, targetedRounds, consecutiveTargets, lastPassRound };
  });
}

// The verdict and the numeric score are independent. Never infer a pass from a
// score, turn missing observations into zero, or pass through grader artifacts.
function feedbackForRound(
  split: SplitResult,
  secrets: string[],
  rows?: TrainingRow[],
) {
  const runs = split.trainingRuns;
  if (!runs?.length || runs.length !== split.trainRefs.length)
    throw new Error('Missing training rollouts');
  const checks: Record<string, (string[] | null)[]> = {};
  const tasks = split.scores.map((task, i) => {
    const id = taskAlias(i);
    const failures: (string[] | null)[] = [];
    const rollouts = runs.map((run, r) => {
      const result = run.tasks[i];
      if (run.ref !== split.trainRefs[r] || result?.taskId !== task.taskId)
        throw new Error('Training rollout or task order mismatch');
      const { passed, grade } = result;
      const ids =
        grade?.failedCheckIds?.map((v) => redactText(v, secrets)) ?? null;
      failures.push(ids);
      return {
        status: passed === null ? 'unknown' : passed ? 'pass' : 'fail',
        score: grade?.score ?? null,
        failedCheckCount: ids?.length ?? null,
        ...(grade?.checksComplete && { checksComplete: true }),
      };
    });
    checks[id] = failures;
    const result =
      rollouts.length === 1
        ? rollouts[0]!
        : {
            status: passStatus(task, runs.length),
            score: task.meanScore ?? null,
            rollouts,
          };
    return { id, ...rows?.[i], ...result };
  });
  return { tasks, checks };
}

export function trainingFiles(
  rows: TrainingRow[],
  round: number,
  splits: SplitResult[],
): Record<string, string> {
  const files: Record<string, string> = {};
  const secrets = secretValues();
  const pageSize = 50;
  for (const [i, split] of splits.entries()) {
    const n = round - splits.length + 1 + i;
    const prefix = 'tools/data/H' + n;
    const { tasks, checks } = feedbackForRound(
      split,
      secrets,
      n === round ? rows : undefined,
    );
    files[prefix + '-checks.json'] = JSON.stringify(checks);
    if (n !== round || tasks.length > pageSize)
      files[prefix + '-training.json'] = JSON.stringify(tasks);
    if (n !== round) continue;
    const k = split.trainRefs.length;
    files['context/training.json'] = projectJson(
      tasks.length <= pageSize
        ? { round, k, tasks }
        : {
            round,
            k,
            total: tasks.length,
            counts: Object.fromEntries(
              [...new Set(tasks.map((t) => t.status))].map((status) => [
                status,
                tasks.filter((t) => t.status === status).length,
              ]),
            ),
            browse: 'node tools/trace.mjs training --offset 0 --limit 50',
          },
    );
  }
  return files;
}
