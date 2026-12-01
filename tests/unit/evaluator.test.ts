import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { parseMetricRecords } from '../../web/api/observation-client.js';
import {
  scoreGroups,
  scorePoints,
} from '../../web/features/experiments/charts/metric-data.js';
import test from 'node:test';
import { managerFixture } from '../helpers/manager-fixture.js';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { normalizeEvaluation as normalizeAgentbench } from '../../src/plugins/evaluator-agentbench/measurement.js';
import { normalizeEvaluation as normalizeInferencebench } from '../../src/plugins/evaluator-inferencebench/measurement.js';
import { meanReward } from '../../src/plugins/evaluator-agentbench/metrics.js';
import { object, string } from '../../src/shared/json.js';
import { agentbenchDefinition } from '../../src/plugins/evaluator-agentbench/index.js';
import { inferencebenchDefinition } from '../../src/plugins/evaluator-inferencebench/index.js';
import { createAgentbench } from '../../src/plugins/evaluator-agentbench/service.js';
import { createInferencebench } from '../../src/plugins/evaluator-inferencebench/service.js';
import type { AgentbenchConfig } from '../../src/plugins/evaluator-agentbench/schema.js';
import type { EvaluatorConfig } from '../../src/plugins/evaluator-inferencebench/schema.js';
import type { EvaluatorRunner } from '../../src/plugins/shared/evaluator-adapter/sdk.js';
import {
  RuntimeContext,
  type JsonObject,
  type JsonValue,
  type OperationDefinition,
} from '../../src/contracts/index.js';
type EvaluatorKind = 'agentbench' | 'inferencebench';
const SNAPSHOT_DIGEST = 'a'.repeat(64);
function evaluatorWithRunner(
  kind: EvaluatorKind,
  runner: EvaluatorRunner,
): OperationDefinition {
  if (kind === 'inferencebench')
    return {
      ...inferencebenchDefinition,
      create: (config: EvaluatorConfig, services) =>
        createInferencebench(config, services, runner),
    };
  return {
    ...agentbenchDefinition,
    create: (config: AgentbenchConfig, services) =>
      createAgentbench(config, services, runner),
  };
}
function context(directory: string): RuntimeContext {
  return new RuntimeContext().extend({
    directory,
    experimentId: 'exp',
    callId: 'call',
    bindingId: 'evaluator',
    idempotencyKey: 'call',
    signal: new AbortController().signal,
    cleanup: new AbortController().signal,
  });
}
function harness(directory: string): {
  services: RuntimeContext;
  stored: Map<string, unknown>;
  measurements: JsonObject[];
} {
  const stored = new Map<string, unknown>();
  const measurements: JsonObject[] = [];
  const services: RuntimeContext = new RuntimeContext().extend({
    rootDirectory: directory,
    dataDirectory: directory,
    artifacts: {
      putJson: async (v) => {
        const ref = `artifact:${stored.size}`;
        stored.set(ref, v);
        return ref;
      },
      readJson: async (ref) => {
        const v = stored.get(ref);
        return JSON.parse(JSON.stringify(v));
      },
      capture: async () => 'artifact:tree',
      materialize: async () => {},
    },
    facts: {
      read: async () => ({}),
      write: async () => {},
      list: async () => [],
    },
    workspaces: {
      create: async () => ({ ref: 'ws', directory, parentCandidateRef: null }),
      read: async () => ({ ref: 'ws', directory, parentCandidateRef: null }),
      release: async () => {},
    },
    readCandidate: async () => ({
      ref: 'candidate:a',
      artifactRef: 'artifact:a',
      parentRef: null,
      experimentId: 'exp',
    }),
    recordCandidate: async () => 'candidate:a',
    recordMeasurement: async (m) => {
      measurements.push(m);
      return 'measurement:one';
    },
    readMeasurement: async () => ({}),
    application: async () => ({}),
    applicationMetadata: async () => ({}),
    invokeAgent: async () => ({}),
    readEvidence: async () => [],
    invoke: async () => ({}),
    charge: async () => {},
    withInstance: async (_candidate, _capability, use) =>
      use({
        kind: 'agentbundle',
        directory: join(directory, 'bundle'),
        bundleDigest: 'sha256:bundle',
        artifactDigest: 'artifact:a',
      }),
  });
  return { services, stored, measurements };
}
function snapshot(kind = 'quality'): JsonObject {
  return {
    digest: SNAPSHOT_DIGEST,
    run: {
      runId: 'native',
      evaluationKind: kind,
      status: 'completed',
      taskIds: ['task/a'],
      source: { source: 'fixture', revision: 'rev', files: [], metadata: {} },
      identity: {
        evaluator: { name: 'test', version: '1' },
        runtime: { node: '24', platform: 'linux', arch: 'x64' },
      },
      solverProvenance: {
        harness: 'dsh',
        harnessVersion: '1',
        cliVersion: '1',
      },
      pluginVersions: {},
      startedAt: '2026-10-25T00:00:00.000Z',
      finishedAt: '2026-10-25T00:00:01.000Z',
    },
    records: [
      {
        key: { runId: 'native', taskId: 'task/a', attemptId: 'attempt1' },
        executionStatus: 'completed',
        scoreStatus: kind === 'quality' ? 'valid' : 'not-applicable',
        cleanupStatus: 'cleaned',
        solve: {
          finalText: 'answer',
          usage: { inputTokens: null, outputTokens: null, totalTokens: null },
        },
        verdict: { passed: false, details: {} },
        errors: [],
        collection: { trajectory: 'missing', artifacts: 'not-produced' },
      },
    ],
    pendingTaskIds: [],
  };
}
for (const kind of ['agentbench', 'inferencebench'] as const) {
  test(`${kind} maps SDK execution outcomes independently of answer correctness`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rsi-item-status-'));
    try {
      const { services, stored, measurements } = harness(directory);
      const snap = snapshot(kind === 'agentbench' ? 'quality' : 'performance');
      assert.ok(Array.isArray(snap.records));
      const original = object(snap.records[0]);
      const outcomes = [
        ['completed', 'succeeded'],
        ['agent_timeout', 'failed'],
        ['failed', 'failed'],
        ['cancelled', 'cancelled'],
        ['unrecognized', 'unknown'],
        [null, 'unknown'],
      ] as const;
      snap.records = outcomes.map(([executionStatus], index) => {
        const record = structuredClone(original);
        record.key = {
          runId: 'native',
          taskId: `task/${index}`,
          attemptId: `attempt${index}`,
        };
        if (executionStatus === null) delete record.executionStatus;
        else record.executionStatus = executionStatus;
        record.scoreStatus =
          kind === 'inferencebench'
            ? 'not-applicable'
            : executionStatus === 'completed' ||
                executionStatus === 'agent_timeout'
              ? 'valid'
              : 'invalid';
        record.verdict =
          executionStatus === 'completed'
            ? kind === 'agentbench'
              ? { passed: false, score: 0.847, details: {} }
              : { passed: null, details: {} }
            : null;
        return record;
      });
      const taskIds = outcomes.map((_, index) => `task/${index}`);
      object(snap.run).taskIds = taskIds;
      const normalize =
        kind === 'agentbench' ? normalizeAgentbench : normalizeInferencebench;
      const call = context(directory).extend(services);
      const native = {
        services: { default: { model: 'fixture', base_url: 'http://model' } },
        benchmark: {
          name: kind === 'agentbench' ? 'workbuddy' : 'agentx',
          solver: {
            name: kind === 'agentbench' ? 'agentbundle' : 'agentx-replay',
          },
        },
      };
      await normalize(
        native,
        { candidateRef: 'candidate:a', taskIds },
        {},
        { kind: 'local', exitCode: 0, snapshot: snap },
        call,
      );
      const measurement = measurements[0]!;
      assert.deepEqual(measurement.evaluator, {
        pluginId: `evaluator.${kind}`,
      });
      if (kind === 'inferencebench') {
        assert.ok(Array.isArray(measurement.extensions));
        const summary = object(measurement.extensions[0]);
        assert.equal(summary.schemaId, 'measurement.environment-summary/v1');
        const environment = object(stored.get(string(summary.artifactRef)));
        assert.equal(environment.benchmark, 'agentx');
        assert.equal(environment.resourcesVerified, false);
        assert.equal(environment.software, null);
      }
      const list = object(stored.get(string(measurement.itemsRef)));
      assert.ok(Array.isArray(list.items));
      const items = list.items.map((item) => object(item));
      assert.deepEqual(
        items.map((item) => item.status),
        outcomes.map(([, expected]) => expected),
      );
      assert.equal(measurement.status, 'succeeded');
      for (const [index, item] of items.entries()) {
        const details = object(
          stored.get(string(object(item.details).artifactRef)),
        );
        const selected = object(details.selected);
        assert.equal(selected.status, outcomes[index]![0] ?? 'unknown');
        assert.equal(selected.executionStatus, outcomes[index]![0]);
      }
      if (kind === 'agentbench') {
        const first = items[0]!;
        assert.deepEqual(object(object(first.metrics).score).value, {
          kind: 'scalar',
          value: 0.847,
        });
        const feedback = object(
          stored.get(string(object(first.evaluation).artifactRef)),
        );
        assert.equal(feedback.passed, false);
        assert.equal(feedback.scoreStatus, 'valid');
      }

      const cancellation = new AbortController();
      cancellation.abort();
      call.signal = cancellation.signal;
      await normalize(
        native,
        { candidateRef: 'candidate:a', taskIds },
        {},
        { kind: 'local', exitCode: 0, snapshot: snap },
        call,
      );
      const cancelled = measurements[1]!;
      const cancelledList = object(stored.get(string(cancelled.itemsRef)));
      assert.ok(Array.isArray(cancelledList.items));
      assert.ok(
        cancelledList.items.every(
          (item) => object(item).status === 'cancelled',
        ),
      );
      assert.equal(cancelled.status, 'cancelled');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('agentbench retains finalized verifier timeouts as failed measurement data', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-verifier-timeout-'));
  try {
    const { services, measurements, stored } = harness(directory);
    const call = context(directory).extend(services);
    const snap = snapshot();
    object(snap.run).status = 'error';
    Object.assign(object((snap.records as JsonValue[])[0]), {
      executionStatus: 'failed',
      scoreStatus: 'invalid',
      cleanupStatus: 'cleaned',
      verdict: null,
      errors: [
        {
          phase: 'verify',
          code: 'VERIFY_TIMEOUT',
          category: 'verifier',
          scope: 'attempt',
          retryable: false,
          action: 'finalize',
        },
      ],
    });
    let evaluations = 0;
    let acquisitions = 0;
    const charges: string[] = [];
    call.charge = async (metric) => {
      charges.push(metric);
    };
    call.withInstance = async (_candidate, _capability, use) => {
      acquisitions++;
      return use({
        kind: 'agentbundle',
        directory: join(directory, 'bundle'),
        bundleDigest: 'sha256:bundle',
        artifactDigest: 'artifact:a',
      });
    };
    const op = await createAgentbench(
      {
        services: { default: { model: 'fixture', base_url: 'http://model' } },
        benchmark: { name: 'workbuddy' },
      },
      services,
      async () => {
        evaluations++;
        return {
          kind: 'local',
          exitCode: 1,
          snapshot: snap,
          runDirectory: directory,
        };
      },
    );
    const input = { candidateRef: 'candidate:a', taskIds: ['task/a'] };
    assert.deepEqual(await op.execute(input, call), {
      measurementRef: 'measurement:one',
    });
    const measurement: JsonObject = {
      ...measurements[0]!,
      ref: 'measurement:one',
    };
    assert.equal(measurement.status, 'failed');
    assert.equal(
      object(object(measurement.metrics).score).status,
      'unavailable',
    );
    assert.equal(object(object(measurement.metrics).score).value, null);
    assert.equal(evaluations, 1);
    assert.equal(acquisitions, 1);
    assert.deepEqual(charges, ['evaluationRuns']);
    assert.equal(measurements.length, 1);
    assert.equal(measurement.status, 'failed');
    assert.ok(stored.size > 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('agentbench repeats preparation through the Runtime instance lifecycle', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-preparation-retry-'));
  try {
    const { services, measurements } = harness(directory);
    const call = context(directory).extend(services);
    const failed = snapshot();
    Object.assign(object(failed.run), {
      status: 'error',
      failure: {
        code: 'ENV_PREPARATION_FAILED',
        phase: 'prepare',
        category: 'infrastructure',
        action: 'finalize',
      },
    });
    failed.records = [];
    failed.pendingTaskIds = ['task/a'];
    let runs = 0;
    const charges: string[] = [];
    call.charge = async (metric) => {
      charges.push(metric);
    };
    const op = await createAgentbench(
      {
        services: { default: { model: 'fixture', base_url: 'http://model' } },
        benchmark: { name: 'workbuddy' },
      },
      services,
      async () => {
        if (++runs === 1)
          throw Object.assign(new Error('Docker connection EOF'), {
            name: 'EvaluatorRunError',
            phase: 'enumerate',
            result: { kind: 'local', exitCode: 1, snapshot: failed },
          });
        return { kind: 'local', exitCode: 0, snapshot: snapshot() };
      },
    );
    const input = { candidateRef: 'candidate:a', taskIds: ['task/a'] };
    await assert.rejects(op.execute(input, call), /Docker connection EOF/);
    let acquisitions = 0;
    call.withInstance = async (_candidate, _capability, use) => {
      acquisitions++;
      return use({
        directory: join(directory, 'fresh-bundle'),
        bundleDigest: 'sha256:bundle',
        artifactDigest: 'artifact:a',
      });
    };
    await op.execute(input, call);
    assert.equal(acquisitions, 1);
    assert.deepEqual(charges, ['evaluationRuns', 'evaluationRuns']);
    assert.equal(runs, 2);
    assert.equal(measurements.length, 2);
    assert.equal(measurements[0]!.status, 'failed');
    assert.equal(measurements[1]!.status, 'succeeded');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('native meanReward is unavailable for missing, nonfinite, or unsourced values', async () => {
  const { services } = harness('/unused');
  const unavailable: (JsonObject | null)[] = [
    null,
    {},
    { meanReward: null },
    { meanReward: '0.625' },
    { meanReward: NaN },
    { meanReward: Infinity },
    { meanReward: -Infinity },
  ];
  for (const summary of unavailable) {
    const metric = await meanReward(
      services.artifacts,
      summary,
      'artifact:metrics',
    );
    assert.equal(metric.status, 'unavailable');
    assert.equal(metric.value, null);
    assert.equal(typeof metric.reason, 'string');
  }
  const unsourced = await meanReward(
    services.artifacts,
    { meanReward: 0.625 },
    null,
  );
  assert.equal(unsourced.status, 'unavailable');
  assert.equal(unsourced.value, null);
  for (const value of [0, -0.25, 1.5]) {
    const metric = await meanReward(
      services.artifacts,
      { meanReward: value },
      'artifact:metrics',
    );
    assert.equal(metric.status, 'available');
    assert.deepEqual(metric.value, { kind: 'scalar', value });
  }
});
test('quality comparisons ignore CPU placement only for known capacity and preserve native provenance', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-cpu-comparison-'));
  try {
    const { services, stored, measurements } = harness(directory);
    async function evaluate(
      kind: EvaluatorKind,
      effective: JsonObject,
      requested: JsonObject = { cpus: 2, memory: '4096m' },
      baseImage: JsonObject = {
        id: 'sha256:fixed',
        reference: 'fixture:fixed',
      },
    ): Promise<JsonObject> {
      const snap = snapshot(kind === 'agentbench' ? 'quality' : 'performance');
      const records = snap.records as JsonObject[];
      records[0]!.environments = {
        solve: {
          kind: 'docker',
          platform: 'linux/amd64',
          baseImage,
          runtimes: [{ name: 'node', version: '24' }],
          resources: { requested, effective },
        },
        verify: null,
      };
      const call = context(directory);
      call.callId = `cpu-${measurements.length}`;
      await (
        kind === 'agentbench' ? normalizeAgentbench : normalizeInferencebench
      )(
        {
          services: { default: { model: 'fixture', base_url: 'http://model' } },
          benchmark: {
            name: kind === 'agentbench' ? 'workbuddy' : 'agentx',
            solver: {
              name: kind === 'agentbench' ? 'agentbundle' : 'agentx-replay',
            },
          },
        },
        { candidateRef: 'candidate:a', taskIds: ['task/a'] },
        { resources: { verified: true } },
        { kind: 'local', exitCode: 0, snapshot: snap },
        call.extend(services),
      );
      const result = measurements.at(-1)!;
      const provenance = stored.get(
        (result.provenance as JsonObject).artifactRef as string,
      ) as JsonObject;
      const native = stored.get(
        (provenance.nativeResult as JsonObject).resultRef as string,
      ) as JsonObject;
      assert.deepEqual(
        native.snapshot,
        snap,
        'native provenance retains the actual CPU placement',
      );
      assert.equal(result.status, 'succeeded');
      assert.equal(result.coverage, 'complete');
      assert.equal(typeof result.comparisonKey, 'string');
      return result;
    }
    const resources: JsonObject = {
      cpus: 2,
      availableCpus: 2,
      cpusetCpus: '0,1',
      memoryBytes: 4294967296,
    };
    const before = await evaluate('agentbench', resources);
    const moved = await evaluate('agentbench', {
      ...resources,
      cpusetCpus: '8,9',
    });
    assert.equal(
      before.comparisonKey,
      moved.comparisonKey,
      'equal quality capacity remains comparable after CPU placement changes',
    );
    for (const changed of [
      { ...resources, availableCpus: 1 },
      { ...resources, cpus: 1 },
      { ...resources, memoryBytes: 2147483648 },
    ]) {
      assert.notEqual(
        before.comparisonKey,
        (await evaluate('agentbench', changed)).comparisonKey,
      );
    }
    assert.notEqual(
      before.comparisonKey,
      (await evaluate('agentbench', resources, { cpus: 3, memory: '4096m' }))
        .comparisonKey,
    );
    assert.notEqual(
      before.comparisonKey,
      (
        await evaluate('agentbench', resources, undefined, {
          id: 'sha256:other',
          reference: 'fixture:fixed',
        })
      ).comparisonKey,
    );
    for (const availableCpus of [undefined, null, 0, -1, 1.5, '2']) {
      const unknown = { ...resources };
      delete unknown.availableCpus;
      if (availableCpus !== undefined) unknown.availableCpus = availableCpus;
      assert.notEqual(
        (await evaluate('agentbench', unknown)).comparisonKey,
        (await evaluate('agentbench', { ...unknown, cpusetCpus: '8,9' }))
          .comparisonKey,
        'unknown CPU capacity retains placement differences',
      );
    }
    assert.notEqual(
      (await evaluate('inferencebench', resources)).comparisonKey,
      (await evaluate('inferencebench', { ...resources, cpusetCpus: '8,9' }))
        .comparisonKey,
      'performance measurements retain exact CPU placement',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test('agentbench injects native path/taskIds while preserving solver config, stores typed unsuccessful-answer measurement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-eval-'));
  try {
    const { services, stored, measurements } = harness(directory);
    let native: JsonObject = {};
    const def = evaluatorWithRunner('agentbench', async (options) => {
      native = parse(await readFile(options.configPath, 'utf8'));
      const runDir = join(directory, 'native');
      await mkdir(runDir);
      await writeFile(
        join(runDir, 'metrics.json'),
        JSON.stringify({
          snapshotDigest: SNAPSHOT_DIGEST,
          revision: 1,
          metrics: {
            'success-rate': {
              rate: 0,
              passed: 0,
              denominator: 2,
              selected: 2,
              invalid: 0,
              verified: 2,
              pending: 0,
            },
            'harbor-score': { meanReward: 0.625, denominator: 4 },
          },
        }),
      );
      const result = snapshot();
      (result.run as JsonObject).taskIds = ['task/a', 'task/b'];
      const records = result.records as JsonObject[];
      records[0]!.scoreStatus = 'valid';
      records[0]!.verdict = {
        passed: false,
        score: 0.25,
        details: { rewards: { custom: 2 } },
      };
      const second = structuredClone(records[0]);
      (second.key as JsonObject).taskId = 'task/b';
      second.verdict = {
        passed: false,
        score: 0.75,
        details: { rewards: { custom: 4 } },
      };
      records.push(second);
      return {
        kind: 'local',
        exitCode: 0,
        runId: 'native',
        runDirectory: runDir,
        reportPath: null,
        snapshot: result,
      };
    });
    const op = await def.create(
      {
        services: {
          default: {
            model: 'model',
            base_url: '${MODEL_ENDPOINT}',
            api_key: '${MODEL_API_KEY}',
            contextWindow: 8192,
          },
        },
        benchmark: {
          name: 'workbuddy',
          scenario: 'office',
          solver: { name: 'agentbundle', config: { maxTokens: 123 } },
        },
        hardware: 'gpu',
        run: { sampling: { strategy: 'random', seed: 2 }, maxTasks: 2 },
      },
      services,
    );
    assert.deepEqual(
      await op.execute(
        { candidateRef: 'candidate:a', taskIds: ['task/b', 'task/a'] },
        context(directory).extend(services),
      ),
      { measurementRef: 'measurement:one' },
    );
    assert.deepEqual((native.run as JsonObject).taskIds, ['task/b', 'task/a']);
    assert.equal((native.run as JsonObject).maxTasks, null);
    assert.equal((native.run as JsonObject).sampling, undefined);
    assert.equal((native.run as JsonObject).preparation, undefined);
    const solver = (native.benchmark as JsonObject).solver as JsonObject;
    assert.equal((solver.config as JsonObject).maxTokens, 123);
    assert.equal((solver.config as JsonObject).path, join(directory, 'bundle'));
    assert.equal(measurements[0].status, 'succeeded');
    assert.equal(measurements[0].coverage, 'complete');
    const provenance = object(
      stored.get(object(measurements[0].provenance).artifactRef as string),
    );
    const savedConfig = object(provenance.configuration);
    assert.equal(savedConfig.hardware, 'gpu');
    assert.equal(
      object(object(savedConfig.services).default).contextWindow,
      8192,
    );
    const metric = (measurements[0].metrics as JsonObject)
      .successRate as JsonObject;
    assert.deepEqual(metric.value, { kind: 'scalar', value: 0 });
    const metrics = measurements[0].metrics as JsonObject;
    const meanReward = metrics.meanReward as JsonObject;
    assert.ok(
      meanReward,
      'native Harbor meanReward is exposed as a named metric',
    );
    assert.equal(meanReward.status, 'available');
    assert.deepEqual(meanReward.value, { kind: 'scalar', value: 0.625 });
    const source = meanReward.source as JsonObject;
    assert.equal(source.pointer, '/metrics/harbor-score/meanReward');
    const envelope = stored.get(source.artifactRef as string) as JsonObject;
    assert.deepEqual((envelope.metrics as JsonObject)['harbor-score'], {
      meanReward: 0.625,
      denominator: 4,
    });
    const definition = stored.get(
      meanReward.definitionRef as string,
    ) as JsonObject;
    assert.equal(definition.mapping, 'harbor-score.meanReward');
    assert.deepEqual((metrics.score as JsonObject).value, {
      kind: 'scalar',
      value: 0.5,
    });
    assert.deepEqual((metrics['reward.custom'] as JsonObject).value, {
      kind: 'scalar',
      value: 3,
    });
    assert.ok(stored.size > 4);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test('partial SDK error is archived and thrown, never returned as a successful measurement output', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-eval-'));
  try {
    const { services, measurements } = harness(directory);
    const partial = snapshot();
    (partial.run as JsonObject).status = 'error';
    const def = evaluatorWithRunner('agentbench', async () => {
      throw Object.assign(new Error('failed'), {
        phase: 'collect',
        result: {
          kind: 'local',
          exitCode: 1,
          runId: 'native',
          snapshot: partial,
          runDirectory: null,
          reportPath: null,
        },
      });
    });
    const op = await def.create(
      {
        services: { default: { model: 'm', base_url: 'http://model' } },
        benchmark: { name: 'workbuddy' },
      },
      services,
    );
    await assert.rejects(
      op.execute(
        { candidateRef: 'candidate:a', taskIds: ['task/a'] },
        context(directory).extend(services),
      ),
      /failed/,
    );
    assert.equal(measurements.length, 1);
    assert.equal(measurements[0].status, 'failed');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test('AISBench publishes selector metrics only for the complete requested concurrency point', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-aisbench-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { services, stored, measurements } = harness(directory);
  const originalHost = process.env.RSI_FIXTURE_AISBENCH_HOST;
  process.env.RSI_FIXTURE_AISBENCH_HOST = 'loadgen-a';
  t.after(() => {
    if (originalHost === undefined)
      delete process.env.RSI_FIXTURE_AISBENCH_HOST;
    else process.env.RSI_FIXTURE_AISBENCH_HOST = originalHost;
  });
  const execution = {
    kind: 'inference-endpoint',
    baseUrl: 'http://ascend.example:8000/v1',
    model: 'ascend-model',
    resources: { verified: true, modelIdentity: 'fixture' },
  };
  const native = {
    target: {
      service: { model: execution.model, base_url: execution.baseUrl },
      load: { ssh: { host: '${RSI_FIXTURE_AISBENCH_HOST}' } },
    },
    benchmark: { name: 'aisbench', workload: { type: 'synthetic-text' } },
  };
  const taskId = 'aisbench-c16';
  const snap = snapshot('performance');
  Object.assign(object(snap.run), {
    taskIds: [taskId],
    source: {
      source: 'github:rayn-zzz/aisbench_auto_tools_prefix',
      revision: 'rev',
      files: [],
      metadata: {},
    },
    solverProvenance: { aisbenchVersion: '1.0.0' },
  });
  assert.ok(Array.isArray(snap.records));
  const record = object(snap.records[0]);
  object(record.key).taskId = taskId;
  delete record.status;
  Object.assign(record, {
    evaluationKind: 'performance',
    executionStatus: 'completed',
    verdict: { passed: null },
    collection: { trajectory: 'not-produced', artifacts: 'complete' },
  });
  object(snap.run).resultLayout = {
    kind: 'inference-engine',
    version: 2,
    points: { [taskId]: 16 },
  };
  const pointDir = join(directory, 'c16');
  await mkdir(join(pointDir, 'performance'), { recursive: true });
  await writeFile(
    join(pointDir, 'measurement.json'),
    JSON.stringify({ key: record.key }),
  );
  await writeFile(join(pointDir, 'performance', 'sample.json'), '{}');
  record.steps = [
    {
      name: 'performance',
      solve: {
        observations: {
          kind: 'aisbench-native',
          phase: 'performance',
          groups: [{ status: 'measured', concurrency: 16 }],
        },
      },
    },
    { name: 'profiling', solve: {} },
  ];
  const layeredDirectory = join(directory, 'metrics');
  const writeLayeredMetrics = async (snapshotDigest = snap.digest) => {
    await mkdir(layeredDirectory, { recursive: true });
    await writeFile(
      join(layeredDirectory, 'index.json'),
      JSON.stringify({
        schemaVersion: 1,
        snapshotDigest: snap.digest,
        files: { 'service/requests': { path: 'service/requests.json' } },
      }),
    );
    await mkdir(join(layeredDirectory, 'service'), { recursive: true });
    await writeFile(
      join(layeredDirectory, 'service/requests.json'),
      JSON.stringify({
        schemaVersion: 1,
        snapshotDigest,
        points: [
          {
            concurrency: 16,
            status: 'measured',
            performance: {
              values: {
                groups: [
                  {
                    status: 'measured',
                    dataset: 'synthetic-text',
                    model: execution.model,
                    totals: {
                      output_throughput: { total: '5000' },
                      'TPOT SLO_P90': { total: '12.3' },
                    },
                  },
                ],
              },
            },
          },
        ],
      }),
    );
  };
  await writeLayeredMetrics();
  const measurePoint = () =>
    normalizeInferencebench(
      native,
      { candidateRef: 'candidate:a' },
      execution,
      { kind: 'local', exitCode: 0, snapshot: snap, runDirectory: directory },
      context(directory).extend(services),
    );
  await measurePoint();
  const nativeMeasurement = measurements.at(-1)!;
  assert.equal(nativeMeasurement.coverage, 'complete');
  assert.equal(
    object(object(object(nativeMeasurement.metrics).outputThroughput).value)
      .value,
    5000,
  );
  assert.equal(
    object(object(object(nativeMeasurement.metrics).tpotP90).value).value,
    12.3,
  );
  assert.equal(typeof nativeMeasurement.comparisonKey, 'string');
  process.env.RSI_FIXTURE_AISBENCH_HOST = 'loadgen-b';
  await measurePoint();
  assert.notEqual(
    measurements.at(-1)!.comparisonKey,
    nativeMeasurement.comparisonKey,
  );
  await writeLayeredMetrics('foreign-snapshot');
  await assert.rejects(measurePoint(), /snapshotDigest mismatch/);
  await writeLayeredMetrics();
  await rm(join(pointDir, 'measurement.json'));
  await measurePoint();
  const unverified = measurements.at(-1)!;
  const pointItems = object(stored.get(string(unverified.itemsRef))).items;
  assert.ok(Array.isArray(pointItems));
  for (const scope of [unverified, object(pointItems[0])]) {
    assert.equal(scope.coverage, 'partial');
    assert.equal(scope.comparisonKey, null);
    assert.deepEqual(scope.metrics, {});
  }
  await writeFile(
    join(pointDir, 'measurement.json'),
    JSON.stringify({ key: { ...object(record.key), attemptId: 'foreign' } }),
  );
  await assert.rejects(measurePoint(), /measurement identity mismatch/);
});

test('AgentX preserves point distributions and official comparability, without an invented run average', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-agentx-'));
  try {
    const { services, stored, measurements } = harness(directory);
    services.withInstance = async (_c, _p, use) =>
      use({
        kind: 'inference-endpoint',
        baseUrl: 'http://127.0.0.1:12345/v1',
        model: 'served-model',
        credentialRef: 'MODEL_API_KEY',
        resources: { verified: true, devices: ['npu:0'] },
      });
    let native: JsonObject = {};
    const snap = snapshot('performance');
    (snap.run as JsonObject).taskIds = [
      'agentx-256k-replay-c1',
      'agentx-256k-replay-c4',
    ];
    snap.records = [1, 4].map(
      (n): JsonObject => ({
        key: {
          runId: 'native',
          taskId: `agentx-256k-replay-c${n}`,
          attemptId: `a${n}`,
        },
        executionStatus: 'completed',
        scoreStatus: 'not-applicable',
        cleanupStatus: 'cleaned',
        steps: [
          {
            name: 'performance',
            solve: {
              finalText: '',
              usage: {
                inputTokens: null,
                outputTokens: null,
                totalTokens: null,
              },
              observations: {
                schemaVersion: 1,
                kind: 'agentx',
                harnessVersion: '1.0.7',
                upstreamInvalidReasons: [],
                workload: {
                  schemaVersion: 1,
                  kind: 'agentx',
                  variant: '256k',
                  mode: 'replay',
                  concurrency: n,
                  durationSeconds: 600,
                  seed: 42,
                  dataset: 'fixture',
                  loader: 'fixture',
                  revision: 'rev',
                  sha256: 'trace',
                  tracePath: 'input/traces.jsonl',
                  traceCount: 16,
                },
                lexicon: { source: 'fixture', revision: '1', digest: 'lex' },
                profiling: {
                  outputThroughput: {
                    unit: 'tokens/sec',
                    mean: n * 100,
                    p50: null,
                    p95: null,
                    p99: null,
                    count: null,
                  },
                },
                warmup: {},
                comparable: false,
                incomparableReasons: ['full_trace_replay'],
                upstreamSubmissionValid: null,
              },
            },
          },
          {
            name: 'profiling',
            solve: {
              observations: { kind: 'agentx', artifactDirectory: 'profiling' },
            },
          },
        ],
        verdict: { passed: null, details: {} },
        errors: [],
        collection: { trajectory: 'not-produced', artifacts: 'not-produced' },
      }),
    );
    object(snap.run).resultLayout = {
      kind: 'inference-engine',
      version: 2,
      points: { 'agentx-256k-replay-c1': 1, 'agentx-256k-replay-c4': 4 },
    };
    for (const raw of snap.records) {
      const key = object(object(raw).key);
      const pointDir = join(directory, string(key.taskId).split('-').at(-1)!);
      for (const phase of ['performance', 'profiling']) {
        await mkdir(join(pointDir, phase), { recursive: true });
        await writeFile(
          join(pointDir, phase, 'result.json'),
          JSON.stringify(
            phase === 'profiling'
              ? {
                  workload: { durationSeconds: 600 },
                  deviceProfile: {
                    backend: 'msprof',
                    preset: 'compute',
                    devices: [0, 1],
                    aggregate: { mac_fp16_ratio_mean: 0.7 },
                    availability: { npu: 'available' },
                  },
                  msprofAttempt: {
                    requestedDevices: [0, 1],
                    status: 'success',
                  },
                }
              : {},
          ),
        );
      }
      await writeFile(
        join(pointDir, 'measurement.json'),
        JSON.stringify({ key }),
      );
    }
    const def = evaluatorWithRunner('inferencebench', async (options, run) => {
      assert.equal(run?.context.callId, 'call');
      assert.equal(run?.cleanup, undefined);
      native = parse(await readFile(options.configPath, 'utf8'));
      return {
        kind: 'local',
        exitCode: 0,
        runId: 'native',
        runDirectory: directory,
        reportPath: null,
        snapshot: snap,
      };
    });
    const op = await def.create(
      {
        target: { service: { devices: [0, 1] } },
        benchmark: {
          name: 'agentx',
          workload: { type: 'replay', traces: 16, durationSeconds: 600 },
          concurrency: [1, 4],
          collect: 'all',
          profiling: { preset: 'compute' },
        },
      },
      services,
    );
    await op.execute(
      { candidateRef: 'candidate:a' },
      context(directory).extend(services),
    );
    assert.equal(
      object(object(native.target).service).base_url,
      'http://127.0.0.1:12345/v1',
    );
    assert.deepEqual(measurements[0].metrics, {});
    assert.equal(measurements[0].comparisonKey, null);
    const profilingEvidence = (
      measurements[0].extensions as JsonObject[]
    ).filter((extension) => extension.schemaId === 'measurement.profiling/v1');
    assert.equal(profilingEvidence.length, 2);
    for (const extension of profilingEvidence) {
      const value = object(stored.get(string(extension.artifactRef)));
      assert.equal(value.backend, 'msprof');
      assert.equal(value.preset, 'compute');
      assert.deepEqual(value.requestedDevices, [0, 1]);
      assert.deepEqual(value.resolvedDevices, [0, 1]);
      assert.deepEqual(value.availability, { npu: 'available' });
      assert.equal(typeof value.artifactRef, 'string');
    }
    // Exercise the current adapter output through the same query/client/chart path as the UI.
    const queries = new ObservationQueries(
      {
        read: async () => ({ id: 'exp', status: 'succeeded' }),
        list: async (kind) => (kind === 'measurements' ? measurements : []),
      },
      services.artifacts,
    );
    const observed = parseMetricRecords(await queries.metricRecords('exp'));
    assert.equal(observed.total, 2);
    assert.ok(
      observed.items.every(
        (item) => item.item?.subjectKind === 'workload-point',
      ),
    );
    const groups = scoreGroups(observed.items);
    const throughput = groups.filter(
      (group) => group.name === 'outputThroughput',
    );
    assert.equal(throughput.length, 2);
    assert.deepEqual(
      throughput
        .map((group) => scorePoints(observed.items, group, 'mean')[0]?.value)
        .sort((a, b) => Number(a) - Number(b)),
      [100, 400],
    );

    const list = stored.get(measurements[0].itemsRef as string) as {
      items: JsonObject[];
    };
    assert.equal(list.items.length, 2);
    assert.deepEqual(
      ((list.items[1].metrics as JsonObject).outputThroughput as JsonObject)
        .value,
      {
        kind: 'distribution',
        count: null,
        mean: 400,
        p50: null,
        p95: null,
        p99: null,
      },
    );
    for (const item of list.items) {
      const entries = object(stored.get(string(item.evidenceIndexRef))).entries;
      assert.ok(Array.isArray(entries));
      const n = string(item.id).split('-c').at(-1);
      for (const phase of ['performance', 'profiling'])
        assert.ok(
          entries.some(
            (entry) => object(entry).id === `${item.id}/a${n}/${phase}`,
          ),
        );
    }
    const details = stored.get(
      (list.items[1].details as JsonObject).artifactRef as string,
    ) as JsonObject;
    assert.equal((details.summary as JsonObject).comparable, false);
    if (!Array.isArray(snap.records))
      throw new Error('Expected fixture records');
    const steps = object(snap.records[0]).steps;
    assert.ok(Array.isArray(steps));
    const observations = object(object(object(steps[0]).solve).observations);
    object(observations.workload).concurrency = 0;
    await assert.rejects(
      op.execute(
        { candidateRef: 'candidate:a' },
        context(directory).extend(services),
      ),
      /concurrency/,
    );
    assert.equal(
      measurements.length,
      1,
      'invalid private data is rejected before recording',
    );
    object(observations.workload).concurrency = 1;
    await rm(join(directory, 'c4', 'measurement.json'));
    await op.execute(
      { candidateRef: 'candidate:a' },
      context(directory).extend(services),
    );
    const partial = measurements.at(-1)!;
    assert.equal(partial.coverage, 'partial');
    assert.equal(partial.comparisonKey, null);
    const items = object(stored.get(string(partial.itemsRef))).items;
    assert.ok(Array.isArray(items));
    assert.equal(object(items[0]).coverage, 'complete');
    assert.equal(object(items[1]).coverage, 'partial');
    assert.equal(object(items[1]).comparisonKey, null);
    assert.deepEqual(object(items[1]).metrics, {});
    await op.dispose();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('AgentX collect-all promotes one performance point and keeps missing profiling advisory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-agentx-collect-all-'));
  try {
    const { services, measurements, stored } = harness(directory);
    services.withInstance = async (_c, _p, use) =>
      use({
        kind: 'inference-endpoint',
        baseUrl: 'http://127.0.0.1:12345/v1',
        model: 'served-model',
        credentialRef: 'MODEL_API_KEY',
        resources: { verified: true, devices: ['npu:0'] },
      });
    const taskId = 'agentx-256k-replay-c1';
    const snap = snapshot('performance');
    Object.assign(object(snap.run), {
      taskIds: [taskId],
      resultLayout: {
        kind: 'inference-engine',
        version: 2,
        points: { [taskId]: 1 },
      },
    });
    snap.records = [
      {
        key: { runId: 'native', taskId, attemptId: 'a1' },
        executionStatus: 'completed',
        scoreStatus: 'not-applicable',
        cleanupStatus: 'cleaned',
        steps: [
          {
            name: 'performance',
            solve: {
              observations: {
                schemaVersion: 1,
                kind: 'agentx',
                harnessVersion: '1.0.7',
                upstreamInvalidReasons: [],
                workload: {
                  schemaVersion: 1,
                  kind: 'agentx',
                  variant: '256k',
                  mode: 'replay',
                  concurrency: 1,
                  durationSeconds: 600,
                  seed: 42,
                  dataset: 'fixture',
                  loader: 'fixture',
                  revision: 'rev',
                  sha256: 'trace',
                  tracePath: 'input/traces.jsonl',
                  traceCount: 16,
                },
                lexicon: {
                  source: 'fixture',
                  revision: '1',
                  digest: 'lex',
                },
                profiling: {
                  outputThroughput: {
                    unit: 'tokens/sec',
                    mean: 700,
                    p50: null,
                    p95: null,
                    p99: null,
                    count: null,
                  },
                },
                warmup: {},
                comparable: false,
                incomparableReasons: ['full_trace_replay'],
                upstreamSubmissionValid: null,
              },
            },
          },
          {
            name: 'profiling',
            solve: {
              observations: {
                kind: 'agentx',
                artifactDirectory: 'profiling',
              },
            },
          },
        ],
        verdict: { passed: null, details: {} },
        errors: [],
        collection: { trajectory: 'not-produced', artifacts: 'not-produced' },
      },
    ];
    const point = join(directory, 'c1');
    for (const phase of ['performance', 'profiling']) {
      await mkdir(join(point, phase), { recursive: true });
      await writeFile(join(point, phase, 'result.json'), '{}\n');
    }
    await writeFile(
      join(point, 'measurement.json'),
      JSON.stringify({ key: object(snap.records[0]).key }),
    );
    const operation = await createInferencebench(
      {
        hardware: 'npu',
        target: { service: { devices: [0] } },
        benchmark: {
          name: 'agentx',
          workload: { type: 'replay', traces: 16, durationSeconds: 600 },
          concurrency: [1],
          collect: 'all',
          profiling: { preset: 'compute' },
        },
      },
      services,
      async () => ({
        kind: 'local',
        exitCode: 0,
        runId: 'native',
        runDirectory: directory,
        reportPath: null,
        snapshot: snap,
      }),
    );
    await operation.execute(
      { candidateRef: 'candidate:a' },
      context(directory).extend(services),
    );
    const measurement = measurements[0]!;
    assert.equal(typeof measurement.comparisonKey, 'string');
    assert.equal(
      object(object(object(measurement.metrics).outputThroughput).value).mean,
      700,
    );
    const profiling = (measurement.extensions as JsonObject[]).find(
      (extension) => extension.schemaId === 'measurement.profiling/v1',
    );
    assert.ok(profiling);
    const evidence = object(stored.get(string(profiling.artifactRef)));
    assert.equal(object(evidence.archive).status, 'complete');
    assert.deepEqual(object(evidence.availability), {
      status: 'missing',
      reason: 'Evaluator did not emit a profiling summary',
    });
    assert.equal(measurement.status, 'succeeded');

    await writeFile(
      join(point, 'profiling', 'result.json'),
      JSON.stringify({
        workload: 'invalid',
        deviceProfile: { aggregate: [] },
      }),
    );
    await operation.execute(
      { candidateRef: 'candidate:a' },
      context(directory).extend(services),
    );
    const malformed = measurements.at(-1)!;
    assert.equal(malformed.status, 'succeeded');
    assert.equal(typeof malformed.comparisonKey, 'string');
    const malformedProfiling = (malformed.extensions as JsonObject[]).find(
      (extension) => extension.schemaId === 'measurement.profiling/v1',
    );
    assert.ok(malformedProfiling);
    const malformedEvidence = object(
      stored.get(string(malformedProfiling.artifactRef)),
    );
    assert.equal(object(malformedEvidence.availability).status, 'partial');
    assert.deepEqual(malformedEvidence.window, {});
    assert.deepEqual(malformedEvidence.aggregate, {});
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('AgentX profiling-only preserves evidence without inventing performance metrics', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-agentx-profiling-only-'));
  try {
    const { services, measurements, stored } = harness(directory);
    services.withInstance = async (_c, _p, use) =>
      use({
        kind: 'inference-endpoint',
        baseUrl: 'http://127.0.0.1:12345/v1',
        model: 'served-model',
        credentialRef: 'MODEL_API_KEY',
        resources: { verified: true, devices: ['npu:0'] },
      });
    const taskId = 'agentx-256k-replay-c1';
    const snap = snapshot('performance');
    Object.assign(object(snap.run), {
      taskIds: [taskId],
      resultLayout: {
        kind: 'inference-engine',
        version: 2,
        points: { [taskId]: 1 },
      },
    });
    snap.records = [
      {
        key: { runId: 'native', taskId, attemptId: 'a1' },
        executionStatus: 'completed',
        scoreStatus: 'not-applicable',
        cleanupStatus: 'cleaned',
        steps: [
          {
            name: 'profiling',
            solve: {
              observations: {
                kind: 'agentx',
                artifactDirectory: 'profiling',
              },
            },
          },
        ],
        verdict: { passed: null, details: {} },
        errors: [],
        collection: { trajectory: 'not-produced', artifacts: 'not-produced' },
      },
    ];
    const point = join(directory, 'c1');
    await mkdir(join(point, 'profiling'), { recursive: true });
    await writeFile(
      join(point, 'profiling', 'result.json'),
      JSON.stringify({
        workload: { durationSeconds: 600 },
        deviceProfile: {
          backend: 'msprof',
          preset: 'compute',
          aggregate: { mac_fp16_ratio_mean: 0.7 },
          availability: { status: 'available' },
        },
      }),
    );
    await writeFile(
      join(point, 'measurement.json'),
      JSON.stringify({ key: object(snap.records[0]).key }),
    );
    const operation = await createInferencebench(
      {
        hardware: 'npu',
        target: { service: { devices: [0] } },
        benchmark: {
          name: 'agentx',
          workload: { type: 'replay', traces: 16, durationSeconds: 600 },
          concurrency: [1],
          collect: 'profiling',
          profiling: { preset: 'compute' },
        },
      },
      services,
      async () => ({
        kind: 'local',
        exitCode: 0,
        runId: 'native',
        runDirectory: directory,
        reportPath: null,
        snapshot: snap,
      }),
    );

    await operation.execute(
      { candidateRef: 'candidate:a' },
      context(directory).extend(services),
    );

    const measurement = measurements[0]!;
    assert.deepEqual(measurement.metrics, {});
    assert.equal(measurement.comparisonKey, null);
    assert.equal(measurement.coverage, 'partial');
    const items = object(stored.get(string(measurement.itemsRef))).items;
    assert.ok(Array.isArray(items));
    assert.equal(object(items[0]).comparisonKey, null);
    assert.deepEqual(object(items[0]).metrics, {});
    const profiling = (measurement.extensions as JsonObject[]).find(
      (extension) => extension.schemaId === 'measurement.profiling/v1',
    );
    assert.ok(profiling);
    const evidence = object(stored.get(string(profiling.artifactRef)));
    assert.equal(evidence.backend, 'msprof');
    assert.equal(evidence.preset, 'compute');
    assert.equal(typeof evidence.artifactRef, 'string');
    await operation.dispose();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

for (const kind of ['agentbench', 'inferencebench'] as const) {
  for (const outcome of [
    'partial-error',
    'cancelled',
    'missing-snapshot',
    'nonzero-exit',
  ] as const) {
    test(`${kind} preserves ${outcome} evidence, error status and one evaluation charge`, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'rsi-eval-boundary-'));
      try {
        const { services, measurements, stored } = harness(directory);
        let controller = new AbortController();
        const call = context(directory).extend(services);
        call.signal = controller.signal;
        const charges: [string, number][] = [];
        call.charge = async (resource, amount) => {
          charges.push([resource, amount]);
        };
        call.withInstance = async (candidate, capability, use) => {
          assert.equal(candidate, 'candidate:a');
          assert.equal(
            capability,
            kind === 'agentbench' ? 'agentbundle' : 'inference-endpoint',
          );
          return use(
            kind === 'agentbench'
              ? { directory: '/bundle' }
              : {
                  baseUrl: 'http://endpoint/v1',
                  model: 'served',
                  resources: { verified: true },
                },
          );
        };
        const snap = snapshot(
          kind === 'agentbench' ? 'quality' : 'performance',
        );
        object(snap.run).status =
          outcome === 'cancelled' ? 'cancelled' : 'error';
        if (kind === 'inferencebench') {
          object(snap.run).resultLayout = {
            kind: 'inference-engine',
            version: 2,
            points: { 'task/a': 1 },
          };
          await mkdir(join(directory, 'c1'));
        }
        const partial =
          outcome === 'missing-snapshot'
            ? { kind: 'ray-jobs', exitCode: 0 }
            : {
                kind: 'local',
                exitCode: 1,
                snapshot: snap,
                runDirectory: directory,
              };
        const expectedStatus =
          outcome === 'cancelled'
            ? 'cancelled'
            : outcome === 'missing-snapshot' ||
                (kind === 'inferencebench' && outcome === 'partial-error')
              ? 'unknown'
              : 'failed';
        const def = evaluatorWithRunner(kind, async (options) => {
          assert.equal(options.signal, controller.signal);
          const native = object(
            JSON.parse(await readFile(options.configPath, 'utf8')),
          );
          assert.equal(
            object(native.benchmark).name,
            kind === 'agentbench' ? 'workbuddy' : 'agentx',
          );
          if (outcome === 'cancelled') controller.abort();
          if (outcome === 'partial-error' || outcome === 'cancelled')
            throw Object.assign(new Error('SDK interrupted'), {
              phase: 'collect',
              result: partial,
            });
          return partial;
        });
        const op = await def.create(
          kind === 'agentbench'
            ? {
                benchmark: 'workbuddy',
                services: {
                  default: { model: 'fixture', base_url: 'http://model' },
                },
              }
            : {
                benchmark: {
                  name: 'agentx',
                  workload: { type: 'time-window' },
                },
              },
          services,
        );
        const evaluation = op.execute(
          kind === 'agentbench'
            ? { candidateRef: 'candidate:a', taskIds: ['task/a'] }
            : { candidateRef: 'candidate:a' },
          call,
        );
        if (kind === 'inferencebench' && outcome === 'nonzero-exit') {
          assert.deepEqual(await evaluation, {
            measurementRef: 'measurement:one',
          });
        } else
          await assert.rejects(evaluation, (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal(
              Reflect.get(error, 'measurementRef'),
              'measurement:one',
            );
            assert.equal(Reflect.get(error, 'status'), expectedStatus);
            return true;
          });
        assert.deepEqual(charges, [['evaluationRuns', 1]]);
        assert.equal(measurements.length, 1);
        assert.equal(measurements[0].status, expectedStatus);
        const provenance = object(
          stored.get(object(measurements[0].provenance).artifactRef as string),
        );
        const archived = object(
          stored.get(object(provenance.nativeResult).resultRef as string),
        );
        assert.deepEqual(archived.result, partial);
        if (outcome === 'partial-error' || outcome === 'cancelled') {
          const diagnostic = object(
            stored.get(measurements[0].diagnosticsRef as string),
          );
          assert.equal(diagnostic.phase, 'collect');
          assert.equal(diagnostic.message, 'SDK interrupted');
        }
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
  test(`${kind} does not charge or invoke SDK after cancellation or budget rejection`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rsi-eval-stop-'));
    try {
      const { services, measurements } = harness(directory);
      let runs = 0;
      let charges = 0;
      const op = await evaluatorWithRunner(kind, async () => {
        runs++;
        return {};
      }).create(
        kind === 'agentbench'
          ? {
              benchmark: 'workbuddy',
              services: {
                default: { model: 'fixture', base_url: 'http://model' },
              },
            }
          : {
              benchmark: {
                name: 'agentx',
                workload: { type: 'time-window' },
              },
            },
        services,
      );
      const call = context(directory).extend(services);
      call.withInstance = async (_candidate, _capability, use) =>
        use(
          kind === 'agentbench'
            ? { directory: '/bundle' }
            : { baseUrl: 'http://endpoint/v1', model: 'served' },
        );
      call.charge = async () => {
        charges++;
        throw new Error('budget exhausted');
      };
      const input: JsonObject =
        kind === 'agentbench'
          ? { candidateRef: 'candidate:a', taskIds: ['task/a'] }
          : { candidateRef: 'candidate:a' };
      call.signal = AbortSignal.abort(new Error('cancelled before run'));
      await assert.rejects(op.execute(input, call), /cancelled before run/);
      assert.equal(charges, 0);
      call.signal = new AbortController().signal;
      await assert.rejects(op.execute(input, call), /budget exhausted/);
      assert.equal(charges, 1);
      assert.equal(runs, 0);
      assert.equal(measurements.length, 0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('inferencebench rejects malformed native metrics before storing artifacts or Measurement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-invalid-sdk-metrics-'));
  try {
    for (const metrics of [null, [], { 'success-rate': 0 }]) {
      const { services, stored, measurements } = harness(directory);
      await writeFile(
        join(directory, 'metrics.json'),
        JSON.stringify({ snapshotDigest: SNAPSHOT_DIGEST, metrics }),
      );
      await assert.rejects(
        normalizeInferencebench(
          {
            services: {
              default: { model: 'fixture', base_url: 'http://model' },
            },
            benchmark: { name: 'agentx', solver: { name: 'agentx-replay' } },
          },
          { candidateRef: 'candidate:a' },
          { resources: { verified: true } },
          {
            kind: 'local',
            exitCode: 0,
            snapshot: snapshot('performance'),
            runDirectory: directory,
          },
          context(directory).extend(services),
        ),
        /object/,
      );
      assert.equal(stored.size, 0);
      assert.equal(measurements.length, 0);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('inferencebench records cleaned startup rejection once without invoking the SDK', async () => {
  const { OperationRejectedError } = await import(
    '../../src/contracts/index.js'
  );
  const directory = await mkdtemp(join(tmpdir(), 'startup-measurement-'));
  try {
    const { services, measurements } = harness(directory);
    const call = context(directory).extend(services);
    const charges: number[] = [];
    call.charge = async (_resource, count) => {
      charges.push(count);
    };
    call.withInstance = async () => {
      throw new OperationRejectedError(
        'Engine rejected candidate after cleanup',
      );
    };
    const evaluator = await createInferencebench(
      {
        benchmark: {
          name: 'agentx',
          workload: { type: 'time-window' },
        },
      },
      services,
      async () => {
        throw Error('SDK must not run');
      },
    );
    try {
      const result = await evaluator.execute(
        { candidateRef: 'candidate:a' },
        call,
      );
      assert.equal(result.measurementRef, 'measurement:one');
      assert.equal(measurements[0]?.status, 'failed');
      assert.equal(typeof measurements[0]?.finishedAt, 'string');
      assert.deepEqual(measurements[0]?.metrics, {});
      assert.deepEqual(charges, [1]);
      const controller = new AbortController();
      controller.abort(new Error('cancelled'));
      call.signal = controller.signal;
      await assert.rejects(
        evaluator.execute({ candidateRef: 'candidate:a' }, call),
        /cancelled/,
      );
      assert.equal(measurements.length, 1);
      assert.deepEqual(charges, [1]);
    } finally {
      await evaluator.dispose();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('InferenceBench sample IDs execute two measurements in one parent call', async (t) => {
  let runs = 0;
  const evaluator: typeof inferencebenchDefinition = {
    ...inferencebenchDefinition,
    async create(config: EvaluatorConfig, services) {
      const op = await createInferencebench(config, services, async () => {
        runs++;
        return {
          kind: 'local',
          exitCode: 0,
          snapshot: snapshot('performance'),
        };
      });
      return {
        execute: (input, ctx) =>
          op.execute(
            input,
            ctx.extend({
              withInstance: async (_candidate, _capability, use) =>
                use({ baseUrl: 'http://endpoint/v1', model: 'fixture' }),
            }),
          ),
        dispose: () => op.dispose(),
      };
    },
  };
  const fixture = await managerFixture(
    async (ctx) => {
      const candidateRef = string(
        (await ctx.applicationMetadata()).initialCandidateRef,
      );
      for (const sampleId of ['1-1', '1-2'])
        await ctx.invoke('benchmark', {
          candidateRef,
          concurrency: 10,
          sampleId,
        });
      return {};
    },
    {
      plugins: [evaluator],
      bindings: {
        benchmark: {
          plugin: evaluator.id,
          config: {
            benchmark: {
              name: 'agentx',
              workload: { type: 'time-window' },
            },
          },
        },
      },
    },
  );
  t.after(() => fixture.dispose());
  const result = await fixture.run();
  assert.equal(result.status, 'succeeded', JSON.stringify(result));
  assert.equal(runs, 2);
  const calls = (await fixture.manager.facts.list('calls')).filter(
    (call) => call.bindingId === 'benchmark',
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].parentCallId, calls[1].parentCallId);
  assert.equal(
    new Set(calls.map((call) => object(call.output).measurementRef)).size,
    2,
  );
});
