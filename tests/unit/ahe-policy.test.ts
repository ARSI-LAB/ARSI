import { nativeBundles, writeNativeBundle } from '../helpers/native-bundle.js';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import {
  agentContract,
  agentbenchContract,
  parseFileTree,
  type EditChange,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';

import { Manager } from '../../src/runtime/manager/index.js';
import { object, string, strings } from '../../src/shared/json.js';
import { harnessMeasurement } from '../helpers/ahe.js';
import { execFileSync } from 'node:child_process';

test('AHE uses standard Reflection and requires a validation set', async () => {
  const registry = new Registry();
  await registerBuiltins(registry);
  const sourcePath = resolve('examples/harness/dsh-ahe/recipe.yaml');
  const data = parse(await readFile(sourcePath, 'utf8'));
  data.reflection = false;
  const disabled = await Recipe.fromJSON(data, registry, { sourcePath });
  assert.equal(disabled.reflection, undefined);
  data.reflection = true;
  const enabled = await Recipe.fromJSON(data, registry, { sourcePath });
  assert.equal(enabled.reflection?.plugin, 'reflection.agent');
  assert.deepEqual(enabled.reflection?.targets, {
    proposer: { resources: ['/prompt'] },
  });
  for (const missing of [[], undefined]) {
    if (missing) data.policy.config.dataset.validationTaskIds = missing;
    else delete data.policy.config.dataset.validationTaskIds;
    await assert.rejects(
      Recipe.fromJSON(data, registry, { sourcePath }),
      /validationTaskIds/,
    );
  }
  await registry.dispose();
});

for (const scenario of [
  'validation',
  'no-reflection',
  ...(Object.keys(nativeBundles) as (keyof typeof nativeBundles)[]),
  'resume',
  'baseline',
  'empty-delivery',
  'unchanged-candidate',
  'overlapping-splits',
] as const)
  test('AHE with native plugins: ' + scenario, async (t) => {
    const native = Object.hasOwn(nativeBundles, scenario)
      ? (scenario as keyof typeof nativeBundles)
      : null;
    const disabled =
      native !== null || (scenario !== 'validation' && scenario !== 'resume');

    const interruption = new AbortController();
    const rejected =
      scenario === 'empty-delivery' || scenario === 'unchanged-candidate';
    const early = scenario === 'baseline' || rejected;
    const k = early ? 1 : 2;
    const registry = new Registry();
    await registerBuiltins(registry);
    const root = await mkdtemp(join(tmpdir(), 'arsi-harness-loop-'));
    const manager = new Manager({ registry, rootDirectory: root });
    t.after(async () => {
      await manager.dispose();
      await registry.dispose();
      await rm(root, { recursive: true, force: true });
    });
    const example = resolve('examples/harness/dsh-ahe');
    const bundle = native ? nativeBundles[native] : null;
    const file = bundle?.[0] ?? 'plugins/office-base/prompts/baseline.md';
    const componentLayer = bundle?.[1] ?? 'prompt';
    const baseline = native
      ? join(root, 'baseline')
      : join(example, 'baseline');
    const target = native
      ? join(root, 'target.yaml')
      : join(example, 'target.yaml');
    if (native && bundle) {
      await writeNativeBundle(baseline, native, file, bundle[2] + '\n');
      await writeFile(
        target,
        stringify({
          schemaVersion: 'rsi.target/v1',
          id: 'native-target',
          protected: ['HARNESS_CONTRACT.md', 'bundle.yaml'],
          entries: [
            {
              kind: 'file',
              path: file,
              changes: ['modify'],
              description: 'Native editable layer',
              component: componentLayer,
            },
          ],
        }),
      );
    }
    const line = (id: string) =>
      (native === 'pi' ? '// ' : native ? '# ' : '') + id + '\n';
    const added = line('A') + line('B');

    const skillFile = 'plugins/office-base/skills/inspect-deliverable/SKILL.md';
    const original = await readFile(join(baseline, file), 'utf8');
    const calls: {
      ref: string;
      candidate: string;
      ids: string[];
      generation: number;
    }[] = [];
    const trainingIds = ['train/a', 'train/b', 'train/partial'];
    let baselineRollout = 0;
    const evaluator: OperationDefinition = {
      id: 'test.office-evaluator',
      contract: agentbenchContract,
      configSchema: {},
      async create() {
        return {
          async execute(raw, ctx) {
            const v = object(raw),
              ids = strings(v.taskIds),
              candidate = await ctx.readCandidate(string(v.candidateRef));
            const tree = parseFileTree(
              await ctx.artifacts.readJson(candidate.artifactRef),
            );
            assert.ok(
              !tree.files.some((f) => f.path.includes('change-manifest')),
            );
            const content = Buffer.from(
              tree.files.find((f) => f.path === file)!.base64,
              'base64',
            ).toString();
            const generation = [
              original,
              original + added,
              line('C') + original + line('A'),
            ].indexOf(content);
            assert.ok(generation >= 0);
            const baselineRepeat =
              generation === 0 && ids.includes('train/partial')
                ? baselineRollout++
                : null;
            const grades = ids.map((id) =>
              id === 'val'
                ? generation > 0
                : id === 'train/a'
                  ? generation > 0 || baselineRepeat === 1
                  : id === 'train/b'
                    ? generation !== 1
                    : id !== 'train/partial',
            );
            const partialScore = ids.includes('train/partial')
              ? generation === 0
                ? [0.81, 0.9233][baselineRepeat!]
                : 0.99
              : undefined;
            const ref = await harnessMeasurement(
              ctx,
              candidate.ref,
              ids,
              grades,
              generation,
              ids.map((id) =>
                id === 'train/partial' ? partialScore : undefined,
              ),
            );
            calls.push({ ref, candidate: candidate.ref, ids, generation });
            return { measurementRef: ref };
          },
          async dispose() {},
        };
      },
    };

    let repairRequested = false;
    let reviews = 0,
      edits = 0;
    const cite = {
      taskId: 'train/a',
      rollout: 1,
      attemptId: '1',
      path: 'trajectory.jsonl',
      startLine: 1,
      endLine: 1,
      quote: 'Fee 0.715%',
    };
    function change(id: string): EditChange {
      return {
        changeId: id,
        action: 'modify',
        componentLayer,
        componentIds: [],
        files: [file],

        description: 'Add ' + id,
        rationale: 'Check a visible execution issue',
        whyThisComponent: 'This rule applies across tools',
        patternIds: ['p'],
        expectedBehavior: 'Verify source ' + id,
        expectedOutcome: 'Deliver an accurate fee',
        targetTasks: ['train/a'],
        riskTasks: ['train/b'],
      };
    }
    const agent: OperationDefinition = {
      id: 'test.harness-agent',
      contract: agentContract,
      configSchema: {},
      async create(_config, services) {
        if (scenario === 'resume')
          services.event.on('rsi/policy-step-completed', (e) => {
            if (e.stepPath === 'steps/evolve/iteration-0/next_best')
              interruption.abort(new Error('interrupt after selection'));
          });

        return {
          async execute(raw) {
            const r = object(raw),
              cwd = string(r.cwd);
            const read = (path: string) => readFile(join(cwd, path), 'utf8');
            const json = async (path: string) => JSON.parse(await read(path));
            const names = (
              await readdir(join(cwd, 'context'), {
                recursive: true,
              })
            ).map((name) => name.split(sep).join('/'));
            if (names.includes('evolution/index.json')) {
              reviews++;
              const path = 'candidate/resources/proposer/prompt';
              const prompt = await read(path);
              assert.equal(
                prompt.includes('fixture strategy revision'),
                reviews === 2,
              );
              assert.ok(!names.includes('follow-ups.json'));
              if (reviews === 1)
                await writeFile(
                  join(cwd, path),
                  prompt + '\nfixture strategy revision\n',
                );
              return { text: 'Improve investigation of recurring failures.' };
            }
            if (scenario === 'no-reflection')
              assert.match(
                string(r.message),
                /Read context\/input\.json and context\/execution\/index\.jsonl/,
              );
            for (const name of names) {
              if (!/\.(json|jsonl)$/.test(name)) continue;
              const body = await read('context/' + name);
              if (name !== 'training.json')
                assert.doesNotMatch(body, /0\.8522|0\.8338|0\.9233/);
              assert.doesNotMatch(
                body,
                /"passCount"|"bestCandidateRef"|"scoreStatus"|"scoreDelta"|"continuousScores"|"failedCheckIds"|"passThreshold"|"diagnostics"|private-check-fixture|private thought|"test"|"val"/,
              );
            }
            assert.ok(!names.includes('memory'));
            const index = await read('context/execution/index.jsonl');
            assert.ok(
              !names.includes('request.json') &&
                !names.includes('diagnosis.json'),
            );
            const feedback = await json('context/training.json');
            assert.equal(feedback.k, k);
            assert.doesNotMatch(
              JSON.stringify(feedback),
              /"change"|"recentTrend"|"unstable"|"regressions"|"noPassStreak"/,
            );
            const partial = feedback.tasks[2];
            const startingScore = k === 1 ? 0.81 : (0.81 + 0.9233) / 2;
            assert.deepEqual(
              partial.scoreHistory,
              [startingScore, 0.99].slice(0, feedback.round),
            );
            assert.equal(partial.lastPassRound, null);
            assert.equal(partial.targetedRounds, 0);
            const baseline = feedback.round === 0;
            const expected = baseline
              ? [0.81, 0.9233].slice(0, k)
              : Array<number>(k).fill(0.99);
            assert.ok(
              Math.abs(
                partial.score - expected.reduce((sum, v) => sum + v / k, 0),
              ) < 1e-10,
            );
            assert.equal(partial.status, k === 1 ? 'fail' : 'zeroPass');
            const observed = partial.rollouts ?? [partial];
            assert.deepEqual(
              observed.map((r: { score: number }) => r.score),
              expected,
            );
            assert.ok(
              observed.every(
                (r: { status: string; failedCheckCount: number }) =>
                  r.status === 'fail' && r.failedCheckCount === 1,
              ),
            );
            const checks = await json(
              'tools/data/H' + feedback.round + '-checks.json',
            );
            assert.deepEqual(
              checks.t0003,
              Array.from({ length: k }, () => ['private-check-fixture']),
            );
            assert.deepEqual(
              feedback.tasks.map((task: { id: string }) => task.id),
              ['t0001', 't0002', 't0003'],
            );
            {
              assert.ok(!names.includes('reflection.json'));
              const input = await json('context/input.json');
              const round = input.currentRound + 1;
              assert.deepEqual(Object.keys(input).sort(), [
                'currentRound',
                'edit',
              ]);
              for (const path of [
                'history/index.jsonl',
                'patterns.json',
                'prior-review.json',
                'active-changes.json',
                'manifest-schema.json',
                'patches/index.json',
              ])
                assert.ok(!names.includes(path));
              assert.ok(!(await readdir(cwd)).includes('sources'));
              if (round === 1) {
                assert.ok(
                  feedback.tasks.every((task: object) => !('change' in task)),
                );
              }
              assert.equal(
                (await read('AGENTS.md')).includes('fixture strategy revision'),
                !disabled && round === 2,
              );
              const output = 'delivery/change-manifest.json',
                candidate = 'delivery/candidate/' + file;
              const m = await json(output);
              const rows = index
                .trim()
                .split('\n')
                .map((line) => JSON.parse(line));
              assert.equal(rows.length, round * k * trainingIds.length);
              assert.match(await read('tools/trace.mjs'), /--rollout/);
              assert.ok(
                rows.every(
                  (row) =>
                    row.round < round && trainingIds.includes(row.taskId),
                ),
              );
              assert.ok(rows.some((row) => row.round === input.currentRound));
              if (round === 2) {
                assert.equal(
                  await read('context/history/H0/candidate/' + file),
                  original,
                );
                assert.equal(
                  (await json('context/history/H1/manifest.json')).changes[0]
                    .changeId,
                  'A',
                );
                assert.ok(!names.includes('history/H1/review.json'));
              }
              if (scenario === 'validation' && round === 1) {
                if (!repairRequested) {
                  repairRequested = true;
                  return { text: 'No edits.' };
                }
                assert.match(string(r.message), /change-manifest\.json/);
                assert.equal(calls.length, k + 1);
              }
              if (rejected) {
                if (scenario === 'empty-delivery') m.stopReason = 'No issue';
                else {
                  m.changes = [change('bogus')];
                  m.patterns = [
                    {
                      patternId: 'p',
                      trigger: 'Read a fee',
                      observedFailure: 'Unverified source',
                      citations: [cite],
                      counterEvidence: [],
                    },
                  ];
                }
              } else {
                edits++;
                const pattern = {
                  patternId: 'p',
                  trigger: 'Read a fee',
                  observedFailure: 'Unverified source',
                  citations: [
                    { ...cite, taskId: 't0001', round: input.currentRound },
                  ],
                  counterEvidence: input.currentRound
                    ? [{ ...cite, round: 0 }]
                    : [],
                };
                if (round === 1) {
                  await writeFile(join(cwd, candidate), original + added);
                  m.changes = ['A', 'B'].map((id, i) => ({
                    ...change(id),
                    spans: [
                      {
                        path: file,
                        beforeStart: 2,
                        beforeEnd: 2,
                        afterStart: i + 2,
                        afterEnd: i + 3,
                      },
                    ],
                  }));
                } else {
                  assert.equal(
                    await read('context/history/H1/candidate/' + file),
                    original + added,
                  );
                  const cli = (...args: string[]) =>
                    JSON.parse(
                      execFileSync(
                        process.execPath,
                        ['tools/changes.mjs', ...args],
                        { cwd, encoding: 'utf8' },
                      ),
                    );
                  assert.equal(cli('list').length, 2);
                  assert.equal(cli('diff').files.length, 0);
                  assert.ok(!('patches' in cli('show', 'A')[0]));
                  assert.ok(cli('show', 'A', '--patch')[0].patches.length > 0);
                  cli('revert', 'B', '--dry-run');
                  assert.equal(await read(candidate), original + added);
                  cli(
                    'revert',
                    'B',
                    '--reason',
                    'Interferes with delivery',
                    '--expected-behavior',
                    'Allow valid write',
                    '--expected-outcome',
                    'Complete delivery',
                  );
                  assert.equal(await read(candidate), original + line('A'));
                  Object.assign(m, await json(output));
                  assert.deepEqual(
                    cli('diff').files.map(
                      (entry: { path: string }) => entry.path,
                    ),
                    [file],
                  );
                  assert.equal(cli('diff').from, 'H1');
                  assert.equal(cli('diff', '0', '1').to, 'H1');
                  assert.equal(cli('check').status, 'preflight');
                  const catalog = cli('patterns');
                  assert.equal(catalog[0].trigger, pattern.trigger);
                  assert.equal(
                    catalog[0].observedFailure,
                    pattern.observedFailure,
                  );
                  if (native) {
                    m.changes.push(change('C'));
                    await writeFile(
                      join(cwd, candidate),
                      line('C') + original + line('A'),
                    );
                  } else {
                    // Undo one prompt rule, keep its sibling and move verification to a skill.
                    const skillPath = 'delivery/candidate/' + skillFile;
                    m.changes.push(change('C'), {
                      ...change('D'),
                      files: [skillFile],
                      componentLayer: 'skill',
                      whyThisComponent:
                        'Move the fee verification procedure from the general prompt to the delivery checklist.',
                    });
                    await writeFile(
                      join(cwd, skillPath),
                      (await read(skillPath)) +
                        '\nCompare each delivered fee with its source before reporting completion.\n',
                    );
                    await writeFile(
                      join(cwd, candidate),
                      'C\n' + original + line('A'),
                    );
                  }
                }
                m.patterns = [pattern];
              }
              if (disabled && !rejected && round === 1) {
                const check = () =>
                  execFileSync(
                    process.execPath,
                    ['tools/changes.mjs', 'check'],
                    { cwd, encoding: 'utf8', stdio: 'pipe' },
                  );
                const valid = m.patterns[0].citations[0];
                for (const bad of [
                  { attemptId: 'wrong' },
                  { taskId: 't9999' },
                  { rollout: 3 },
                  { round: 4 },
                  { path: 'unknown.txt' },
                  { quote: 'invented' },
                  { startLine: 2 },
                  { callId: 'wrong' },
                ]) {
                  m.patterns[0].citations = [{ ...valid, ...bad }];
                  await writeFile(join(cwd, output), JSON.stringify(m));
                  assert.throws(check, /patterns\[0\]\.citations\[0\]/);
                }
                m.patterns[0].citations = [valid];
                await writeFile(join(cwd, output), JSON.stringify(m));
                assert.equal(JSON.parse(check()).status, 'preflight');
              }
              await writeFile(join(cwd, output), JSON.stringify(m));
            }
            return { text: 'Complete.' };
          },
          async dispose() {},
        };
      },
    };
    registry.registerOperation(agent);
    registry.registerOperation(evaluator);
    const recipe = parse(await readFile(join(example, 'recipe.yaml'), 'utf8'));
    recipe.reflection = !disabled;
    recipe.watchdog = false;
    recipe.id = 'fixture';
    recipe.bindings.agent = { plugin: agent.id, config: {} };
    recipe.bindings.evaluator = { plugin: evaluator.id, config: {} };
    if (scenario === 'no-reflection') {
      await writeFile(
        join(root, 'task.md'),
        'Read {{inputPath}} and {{evidencePath}}',
      );
      recipe.bindings.proposer = {
        config: { messageTemplates: { default: './task.md' } },
      };
    }
    recipe.application.config.target.schema = target;
    recipe.application.config.baseline.directory = baseline;
    if (native) {
      delete recipe.application.config.verification.slotExports;
    }
    recipe.policy.config.k = k;
    if (scenario === 'baseline') recipe.policy.config.maxRounds = 0;
    recipe.policy.config.dataset = {
      trainTaskIds: trainingIds,
      validationTaskIds:
        scenario === 'overlapping-splits' ? [trainingIds[0]!] : ['val'],
      testTaskIds: !disabled ? ['test'] : [],
    };
    recipe.budget = { operations: 120, elapsedWallMs: 120000 };
    const path = join(root, 'recipe.yaml');
    await writeFile(path, stringify(recipe));
    if (scenario === 'overlapping-splits') {
      await assert.rejects(
        manager.run(path, { id: 'rounds' }),
        /duplicate foreach key/,
      );
      assert.equal(calls.length, 0);
      assert.equal(edits, 0);
      return;
    }
    if (scenario === 'resume') {
      await assert.rejects(
        manager.run(path, { id: 'rounds', signal: interruption.signal }),
        /interrupt after selection/,
      );
      assert.equal(edits, 1);
      assert.equal(reviews, 0);
      assert.equal(calls.length, 2 * (k + 1));
    }
    if (rejected) {
      await assert.rejects(
        manager.run(path, { id: 'rounds' }),
        scenario === 'empty-delivery'
          ? /stopReason/
          : /must match actual changes/,
      );
      assert.equal(calls.length, 2);
      assert.equal(reviews, 0);
      return;
    }
    const run = await manager.run(path, {
      id: 'rounds',
      resume: scenario === 'resume',
    });
    assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
    const out = object(run.output);
    if (early) {
      assert.equal(calls.length, 2);
      assert.equal(edits + reviews, 0);
      assert.equal(out.round, 0);
      assert.equal(out.currentManifestRef, null);
      assert.equal(out.candidateRef, calls[0]!.candidate);
      assert.equal(out.currentCandidateRef, out.candidateRef);
      assert.deepEqual(out.bestTrainMeasurementRefs, [calls[0]!.ref]);
      return;
    }
    assert.equal(repairRequested, scenario === 'validation');
    assert.equal(edits, 2);
    const currentEdit = object(
      await manager.artifacts.readJson(string(out.currentManifestRef)),
    );
    assert.equal(currentEdit.candidateRef, out.currentCandidateRef);
    assert.ok(Array.isArray(currentEdit.changes));
    assert.equal(typeof currentEdit.patchSetRef, 'string');
    assert.ok(!('manifestRef' in currentEdit));
    const firstEdit = object(
      await manager.artifacts.readJson(string(currentEdit.previousManifestRef)),
    );
    assert.equal(currentEdit.parentCandidateRef, firstEdit.candidateRef);
    assert.equal(firstEdit.previousManifestRef, null);
    assert.deepEqual(
      new Set(strings(out.currentTrainMeasurementRefs)),
      new Set(
        calls
          .filter((c) => c.generation === 2 && c.ids.includes(trainingIds[0]!))
          .map((c) => c.ref),
      ),
    );
    if (disabled) {
      assert.equal(reviews, 0);
      assert.equal(calls.length, 3 * (k + 1));
      assert.equal(out.round, 2);
      assert.equal(typeof out.bestValidationScore, 'number');
      assert.equal(out.testMeasurementRef, null);
      return;
    }
    assert.equal(reviews, 2);
    {
      assert.equal(out.candidateRef, calls[3]!.candidate);
      assert.equal(out.currentCandidateRef, calls[6]!.candidate);
      assert.equal(out.bestValidationMeasurementRef, calls[5]!.ref);
      assert.deepEqual(
        out.bestTrainMeasurementRefs,
        calls.slice(3, 5).map((c) => c.ref),
      );
      assert.equal(out.testMeasurementRef, calls[9]!.ref);
      assert.deepEqual(
        calls.map((c) => [c.generation, c.ids]),
        [
          ...[0, 1, 2].flatMap((n) => [
            [n, trainingIds],
            [n, trainingIds],
            [n, ['val']],
          ]),
          [1, ['test']],
        ],
      );
    }
  });
