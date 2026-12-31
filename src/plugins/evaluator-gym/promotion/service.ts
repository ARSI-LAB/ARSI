// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { gymTransport } from '../transport.js';
import { getLogger } from '@logtape/logtape';
import type {
  JsonObject,
  Operation,
  RuntimeContext,
} from '../../../contracts/index.js';
import {
  reportTaskPhase,
  reportTaskProgress,
} from '../../../shared/task-progress.js';
import { expandGymEnvironment } from '../internal/config.js';
import { GymCandidateClient } from '../internal/candidates.js';
import {
  GymPromotionClient,
  type GymPromotionOutcome,
  type GymPromotionReport,
} from './client.js';
import type {
  GymPromotionConfig,
  GymReleaseGate,
  GymReleaseMetric,
} from './schema.js';

const logger = getLogger(['arsi', 'plugin', 'gym']);

interface ResolvedPromotionConfig extends GymPromotionConfig {
  minDelta: number;
  metric: GymReleaseMetric;
  gate: GymReleaseGate;
  alpha: number;
  minDiscordantPairs: number;
  minPower: number;
  familyRegressionBudget: number;
  familyRegressionMinTasks: number;
  overallRegressionBudget: number;
}

interface RoleResult {
  ref: string;
  digest: string;
  outcome: GymPromotionOutcome;
}

type RoleName = 'candidate' | 'incumbent';

type GymPromotionInput = {
  candidateRef: string;
  incumbentRef: string;
};

type GymPromotionOutput = {
  decision: 'promote' | 'keep-incumbent';
  reason: string;
  promotionRef: string;
};

interface Comparison {
  decision: 'promote' | 'keep-incumbent';
  reason: string;
  reasons: string[];
  delta: number | null;
  metric: GymReleaseMetric;
  candidateValue: number | null;
  incumbentValue: number | null;
  paired?: PairedStats;
  regressions?: RegressionAudit;
}

interface PairedStats {
  wins: number;
  losses: number;
  netWins: number;
  pValue: number;
  alpha: number;
  power: number;
  minDiscordantPairs: number;
  minPower: number;
  insufficient_power: boolean;
}

interface FamilyRegression {
  tasks: number;
  wins: number;
  losses: number;
  netRegressions: number;
  budget: number;
  underpowered: boolean;
  exceeded: boolean;
}

interface RegressionAudit {
  overall: {
    candidateValue: number;
    incumbentValue: number;
    regression: number;
    budget: number;
    exceeded: boolean;
  };
  families?: Record<string, FamilyRegression>;
  familyGateSkippedReason?: string;
}

