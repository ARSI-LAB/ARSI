import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import { memoryDefinition } from '../../src/plugins/memory-agent/index.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { FileArtifacts, FileFacts } from '../../src/runtime/storage/index.js';
import { Policy } from '../../src/runtime/policy/index.js';
import { object, string } from '../../src/shared/json.js';
import { validate } from '../../src/shared/schema.js';
import { runResourceEditor } from '../fixtures/resource-editing.js';

async function loadWikiPolicy(t: TestContext): Promise<Policy> {
  const registry = new Registry();
  t.after(() => registry.dispose());
  await registerBuiltins(registry);
  return Policy.load('src/policies/wikiskill/policy.yaml', registry);
}

test('memory receives authorized training evidence, persists Wiki and releases its workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-wiki-memory-'));
  const artifacts = new FileArtifacts(join(root, 'artifacts'));
  const registry = new Registry();
  try {
    const prompt = join(root, 'prompt.md');
    await writeFile(prompt, 'Record observed training feedback.');
    const sourcePath = 'context/evolution/training-summary.json';
    const summary = JSON.stringify({ measurements: [] });
    const facts = new FileFacts(join(root, 'facts'));
    await facts.write('evidence-views', 'window', {
      experimentId: 'experiment',
      view: 'evolution-observations/v1',
      moduleKind: 'memory',
      evidenceView: 'training-summary',
      index: { calls: ['training'] },
      files: { [sourcePath]: summary },
    });
    const input = {
      parentVersionRef: null,
      resourceRef: null,
      goal: 'Maintain Wiki.',
      evidenceRefs: ['window'],
      editConstraints: {},
    };
    validate(memoryDefinition.contract.input_schema, input);
    let calls = 0;
    const services: RuntimeContext = new RuntimeContext().extend({
      rootDirectory: root,
      dataDirectory: root,
      artifacts,
      facts,
      invokeAgent: async (_binding, request) =>
        runResourceEditor(context.extend(services), request, async (cwd) => {
          const supplied = object(
            JSON.parse(await readFile(join(cwd, 'context/input.json'), 'utf8')),
          );
          assert.equal(supplied.evidenceIndex, 'context/evolution/index.json');
          assert.equal(supplied.evidenceView, 'training-summary');
          assert.equal(await readFile(join(cwd, sourcePath), 'utf8'), summary);
          if (++calls !== 1) return 'Already recorded.';
          await mkdir(join(cwd, 'candidate/wiki'));
          await writeFile(
            join(cwd, 'candidate/wiki/index.md'),
            'Rejected trial; retain existing skill.',
          );
          return 'Recorded feedback.';
        }),
    });
    const context: RuntimeContext = new RuntimeContext().extend({
      experimentId: 'experiment',
      callId: 'remember',
      bindingId: 'memory',
      idempotencyKey: 'remember',
      directory: root,
      signal: new AbortController().signal,
      cleanup: new AbortController().signal,
    });
    registry.registerOperation(memoryDefinition);
    const memory = await registry
      .get('memory.agent')
      .create({ prompt }, services);
    try {
      const updated = object(
        await memory.execute(input, context.extend(services)),
      );
      validate(memoryDefinition.contract.output_schema, updated);
      assert.equal(updated.status, 'updated');
      const snapshot = join(root, 'snapshot');
      await artifacts.materialize(string(updated.resourceRef), snapshot);
      assert.equal(
        await readFile(join(snapshot, 'wiki/index.md'), 'utf8'),
        'Rejected trial; retain existing skill.',
      );
      const retained = object(
        await memory.execute(
          { ...input, resourceRef: updated.resourceRef! },
          context.extend(services),
        ),
      );
      assert.equal(retained.status, 'no-change');
      assert.equal(retained.resourceRef, updated.resourceRef);
      assert.equal(retained.changeRef, null);
      assert.deepEqual(await artifacts.readJson(string(updated.changeRef)), {
        before: null,
        after: updated.resourceRef,
        edits: [
          {
            path: 'wiki/index.md',
            content: 'Rejected trial; retain existing skill.',
          },
        ],
      });
      services.invokeAgent = async (_binding, request) =>
        runResourceEditor(context.extend(services), request, async (cwd) => {
          await writeFile(join(cwd, sourcePath), 'Tampered evidence copy.');
          return 'Changed only the evidence copy.';
        });
      const ignored = await memory.execute(
        { ...input, resourceRef: updated.resourceRef! },
        context.extend(services),
      );
      assert.equal(object(ignored).status, 'no-change');
      assert.equal(
        await readFile(join(snapshot, 'wiki/index.md'), 'utf8'),
        'Rejected trial; retain existing skill.',
      );
      services.invokeAgent = async (_binding, request) =>
        runResourceEditor(context.extend(services), request, async (cwd) => {
          await mkdir(join(cwd, 'candidate/context/evolution'), {
            recursive: true,
          });
          await writeFile(
            join(cwd, 'candidate', sourcePath),
            'Tampered evidence.',
          );
          return 'Tried to publish a copy of the evidence as Memory.';
        });
      await assert.rejects(
        memory.execute(
          { ...input, resourceRef: updated.resourceRef! },
          context.extend(services),
        ),
        /read-only/,
      );
      const shadow = await artifacts.putJson({
        kind: 'file-tree',
        files: [
          {
            path: sourcePath,
            mode: 420,
            base64: Buffer.from('Shadowed source.').toString('base64'),
          },
        ],
      });
      await assert.rejects(
        memory.execute(
          { ...input, resourceRef: shadow },
          context.extend(services),
        ),
        /shadows/,
      );
      assert.ok(
        !(await readdir(root)).some((name) =>
          name.startsWith('fixture-editor-'),
        ),
      );
    } finally {
      await memory.dispose();
    }
  } finally {
    await registry.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('WikiSkill skips no-change evaluation, retains the incumbent across rejection, stops at target and resumes without repeated calls', async (t) => {
  const policy = await loadWikiPolicy(t);
  const scores: Record<string, number> = { h0: 0.5, c1: 0.8, c2: 0.7, c3: 1 };
  const measurements = new Map<string, { candidate: string; score: number }>();
  const evaluations: JsonObject[] = [];
  const parents: string[] = [];
  let checkpoint: JsonObject = {};
  let proposals = 0;
  const input = { candidateRef: 'h0' };
  const config = {
    maxRounds: 8,
    stopAtScore: 1,
    dataset: {
      trainTaskIds: ['train'],
      validationTaskIds: ['val'],
      testTaskIds: ['test'],
    },
  };
  const options = {
    application: {},
    context: new RuntimeContext().extend({
      signal: new AbortController().signal,
    }),
    checkpoint: async (value: JsonObject) => {
      checkpoint = value;
    },

    invoke: async (name: string, raw: unknown): Promise<JsonObject> => {
      const value = object(raw);
      if (name === 'evaluator') {
        evaluations.push(value);
        const ref = `m${evaluations.length}`;
        const candidate = string(value.candidateRef);
        measurements.set(ref, { candidate, score: scores[candidate]! });
        return { measurementRef: ref };
      }
      if (name === 'proposer') {
        parents.push(string(value.parent));
        assert.equal(Object.hasOwn(value, 'memoryRef'), false);
        const index = proposals++;
        return {
          status: index === 0 ? 'no-change' : 'created',
          candidateRef: index === 0 ? value.parent! : `c${index}`,
          diffRef: index === 0 ? null : `diff${index}`,
          rationale: index === 0 ? 'No useful edit.' : `Try skill ${index}.`,
        };
      }
      assert.equal(name, 'selector');
      const before = measurements.get(string(value.incumbentMeasurementRef))!;
      const after = measurements.get(string(value.candidateMeasurementRef))!;
      const accepted = after.score > before.score;
      return {
        accepted,
        candidateFeasible: true,
        selectedCandidateRef: accepted ? after.candidate : before.candidate,
        measurementRef: accepted
          ? value.candidateMeasurementRef!
          : value.incumbentMeasurementRef!,
        decisionRef: 'decision',
        reason: accepted ? 'Improved.' : 'Retain incumbent.',
        metric: 'meanReward',
        incumbentValue: before.score,
        candidateValue: after.score,
        selectedValue: accepted ? after.score : before.score,
      };
    },
  };
  const output = object(
    await policy.execute({ input: input, config: config, ...options }),
  );
  assert.equal(proposals, 4);
  assert.deepEqual(parents, ['h0', 'h0', 'c1', 'c1']);
  assert.equal(evaluations.length, 9);
  assert.deepEqual(evaluations.at(-1), {
    candidateRef: 'c3',
    taskIds: ['test'],
  });
  assert.equal(output.candidateRef, 'c3');
  assert.equal(Object.hasOwn(output, 'memoryRef'), false);
  assert.equal(output.testMeasurementRef, 'm9');
  const restored = await policy.execute({
    input: input,
    config: config,
    ...options,
    restore: checkpoint,
    invoke: async () => {
      throw new Error('Completed calls must not repeat');
    },
  });
  assert.deepEqual(restored, output);
});

test('WikiSkill full-score baseline stops only with an explicit threshold', async (t) => {
  const policy = await loadWikiPolicy(t);
  for (const threshold of [1, null]) {
    let trains = 0;
    const result = object(
      await policy.execute({
        input: { candidateRef: 'h0' },
        config: {
          maxRounds: 2,
          stopAtScore: threshold,
          dataset: {
            trainTaskIds: ['train'],
            validationTaskIds: ['val'],
            testTaskIds: [],
          },
        },
        application: {},
        context: new RuntimeContext().extend({
          signal: new AbortController().signal,
        }),
        checkpoint: async () => {},

        invoke: async (name, raw): Promise<JsonObject> => {
          const value = object(raw);
          if (name === 'evaluator') {
            if ((value.taskIds as string[])[0] === 'train') trains++;
            return { measurementRef: 'm1' };
          }
          if (name === 'selector')
            return {
              accepted: false,
              candidateFeasible: true,
              selectedCandidateRef: 'h0',
              measurementRef: 'm1',
              decisionRef: 'd',
              reason: 'Tie.',
              metric: 'meanReward',
              incumbentValue: 1,
              candidateValue: 1,
              selectedValue: 1,
            };
          return {
            status: 'no-change',
            candidateRef: 'h0',
            diffRef: null,
            rationale: 'No edit.',
          };
        },
      }),
    );
    assert.equal(trains, threshold === null ? 2 : 0);
    assert.equal(result.candidateRef, 'h0');
    assert.equal(result.testMeasurementRef, null);
  }
});
