import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateRuns,
  type SplitResult,
  type TaskResult,
  trainingRows,
  trainingFiles,
} from '../../src/plugins/shared/agent-editing/trace-search/training.js';
import {
  type ExecutionSet,
  executionFiles,
} from '../../src/plugins/shared/agent-editing/trace-search/execution-index.js';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { copyFile, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';

function executions(count: number): ExecutionSet {
  return {
    round: 3,
    refs: ['train'],
    traces: Array.from({ length: count }, (_, i) => {
      const taskId = ['a', 'b', 'c'][i] ?? 'item' + i;
      return {
        taskId,
        measurementRef: 'train',
        attemptId: 'one',
        files: {
          'trajectory.jsonl': {
            inspection: 'text',
            sourceArtifactRef: null,
            sourcePointer: null,
            sourceIntegrity: 'complete',
            sourceTruncated: false,
            redacted: false,
            toolResult: null,
            text: 'open',
          },
        },
        audit: {
          available: false,
          malformed: 0,
          truncated: false,
          components: [],
        },
      };
    }),
  };
}

function measured(
  ...samples: {
    taskId: string;
    score: number | null;
    passed: boolean | null;
    checks?: string[];
  }[][]
): SplitResult {
  const runs = samples.map((tasks, i) => ({
    ref: 'private-ref-' + i,
    tasks: tasks.map(
      ({ taskId, score, passed, checks }): TaskResult => ({
        taskId,
        passed,
        comparisonKey: passed === null ? null : 'private-key',
        grade:
          score === null && passed === null
            ? null
            : {
                score,
                scoreKey: 'private-score-key',
                failedCheckIds: checks ?? null,
                checksComplete: false,
              },
      }),
    ),
  }));
  return {
    trainRefs: runs.map((r) => r.ref),
    trainingRuns: runs,
    scores: aggregateRuns(
      runs,
      samples[0]!.map((t) => t.taskId),
    ),
  };
}

test('history preserves dips, recoveries and missing rounds without a strategy verdict', async () => {
  const values = [0.6, 0.85, 0.81, 0.85, 0.89, 0.93];
  const history = values.map((score) =>
    measured([{ taskId: 'a', score, passed: false }]),
  );
  const edits = values.slice(1).map(() => new Set(['a']));
  const rows = trainingRows(
    history.map((s) => s.scores),
    edits,
    1,
  );
  const files = trainingFiles(rows, edits.length, history);
  const feedback = JSON.parse(files['context/training.json']!);
  assert.deepEqual(feedback.tasks, [
    {
      id: 't0001',
      score: 0.93,
      status: 'fail',
      failedCheckCount: null,
      scoreHistory: [0.6, 0.85, 0.81, 0.85, 0.89],
      lastPassRound: null,
      targetedRounds: 5,
      consecutiveTargets: 5,
    },
  ]);
  const sequence = [
    measured([{ taskId: 'a', score: 0.9, passed: true }]),
    measured([{ taskId: 'a', score: null, passed: null }]),
    measured([{ taskId: 'a', score: 0, passed: null }]),
    measured([{ taskId: 'a', score: 0.85, passed: false }]),
  ];
  const interventions = [new Set(['a']), new Set<string>(), new Set(['a'])];
  assert.deepEqual(
    trainingRows(
      sequence.map((s) => s.scores),
      interventions,
      1,
    ),
    [
      {
        scoreHistory: [0.9, null, 0],
        lastPassRound: 0,
        targetedRounds: 2,
        consecutiveTargets: 1,
      },
    ],
  );
  assert.throws(() => trainingRows([], [], 1), /Missing training history/);
});

test('history uses the same k-rollout mean and keeps the last observed pass separate', () => {
  const run = (score: number | null, passed: boolean | null) => [
    { taskId: 'a', score, passed },
  ];
  const history = [
    measured(run(0.6, false), run(1, true)),
    measured(run(0.85, false), run(null, null)),
    measured(run(0.75, false), run(0.8, false)),
  ];
  const frames = history.map((s) => s.scores);
  assert.deepEqual(
    trainingRows(frames, [new Set<string>(), new Set<string>()], 2),
    [
      {
        scoreHistory: [0.8, null],
        lastPassRound: 0,
        targetedRounds: 0,
        consecutiveTargets: 0,
      },
    ],
  );
  frames[1]![0]!.taskId = 'another';
  assert.throws(
    () => trainingRows(frames, [new Set<string>(), new Set<string>()], 2),
    /task order/,
  );
});

test('training separates scores, pass verdicts, missing data and incomplete check lists', async () => {
  const samples = [
    { taskId: 'a', score: 0, passed: false, checks: ['missing-file'] },
    { taskId: 'b', score: 0.975, passed: false },
    { taskId: 'c', score: null, passed: null },
    { taskId: 'd', score: 0.6, passed: null },
    { taskId: 'e', score: null, passed: true },
  ];
  const split = measured(samples);
  const view = async (s: SplitResult) => {
    const files = trainingFiles(
      trainingRows([s.scores], [], s.trainRefs.length),
      0,
      [s],
    );
    assert.doesNotMatch(
      JSON.stringify(files),
      /private-|scoreKey|passThreshold|continuousScores/,
    );
    return JSON.parse(files['context/training.json']!).tasks;
  };
  const one = await view(split);
  assert.deepEqual(
    one.map(
      (t: {
        status: string;
        score: number | null;
        failedCheckCount: number | null;
      }) => [t.status, t.score, t.failedCheckCount],
    ),
    [
      ['fail', 0, 1],
      ['fail', 0.975, null],
      ['unknown', null, null],
      ['unknown', 0.6, null],
      ['pass', null, null],
    ],
  );
  const mixed = await view(
    measured(
      [samples[0]!, samples[1]!],
      [
        { taskId: 'a', score: 1, passed: true, checks: [] },
        { ...samples[2]!, taskId: 'b' },
      ],
    ),
  );
  assert.equal(mixed[0].status, 'partialPass');
  assert.equal(mixed[0].score, 0.5);
  assert.deepEqual(mixed[0].rollouts, [
    { status: 'fail', score: 0, failedCheckCount: 1 },
    { status: 'pass', score: 1, failedCheckCount: 0 },
  ]);
  assert.equal(mixed[1].status, 'unknown');
  assert.equal(mixed[1].score, null);
  assert.equal(mixed[1].rollouts[0].score, 0.975);
  split.trainingRuns[0]!.ref = 'another';
  await assert.rejects(view(split), /order mismatch/);
});

test('large training sets page current results and query historical scores and failed checks on demand', async (t) => {
  const set = executions(65);
  const split = measured(
    set.traces.map(({ taskId }) => ({
      taskId,
      score: 0.34129,
      passed: false,
      checks: ['format'],
    })),
  );
  const before = measured(
    set.traces.map(({ taskId }) => ({
      taskId,
      score: 0.12,
      passed: false,
      checks: ['field', 'format'],
    })),
  );
  const rows = trainingRows(
    [before.scores, before.scores, before.scores, split.scores],
    [new Set<string>(), new Set<string>(), new Set<string>()],
    1,
  );
  const files = trainingFiles(rows, 3, [before, split]);
  assert.doesNotMatch(
    JSON.stringify(files),
    /scoreKey|private-|continuousScores/,
  );
  const overview = JSON.parse(files['context/training.json']!);
  assert.equal(overview.total, 65);
  assert.equal(overview.tasks, undefined);
  const cwd = await mkdtemp(join(tmpdir(), 'training-view-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const [name, body] of Object.entries({
    ...executionFiles(set, 'context/execution', [{ ...set, round: 2 }]),
    ...files,
  })) {
    await mkdir(dirname(join(cwd, name)), { recursive: true });
    await writeFile(join(cwd, name), body);
  }
  await copyFile(
    'src/plugins/shared/agent-editing/trace-search/trace.mjs',
    join(cwd, 'tools/trace.mjs'),
  );
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, ['tools/trace.mjs', ...args], {
        cwd,
        encoding: 'utf8',
      }),
    );
  assert.deepEqual(run('list', '--limit', '1'), {
    id: 't0001',
    taskId: 'a',
    rollouts: [1],
  });
  assert.deepEqual(run('training', '--offset', '64', '--limit', '1'), {
    id: 't0065',
    ...rows[64],
    status: 'fail',
    score: 0.34129,
    failedCheckCount: 1,
  });
  assert.equal(run('training', 't0002').score, 0.34129);
  assert.deepEqual(run('training', 'b', '--checks').failedChecks, ['format']);
  assert.deepEqual(run('training', 't0002', '--round', '2', '--checks'), {
    id: 't0002',
    score: 0.12,
    status: 'fail',
    failedChecks: ['field', 'format'],
  });
});