export function resolvePromotionConfig(
  config: GymPromotionConfig,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ResolvedPromotionConfig {
  return {
    ...config,
    baseUrl: expandGymEnvironment(config.baseUrl, 'baseUrl', environment),
    minDelta: config.minDelta ?? 0,
    metric: config.metric ?? 'successRate',
    gate: config.gate ?? 'paired-mcnemar',
    alpha: config.alpha ?? 0.05,
    minDiscordantPairs: config.minDiscordantPairs ?? 5,
    minPower: config.minPower ?? 0.8,
    familyRegressionBudget: config.familyRegressionBudget ?? 0,
    familyRegressionMinTasks: config.familyRegressionMinTasks ?? 5,
    overallRegressionBudget: config.overallRegressionBudget ?? 0,
  };
}

export async function createGymPromotion(
  config: GymPromotionConfig,
  _context: RuntimeContext,
): Promise<Operation<GymPromotionInput, GymPromotionOutput>> {
  const settings = resolvePromotionConfig(config);
  const client = new GymPromotionClient({
    baseUrl: settings.baseUrl,
    ...(settings.poll === undefined ? {} : settings.poll),
  });
  const candidateClient =
    settings.candidateTransport === 'upload'
      ? new GymCandidateClient({ baseUrl: settings.baseUrl })
      : null;

  return {
    async execute(input, context): Promise<GymPromotionOutput> {
      const { candidateRef, incumbentRef } = input;
      context.signal.throwIfAborted();

      if (candidateRef === incumbentRef) {
        const reason =
          'candidate did not advance beyond validation; holdout was not run';
        const promotionRef = await context.artifacts.putJson({
          schemaVersion: 'rsi.gym-release/v1',
          generatedAt: new Date().toISOString(),
          decision: 'keep-incumbent',
          reason,
          reasons: [],
          metric: settings.metric,
          minDelta: settings.minDelta,
          gate: settings.gate,
          alpha: settings.alpha,
          minDiscordantPairs: settings.minDiscordantPairs,
          minPower: settings.minPower,
          familyRegressionBudget: settings.familyRegressionBudget,
          familyRegressionMinTasks: settings.familyRegressionMinTasks,
          overallRegressionBudget: settings.overallRegressionBudget,
          candidate: skippedRole('candidate', candidateRef, settings),
          incumbent: skippedRole('incumbent', incumbentRef, settings),
          comparison: null,
          holdoutSkipped: true,
        });
        return { decision: 'keep-incumbent', reason, promotionRef };
      }
      const candidate = await evaluateRole(
        'candidate',
        candidateRef,
        settings,
        client,
        candidateClient,
        context,
      );
      const candidateIssues = reportIssues(candidate, 'candidate', settings);
      if (candidateIssues.length > 0)
        throw new Error(
          `Gym promotion candidate report is not credible: ${candidateIssues.join('; ')}`,
        );
      const incumbent = await evaluateRole(
        'incumbent',
        incumbentRef,
        settings,
        client,
        candidateClient,
        context,
      );
      const comparison = compare(candidate, incumbent, settings);

      const record = {
        schemaVersion: 'rsi.gym-release/v1',
        generatedAt: new Date().toISOString(),
        decision: comparison.decision,
        reason: comparison.reason,
        reasons: comparison.reasons,
        metric: comparison.metric,
        minDelta: settings.minDelta,
        gate: settings.gate,
        alpha: settings.alpha,
        minDiscordantPairs: settings.minDiscordantPairs,
        minPower: settings.minPower,
        familyRegressionBudget: settings.familyRegressionBudget,
        familyRegressionMinTasks: settings.familyRegressionMinTasks,
        overallRegressionBudget: settings.overallRegressionBudget,
        candidate: summarize(candidate, 'candidate', settings),
        incumbent: summarize(incumbent, 'incumbent', settings),
        comparison:
          comparison.delta === null &&
          comparison.paired === undefined &&
          comparison.regressions === undefined
            ? null
            : {
                metric: comparison.metric,
                candidateValue: comparison.candidateValue,
                incumbentValue: comparison.incumbentValue,
                delta: comparison.delta,
                minDelta: settings.minDelta,
                ...(comparison.paired === undefined
                  ? {}
                  : { paired: comparison.paired }),
                ...(comparison.regressions === undefined
                  ? {}
                  : { regressions: comparison.regressions }),
              },
      };
      const promotionRef = await context.artifacts.putJson(record);

      return {
        decision: comparison.decision,
        reason: comparison.reason,
        promotionRef,
      };
    },
    async dispose(): Promise<void> {},
  };
}

async function evaluateRole(
  role: RoleName,
  ref: string,
  settings: ResolvedPromotionConfig,
  client: GymPromotionClient,
  candidateClient: GymCandidateClient | null,
  context: RuntimeContext,
): Promise<RoleResult> {
  context.signal.throwIfAborted();
  return context.withInstance(ref, 'candidate-tree', async (execution) => {
    context.signal.throwIfAborted();
    await using transfer = await gymTransport(execution, {
      stagingRoot: context.dataDirectory,
    });
    const { directory, candidateDigest: digest } = transfer;
    const candidateStoreRef =
      candidateClient === null
        ? undefined
        : (await candidateClient.upload(directory, digest, context.signal))
            .candidateStoreRef;
    const defaults = settings.promotionDefaults;
    reportTaskProgress(
      logger,
      context.callId,
      `submitting ${role} holdout to gym`,
    );
    const outcome = await client.promote(
      {
        candidateId: ref,
        candidateDigest: digest,
        ...(candidateStoreRef === undefined
          ? { candidateDir: directory }
          : { candidateStoreRef }),
        adapter: defaults.adapter,
        benchmark: defaults.benchmark,
        seed: defaults.seed,
        ...(defaults.datasetVersion === undefined
          ? {}
          : { datasetVersion: defaults.datasetVersion }),
        ...(defaults.budget === undefined ? {} : { budget: defaults.budget }),
      },
      context.signal,
      {
        onAccepted: async ({ promotionId, reused }) => {
          reportTaskPhase(
            logger,
            context,
            `waiting for gym ${role} promotion ${promotionId}`,
          );
          if (!reused) await context.charge('evaluationRuns', 1);
        },
        onPending: (promotionId, state) => {
          reportTaskProgress(
            logger,
            context.callId,
            `waiting for gym ${role} promotion ${promotionId} · ${state}`,
          );
        },
      },
    );
    return { ref, digest, outcome };
  });
}

function reportIssues(
  role: RoleResult,
  label: string,
  settings: ResolvedPromotionConfig,
): string[] {
  const issues: string[] = [];
  if (role.outcome.state !== 'completed')
    issues.push(
      `${label} promotion state is ${role.outcome.state}${
        role.outcome.errorMessage === null
          ? ''
          : `: ${role.outcome.errorMessage}`
      }`,
    );
  const report = role.outcome.report;
  if (report === null) {
    issues.push(`${label} promotion produced no report`);
    return issues;
  }
  if (report.status !== 'completed')
    issues.push(`${label} report status is ${report.status}`);
  if (report.split !== 'holdout')
    issues.push(`${label} report is not a holdout report`);
  if (report.candidateDigest !== role.digest)
    issues.push(
      `${label} report candidate_digest does not match the candidate`,
    );
  if (report.benchmark !== settings.promotionDefaults.benchmark)
    issues.push(`${label} report benchmark does not match the release config`);
  if (report.adapter !== settings.promotionDefaults.adapter)
    issues.push(`${label} report adapter does not match the release config`);
  if (report.tier !== 'full')
    issues.push(`${label} report tier is ${report.tier}, not full`);
  if (
    settings.promotionDefaults.datasetVersion !== undefined &&
    report.datasetVersion !== settings.promotionDefaults.datasetVersion
  )
    issues.push(
      `${label} report dataset_version does not match the release config`,
    );
  if (report.overfitGuardTrusted === false)
    issues.push(`${label} report is untrusted (overfit guard)`);
  for (const warning of report.warnings)
    if (trustWarning(warning))
      issues.push(`${label} report has a trust warning: ${warning}`);
  if (report.rollouts === null || report.rollouts < 0)
    issues.push(`${label} report has an invalid rollout count`);
  if (report.rolloutsFailed === null || report.rolloutsFailed < 0)
    issues.push(`${label} report has an invalid rollouts_failed count`);
  else if (
    report.rollouts !== null &&
    report.rollouts + report.rolloutsFailed <= 0
  )
    issues.push(`${label} report has no attempted rollouts`);
  if (report.passRate === null)
    issues.push(`${label} report has no finite pass_rate`);
  else if (
    !Number.isFinite(report.passRate) ||
    report.passRate < 0 ||
    report.passRate > 1
  )
    issues.push(`${label} report has an invalid pass_rate`);
  if (report.rollouts !== null && report.rollouts > 0) {
    if (
      settings.metric === 'meanReward' &&
      (report.rewardMean === null || !Number.isFinite(report.rewardMean))
    )
      issues.push(`${label} report has no finite reward_mean`);
  }
  for (const [field, value] of [
    ['dataset_version', report.datasetVersion],
    ['manifest_schema_version', report.manifestSchemaVersion],
    ['harness_manifest_digest', report.harnessManifestDigest],
    ['environment_digest', report.environmentDigest],
    ['evaluation_digest', report.evaluationDigest],
    ['experiment_profile_id', report.experimentProfileId],
  ] as const)
    if (value === null) issues.push(`${label} report has no ${field}`);
  return issues;
}

function effectiveMetric(
  report: GymPromotionReport | null,
  metric: GymReleaseMetric,
): number | null {
  if (report === null) return null;
  const successful = report.rollouts;
  const failed = report.rolloutsFailed;
  if (successful === null || failed === null) return null;
  const attempted = report.rolloutsAttempted ?? successful + failed;
  if (attempted <= 0) return null;
  if (successful === 0) return 0;
  const componentName = metric.startsWith('reward.')
    ? metric.slice('reward.'.length)
    : null;
  const componentValues =
    componentName !== null && report.taskComponents !== null
      ? Object.values(report.taskComponents)
          .map((components) => components[componentName])
          .filter(
            (value): value is number =>
              typeof value === 'number' && Number.isFinite(value),
          )
      : [];
  const value =
    metric === 'successRate'
      ? report.passRate
      : metric === 'meanReward'
        ? report.rewardMean
        : componentName !== null
          ? (report.componentMeans?.[componentName] ??
            (componentValues.length > 0
              ? componentValues.reduce((sum, item) => sum + item, 0) /
                componentValues.length
              : null))
          : null;
  if (value === null) return null;
  if (report.rolloutsAttempted !== null) return value;
  return (value * successful) / attempted;
}

function metricLabel(metric: GymReleaseMetric): string {
  if (metric === 'successRate') return 'effective holdout pass rate';
  if (metric === 'meanReward') return 'effective holdout mean reward';
  return `effective holdout ${metric}`;
}

function taskOutcomesForMetric(
  report: GymPromotionReport,
  metric: GymReleaseMetric,
): Record<string, number> | null {
  if (!metric.startsWith('reward.')) return report.taskOutcomes;
  const name = metric.slice('reward.'.length);
  if (report.taskComponents === null) return null;
  const outcomes: Record<string, number> = {};
  for (const [taskId, components] of Object.entries(report.taskComponents)) {
    const value = components[name];
    if (typeof value === 'number' && Number.isFinite(value))
      outcomes[taskId] = value;
  }
  return Object.keys(outcomes).length > 0 ? outcomes : null;
}

function trustWarning(warning: string): boolean {
  return (
    /^split_eval_soft_limit_exceeded\b/i.test(warning) ||
    /\btrusted\s*=\s*false\b/i.test(warning)
  );
}

function compare(
  candidate: RoleResult,
  incumbent: RoleResult,
  settings: ResolvedPromotionConfig,
): Comparison {
  const candidateReport = candidate.outcome.report;
  const candidateValue = effectiveMetric(candidateReport, settings.metric);
  const incumbentReport = incumbent.outcome.report;
  const incumbentValue = effectiveMetric(incumbentReport, settings.metric);
  const issues = reportIssues(incumbent, 'incumbent', settings);
  if (candidateReport !== null && incumbentReport !== null)
    issues.push(...identityMismatches(candidateReport, incumbentReport));
  const selectedMetricLabel = metricLabel(settings.metric);
  if (
    candidateValue === null ||
    incumbentValue === null ||
    !Number.isFinite(candidateValue) ||
    !Number.isFinite(incumbentValue)
  )
    throw new Error(
      [
        ...issues,
        `holdout reports do not provide a comparable ${selectedMetricLabel}`,
      ].join('; '),
    );
  if (issues.length > 0)
    throw new Error(
      `Gym promotion incumbent report is not credible: ${issues.join('; ')}`,
    );

  const delta = candidateValue - incumbentValue;
  const gateMetric =
    settings.metric === 'meanReward' ? 'successRate' : settings.metric;
  const gateLabel = metricLabel(gateMetric);
  const gateDescription =
    gateMetric === 'successRate' ? 'binary pass rate' : gateLabel;
  const candidatePassRate = effectiveMetric(candidateReport, gateMetric);
  const incumbentPassRate = effectiveMetric(incumbentReport, gateMetric);
  if (
    candidatePassRate === null ||
    incumbentPassRate === null ||
    !Number.isFinite(candidatePassRate) ||
    !Number.isFinite(incumbentPassRate)
  )
    throw new Error(
      `holdout reports do not provide comparable ${gateLabel} required by the release gate`,
    );
  const regressions = regressionAudit(
    candidateReport!,
    incumbentReport!,
    candidateValue,
    incumbentValue,
    settings,
  );
  if (candidatePassRate <= incumbentPassRate) {
    const paired = pairedMcnemarGate(
      candidateReport!,
      incumbentReport!,
      settings.alpha,
      settings.minDiscordantPairs,
      settings.minPower,
      settings.metric,
    );
    return {
      decision: 'keep-incumbent',
      reason: `candidate ${gateDescription} does not strictly exceed the incumbent; dense scores cannot bypass the release gate`,
      reasons: [],
      delta,
      metric: settings.metric,
      candidateValue,
      incumbentValue,
      regressions,
      ...(paired.stats === null ? {} : { paired: paired.stats }),
    };
  }

  if (regressions.overall.exceeded)
    return {
      decision: 'keep-incumbent',
      reason: `candidate exceeds the overall regression budget (${regressions.overall.regression.toFixed(4)} > ${regressions.overall.budget}); keep the incumbent`,
      reasons: [],
      delta,
      metric: settings.metric,
      candidateValue,
      incumbentValue,
      regressions,
    };
  const familyRegressions = regressions.families
    ? Object.entries(regressions.families).filter(
        ([, family]) => family.exceeded,
      )
    : [];
  if (familyRegressions.length > 0)
    return {
      decision: 'keep-incumbent',
      reason: `candidate exceeds the task-family regression budget for ${familyRegressions
        .map(
          ([name, family]) =>
            `${name} (${family.wins} wins, ${family.losses} losses, net ${family.netRegressions} > ${family.budget})`,
        )
        .join(', ')}; keep the incumbent`,
      reasons: [],
      delta,
      metric: settings.metric,
      candidateValue,
      incumbentValue,
      regressions,
    };

  const paired = pairedMcnemarGate(
    candidateReport!,
    incumbentReport!,
    settings.alpha,
    settings.minDiscordantPairs,
    settings.minPower,
    settings.metric,
  );
  return {
    decision: paired.decision,
    reason: paired.reason,
    reasons: paired.decision === 'promote' ? [] : [paired.reason],
    delta,
    metric: settings.metric,
    candidateValue,
    incumbentValue,
    regressions,
    ...(paired.stats === null ? {} : { paired: paired.stats }),
  };
}

interface PairedGateResult {
  decision: 'promote' | 'keep-incumbent';
  reason: string;
  stats: PairedStats | null;
}

function regressionAudit(
  candidate: GymPromotionReport,
  incumbent: GymPromotionReport,
  candidateValue: number,
  incumbentValue: number,
  settings: ResolvedPromotionConfig,
): RegressionAudit {
  const regression = incumbentValue - candidateValue;
  const audit: RegressionAudit = {
    overall: {
      candidateValue,
      incumbentValue,
      regression,
      budget: settings.overallRegressionBudget,
      exceeded: regression - settings.overallRegressionBudget > 1e-12,
    },
  };
  const candidateFamilies = candidate.taskFamilies;
  const incumbentFamilies = incumbent.taskFamilies;
  if (candidateFamilies === null || incumbentFamilies === null) {
    audit.familyGateSkippedReason =
      'task_families are unavailable in one or both holdout reports';
    return audit;
  }
  const candidateOutcomes = taskOutcomesForMetric(candidate, settings.metric);
  const incumbentOutcomes = taskOutcomesForMetric(incumbent, settings.metric);
  if (candidateOutcomes === null || incumbentOutcomes === null) {
    audit.familyGateSkippedReason =
      'paired task outcomes are unavailable for task-family regression checks';
    return audit;
  }
  const keys = Object.keys(candidateOutcomes).sort();
  if (
    keys.length === 0 ||
    keys.length !== Object.keys(incumbentOutcomes).length ||
    keys.some((key) => incumbentOutcomes[key] === undefined)
  ) {
    audit.familyGateSkippedReason =
      'task_families cannot be compared because the paired task outcome keys differ';
    return audit;
  }
  const families: Record<string, FamilyRegression> = {};
  for (const task of keys) {
    const candidateFamily = candidateFamilies[task];
    const incumbentFamily = incumbentFamilies[task];
    if (!candidateFamily || !incumbentFamily) {
      audit.familyGateSkippedReason = `task_families metadata is missing for ${task}`;
      return audit;
    }
    if (candidateFamily !== incumbentFamily) {
      audit.familyGateSkippedReason = `task_families metadata differs for ${task}`;
      return audit;
    }
    const family = (families[candidateFamily] ??= {
      tasks: 0,
      wins: 0,
      losses: 0,
      netRegressions: 0,
      budget: settings.familyRegressionBudget,
      underpowered: false,
      exceeded: false,
    });
    family.tasks += 1;
    const candidatePassed = candidateOutcomes[task]! >= 1;
    const incumbentPassed = incumbentOutcomes[task]! >= 1;
    if (candidatePassed && !incumbentPassed) family.wins += 1;
    if (!candidatePassed && incumbentPassed) family.losses += 1;
  }
  for (const family of Object.values(families)) {
    family.netRegressions = family.losses - family.wins;
    family.underpowered = family.tasks < settings.familyRegressionMinTasks;
    family.exceeded =
      !family.underpowered && family.netRegressions > family.budget;
  }
  audit.families = families;
  return audit;
}

/** One-sided exact McNemar on discordant task pairs; noise-sized mean deltas
 * must not promote on a small holdout. Pass means reward >= 1.0. */
function pairedMcnemarGate(
  candidate: GymPromotionReport,
  incumbent: GymPromotionReport,
  alpha: number,
  minDiscordantPairs: number,
  minPower: number,
  metric: GymReleaseMetric,
): PairedGateResult {
  const candidateOutcomes = taskOutcomesForMetric(candidate, metric);
  const incumbentOutcomes = taskOutcomesForMetric(incumbent, metric);
  if (candidateOutcomes === null || incumbentOutcomes === null) {
    const missing =
      candidateOutcomes === null && incumbentOutcomes === null
        ? 'candidate and incumbent holdout reports have'
        : candidateOutcomes === null
          ? 'candidate holdout report has'
          : 'incumbent holdout report has';
    throw new Error(
      `paired gate requires per-task outcomes; ${missing} no task outcomes`,
    );
  }
  const candidateKeys = Object.keys(candidateOutcomes).sort();
  const incumbentKeys = Object.keys(incumbentOutcomes).sort();
  if (
    candidateKeys.length === 0 ||
    candidateKeys.length !== incumbentKeys.length ||
    candidateKeys.some((key, index) => key !== incumbentKeys[index])
  )
    throw new Error(
      'paired gate requires identical non-empty task outcomes key sets in both holdout reports',
    );
  let wins = 0;
  let losses = 0;
  for (const key of candidateKeys) {
    const candidatePass = candidateOutcomes[key]! >= 1;
    const incumbentPass = incumbentOutcomes[key]! >= 1;
    if (candidatePass && !incumbentPass) wins += 1;
    else if (!candidatePass && incumbentPass) losses += 1;
  }
  const n = wins + losses;
  const stats = pairedStats(wins, losses, alpha, minDiscordantPairs, minPower);
  if (n === 0)
    return {
      decision: 'keep-incumbent',
      reason: 'paired task outcomes are identical; keep the incumbent',
      stats,
    };
  if (wins <= losses)
    return {
      decision: 'keep-incumbent',
      reason: `paired gate requires candidate wins to exceed losses (wins=${wins}, losses=${losses}); keep the incumbent`,
      stats,
    };
  if (stats.insufficient_power) {
    const limits: string[] = [];
    if (n < minDiscordantPairs)
      limits.push(
        `discordant pairs ${n} < minDiscordantPairs=${minDiscordantPairs}`,
      );
    if (stats.power < minPower)
      limits.push(`power ${stats.power.toFixed(4)} < minPower=${minPower}`);
    return {
      decision: 'keep-incumbent',
      reason: `paired gate has insufficient statistical power (${limits.join('; ')}); keep the incumbent`,
      stats,
    };
  }
  if (stats.pValue < alpha)
    return {
      decision: 'promote',
      reason: `candidate beats incumbent with paired significance (McNemar p=${stats.pValue.toFixed(4)} < alpha=${alpha})`,
      stats,
    };
  return {
    decision: 'keep-incumbent',
    reason: `paired improvement is not significant (McNemar p=${stats.pValue.toFixed(4)} >= alpha=${alpha}); keep the incumbent`,
    stats,
  };
}

function pairedStats(
  wins: number,
  losses: number,
  alpha: number,
  minDiscordantPairs: number,
  minPower: number,
): PairedStats {
  const n = wins + losses;
  const pValue = n === 0 ? 1 : binomialTailProbability(n, wins, 0.5);
  const critical = rejectionThreshold(n, alpha);
  const observedEffect = n === 0 ? 0.5 : wins / n;
  const power =
    critical > n ? 0 : binomialTailProbability(n, critical, observedEffect);
  return {
    wins,
    losses,
    netWins: wins - losses,
    pValue,
    alpha,
    power,
    minDiscordantPairs,
    minPower,
    insufficient_power: n < minDiscordantPairs || power < minPower,
  };
}

function rejectionThreshold(n: number, alpha: number): number {
  for (let k = 0; k <= n; k += 1) {
    if (binomialTailProbability(n, k, 0.5) < alpha) return k;
  }
  return n + 1;
}

function binomialTailProbability(n: number, k: number, p: number): number {
  if (k <= 0) return 1;
  if (k > n) return 0;
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  let term = Math.pow(1 - p, n);
  let tail = 0;
  for (let index = 0; index <= n; index += 1) {
    if (index >= k) tail += term;
    term *= ((n - index) / (index + 1)) * (p / (1 - p));
  }
  return Math.min(1, Math.max(0, tail));
}

function identityMismatches(
  candidate: GymPromotionReport,
  incumbent: GymPromotionReport,
): string[] {
  const issues: string[] = [];
  for (const [field, left, right] of [
    ['benchmark', candidate.benchmark, incumbent.benchmark],
    ['dataset_version', candidate.datasetVersion, incumbent.datasetVersion],
    ['tier', candidate.tier, incumbent.tier],
    // seed is recorded evidence, not experiment identity: Gym deliberately
    // excludes it from the holdout one-shot key. Successful rollout count also
    // varies with infrastructure failures and is normalized by effectiveMetric.
    [
      'manifest_schema_version',
      candidate.manifestSchemaVersion,
      incumbent.manifestSchemaVersion,
    ],
    [
      'harness_manifest_digest',
      candidate.harnessManifestDigest,
      incumbent.harnessManifestDigest,
    ],
    [
      'environment_digest',
      candidate.environmentDigest,
      incumbent.environmentDigest,
    ],
    [
      'evaluation_digest',
      candidate.evaluationDigest,
      incumbent.evaluationDigest,
    ],
    [
      'experiment_profile_id',
      candidate.experimentProfileId,
      incumbent.experimentProfileId,
    ],
  ] as const) {
    if (left === null || right === null)
      issues.push(`holdout reports have no ${field}`);
    else if (left !== right)
      issues.push(`candidate and incumbent holdout ${field} differ`);
  }
  return issues;
}

function summarize(
  role: RoleResult,
  label: string,
  settings: ResolvedPromotionConfig,
): JsonObject {
  const report = role.outcome.report;
  return {
    role: label,
    candidateRef: role.ref,
    candidateDigest: role.digest,
    promotionId: role.outcome.promotionId,
    promotionState: role.outcome.state,
    reused: role.outcome.reused,
    report:
      report === null
        ? null
        : {
            evalId: report.evalId,
            status: report.status,
            split: report.split,
            tier: report.tier,
            seed: report.seed,
            benchmark: report.benchmark,
            adapter: report.adapter,
            rewardMean: report.rewardMean,
            passRate: report.passRate,
            rollouts: report.rollouts,
            rolloutsFailed: report.rolloutsFailed,
            rolloutsAttempted: report.rolloutsAttempted,
            overfitGuardTrusted: report.overfitGuardTrusted,
            warnings: [...report.warnings],
            manifestSchemaVersion: report.manifestSchemaVersion,
            harnessManifestDigest: report.harnessManifestDigest,
            environmentDigest: report.environmentDigest,
            evaluationDigest: report.evaluationDigest,
            experimentProfileId: report.experimentProfileId,
            datasetVersion: report.datasetVersion,
            taskFamilies: report.taskFamilies,
            generatedAt: report.generatedAt,
          },
    errorCode: role.outcome.errorCode,
    errorMessage: role.outcome.errorMessage,
    metric: settings.metric,
    minDelta: settings.minDelta,
    familyRegressionBudget: settings.familyRegressionBudget,
    familyRegressionMinTasks: settings.familyRegressionMinTasks,
    overallRegressionBudget: settings.overallRegressionBudget,
  };
}

function skippedRole(
  role: RoleName,
  ref: string,
  settings: ResolvedPromotionConfig,
): JsonObject {
  return {
    role,
    candidateRef: ref,
    candidateDigest: null,
    promotionId: null,
    promotionState: 'skipped',
    reused: false,
    report: null,
    errorCode: null,
    errorMessage: null,
    metric: settings.metric,
    minDelta: settings.minDelta,
    familyRegressionBudget: settings.familyRegressionBudget,
    familyRegressionMinTasks: settings.familyRegressionMinTasks,
    overallRegressionBudget: settings.overallRegressionBudget,
  };
}
