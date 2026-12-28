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

import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  RuntimeContext,
  agentContract,
  agentbenchContract,
  proposerContract,
  type JsonObject,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { object, string } from '../../src/shared/json.js';
import {
  managerFixture,
  measurementFixture,
} from '../helpers/manager-fixture.js';
import { harnessVerifierDefinition } from '../../src/plugins/verifier-harness/index.js';
import { parallel } from '../../src/plugins/verifier-harness/agent.js';
import {
  checkRatings,
  loadRubric,
  transitions,
} from '../../src/plugins/verifier-harness/rubric.js';
import {
  configSchema,
  criteria,
  diagnosisSchema,
  type VerifierConfig,
} from '../../src/plugins/verifier-harness/schema.js';
import { parseConfig, validate } from '../../src/shared/schema.js';
import { readRun } from '../../src/plugins/verifier-harness/evidence.js';

const policy = `import {definePolicy} from 'arsi/policy';
export default definePolicy({
 id:'policy.verify',
 require:{grader:'contract.agentbench',diagnose:'contract.verifier',cheap:'contract.agent',propose:'contract.proposer'},
 configSchema:{type:'object',properties:{dataset:{type:'object',properties:{trainTaskIds:{type:'array',items:{type:'string'}}},required:['trainTaskIds']}},required:['dataset']},
 async run(ctx){
 const parent=ctx.application.initialCandidate;
 const original=(await ctx.invoke('grader',{candidateRef:parent,taskIds:['task']})).measurementRef;
 const proposal=await ctx.invoke('propose',{parent,goal:'Try a workflow',evidenceRefs:[original]});
 if(proposal.status!=='created')throw new Error('Missing candidate');
 const candidateRef=proposal.candidateRef;
 const run=async()=> (await ctx.invoke('grader',{candidateRef,taskIds:['task']})).measurementRef;
 const one=await run();
 const two=await run();
 const goal='Fix spreadsheets';
 const v=await ctx.invoke('diagnose',{subject:{candidateRef,measurementRefs:[one,two]},comparisons:{parent:{candidateRef:parent,measurementRefs:[original]}},goal});
 const trainingAnalysis=v.trainingAnalysis;
 await ctx.invoke('propose',{parent:candidateRef,goal,evidenceRefs:trainingAnalysis.evidenceRefs,observations:{trainingAnalysis}});
 return {reportRef:v.reportRef};
 }
});`;

test('Behavior grades require visible evidence and unknown comparisons stay unassessed', async () => {
  const settings = parseConfig<VerifierConfig>(configSchema, {
    agentRef: 'reviewer',
  });
  const rubric = await loadRubric(settings.rubric);
  assert.deepEqual(rubric, criteria);
  assert.equal(Object.keys(rubric).length, 10);
  const clean = {
    completion: 'Done',
    issues: [],
    limitations: [],
    preserve: [],
  };
  assert.throws(() => validate(diagnosisSchema(rubric), clean), /ratings/);
  const disabled = await loadRubric({ ...settings.rubric, enabled: false });
  validate(diagnosisSchema(disabled), clean);
  assert.throws(
    () =>
      parseConfig(configSchema, {
        agentRef: 'a',
        rubric: { dimensions: ['invalid'] },
      }),
    /dimensions/,
  );
  assert.throws(
    () => checkRatings({ verification: { grade: 'pass' } }, [1]),
    /requires evidence/,
  );
  assert.throws(
    () => checkRatings({ verification: { grade: 'partial', steps: [2] } }, [1]),
    /displayed steps/,
  );
  assert.throws(
    () => checkRatings({ verification: { grade: 'fail', issue: 1 } }, [1], []),
    /evidence-backed/,
  );
  assert.throws(
    () => checkRatings({ verification: { grade: 'unknown', steps: [1] } }, [1]),
    /omit references/,
  );
  const changes = transitions(
    {
      a: { grade: 'unknown' },
      b: { grade: 'fail' },
      c: { grade: 'pass' },
      d: { grade: 'not-applicable' },
    },
    {
      a: { grade: 'pass' },
      b: { grade: 'partial' },
      c: { grade: 'pass' },
      d: { grade: 'fail' },
    },
  );
  assert.deepEqual(
    changes.map((t) => t.change),
    ['unassessed', 'improved', 'unchanged', 'unassessed'],
  );
});

test('DSH recovers only the opening ATIF user prompt and keeps native session steps', async () => {
  const config = parseConfig<VerifierConfig>(configSchema, {
    agentRef: 'reviewer',
  });
  const doc = {
    schema_version: 'ATIF-v1.7',
    session_id: 'selected',
    agent: { name: 'dsh' },
    extra: { task_id: 'x', native_events: ['PRIVATE'] },
    steps: [
      { source: 'system', message: 'PRIVATE', extra: { type: 'start' } },
      { source: 'user', message: 'Reconcile the totals' },
      { source: 'agent', message: 'PRIVATE', reasoning_content: 'PRIVATE' },
      { source: 'user', message: 'PRIVATE' },
    ],
  };
  const ctx = new RuntimeContext().extend({
    async readMeasurement() {
      return { comparisonKey: 'test', coverage: 'complete' };
    },
    async readEvidence(): Promise<JsonObject> {
      return {
        measurements: [
          {
            items: [{ id: 'x', evaluation: { attemptId: 'selected' } }],
            entries: [
              {
                kind: 'trajectory',
                itemId: 'x',
                attemptId: 'selected',
                files: [
                  { path: 'raw', source: { path: 'session.jsonl' } },
                  { path: 'doc', source: { path: 'trajectory.json' } },
                ],
              },
            ],
          },
        ],
        files: {
          raw: JSON.stringify({ type: 'tool_call', tool: 'reopen' }),
          doc: JSON.stringify(doc),
        },
      };
    },
  });
  const read = () => readRun(ctx, 'm', config.rollout);
  const run = (await read()).tasks.get('x')!;
  assert.equal(run.evidence.taskPrompt, 'Reconcile the totals');
  assert.equal(run.facts.toolCalls, 1);
  assert.doesNotMatch(JSON.stringify(run.evidence), /PRIVATE/);
  doc.session_id = 'other';
  await assert.rejects(read(), /Missing public task prompt/);
  doc.session_id = 'selected';
  doc.extra.task_id = 'other';
  await assert.rejects(read(), /Missing public task prompt/);
  doc.extra.task_id = 'x';
  doc.steps.splice(1, 1);
  await assert.rejects(read(), /Missing public task prompt/);
});

test('A constrained trajectory keeps the failure, retry, skill and verification with original step numbers', async () => {
  const config = parseConfig<VerifierConfig>(configSchema, {
    agentRef: 'reviewer',
    rollout: {
      maxEvidenceBytes: 4096,
      trajectory: { toolResults: 'errors-only' },
    },
  });
  const noise = Array.from({ length: 50 }, () => ({
    type: 'text',
    text: 'routine '.repeat(16),
  }));
  const events = [
    ...noise,
    { type: 'status', phase: 'step_start' },
    {
      type: 'tool_call',
      tool: 'bash',
      callId: 'x',
      input: { command: 'run untested' },
    },
    {
      type: 'tool_result',
      callId: 'x',
      status: 'error',
      result: 'MISSING_COLUMN',
    },
    {
      type: 'tool_call',
      tool: 'bash',
      callId: 'y',
      input: { command: 'recover' },
    },
    {
      type: 'tool_result',
      callId: 'y',
      status: 'completed',
      result: 'PRIVATE_RETURN',
    },
    { type: 'tool_call', tool: 'skill', input: { path: 'reconcile/SKILL.md' } },
    {
      type: 'tool_call',
      tool: 'bash',
      input: { command: 'verify ' + 'x'.repeat(5000) + ' FINAL_ASSERT' },
    },
    ...noise,
  ];
  const ctx = new RuntimeContext().extend({
    async readMeasurement() {
      return { comparisonKey: 'test', coverage: 'complete' };
    },
    async readEvidence(): Promise<JsonObject> {
      return {
        measurements: [
          {
            items: [
              {
                id: 'x',
                evaluation: {
                  attemptId: 'selected',
                  checks: [],
                  diagnostics: [],
                },
              },
            ],
            entries: [
              {
                kind: 'trajectory',
                itemId: 'x',
                taskInput: true,
                files: [{ path: 'prompt' }],
              },
              {
                kind: 'trajectory',
                itemId: 'x',
                attemptId: 'other',
                files: [{ path: 'wrong' }],
              },
              {
                kind: 'trajectory',
                itemId: 'x',
                attemptId: 'selected',
                files: [{ path: 'session' }],
              },
            ],
          },
        ],
        files: {
          prompt: 'Keep this task',
          wrong: 'Wrong attempt',
          session: events.map((e) => JSON.stringify(e)).join('\n'),
        },
      };
    },
  });
  const run = (await readRun(ctx, 'm', config.rollout)).tasks.get('x')!;
  const text = JSON.stringify(run.evidence);
  for (const match of [
    'Keep this task',
    'MISSING_COLUMN',
    'recover',
    'SKILL.md',
    'FINAL_ASSERT',
    'run untested',
  ])
    assert.ok(text.includes(match), match);
  assert.doesNotMatch(text, /step_start|PRIVATE_RETURN|Wrong attempt/);
  assert.ok([52, 53, 54, 56, 57].every((step) => run.steps.includes(step)));
  assert.equal(object(run.evidence.trace).filtered, 1);
  assert.ok(Number(object(run.evidence.trace).omitted) > 0);
  assert.equal(run.facts.toolCalls, 4);
});

function plugin(
  id: string,
  contract: OperationDefinition['contract'],
  execute: Awaited<ReturnType<OperationDefinition['create']>>['execute'],
): OperationDefinition {
  return {
    id,
    contract,
    configSchema: { type: 'object' },
    async create() {
      return { execute, async dispose() {} };
    },
  };
}
async function verify(
  mode: 'ok' | 'protected' | 'missing' | 'tamper' | 'mismatch',
) {
  let n = 0,
    agents = 0;
  let delivered: JsonObject | undefined;
  const grader = plugin(
    'fixture.grader',
    agentbenchContract,
    async (raw, ctx) => {
      const m = await measurementFixture(ctx);
      const index = object(
        await ctx.artifacts.readJson(string(m.evidenceIndexRef)),
      );
      const entry = object(Array.isArray(index.entries) && index.entries[0]);
      const score = n++ === 0 ? 1 : 0.5;
      const events = [
        {
          type: 'start',
          data:
            mode === 'ok' && n === 3 ? { prompt: 'Build a pivot table' } : {},
        },
        {
          type: 'tool_call',
          data: { tool: 'shell', command: score === 1 ? 'verify' : 'write' },
        },
        {
          type: 'tool_result',
          data: {
            result: '表📄'.repeat(100) + 'TOOL_CONTENT',
            status: 'completed',
          },
        },
        { type: 'thinking', data: { text: 'HIDDEN_REASONING' } },
      ];
      entry.artifactRef = await ctx.artifacts.putJson({
        text: events.map((e) => JSON.stringify(e)).join('\n'),
      });
      if (mode !== 'missing' && !(mode === 'ok' && n === 3)) {
        index.entries = [
          {
            ...entry,
            id: 'task/task-input',
            artifactRef: await ctx.artifacts.putJson({
              event: 'task-input',
              text:
                mode === 'mismatch' && n === 1
                  ? 'Different question'
                  : 'Build a pivot table',
            }),
          },
          entry,
        ];
      }
      const items = object(await ctx.artifacts.readJson(string(m.itemsRef)));
      const item = object(Array.isArray(items.items) && items.items[0]);
      object(object(object(item.metrics).score).value).value = score;
      item.comparisonKey = 'same';
      const source = { artifactRef: entry.artifactRef, pointer: '' };
      item.evaluation = {
        schemaId: 'rsi.evaluation-feedback/v1',
        schemaDigest: 'a'.repeat(64),
        artifactRef: await ctx.artifacts.putJson({
          schemaVersion: 'rsi.evaluation-feedback/v1',
          itemId: 'task',
          attemptId: null,
          executionStatus: 'completed',
          scoreStatus: 'valid',
          passed: score === 1,
          primaryReward: 'score',
          passThreshold: 1,
          checks: [
            {
              id: 'pivot',
              status: score === 1 ? 'pass' : 'fail',
              score,
              reason: 'Pivot layout',
              source,
            },
          ],
          checksComplete: true,
          diagnostics: [],
          truncated: false,
          source,
        }),
      };
      m.comparisonKey = 'same';
      m.candidateRef = string(object(raw).candidateRef);
      m.itemsRef = await ctx.artifacts.putJson(items);
      m.evidenceIndexRef = await ctx.artifacts.putJson(index);
      return { measurementRef: await ctx.recordMeasurement(m) };
    },
  );
  const agent = plugin('fixture.cheap', agentContract, async (raw, ctx) => {
    agents++;
    const msg = string(object(raw).message);
    const issue = {
      problem: 'Missing validation',
      observation: 'Only wrote',
      hypothesis: 'No reopen step',
      direction: 'Reopen',
      confidence: 'medium',
      steps: [2],
      checkIds: ['C1'],
    };
    if (msg.includes('Group equivalent')) {
      await ctx.callAgentTool('submit_clusters', {
        clusters: [
          {
            problem: issue.problem,
            direction: issue.direction,
            members: [0, 1, 2, 3],
          },
        ],
      });
    } else {
      assert.match(msg, /Independent recalculation/);
      assert.match(msg, /"id":"C1"/);
      assert.match(msg, /"label":"pivot"/);
      assert.match(msg, /Build a pivot table/);
      assert.match(msg, /Pivot layout/);
      assert.match(msg, /write/);
      assert.match(msg, /"score":0.5/);
      assert.doesNotMatch(msg, /TOOL_CONTENT|HIDDEN_REASONING/);
      assert.ok(msg.includes('"preview":"' + '表📄'.repeat(100) + '"'));
      assert.match(msg, /"truncated":true/);
      if (msg.includes('Compare the same')) {
        assert.match(msg, /verify/);
        assert.match(msg, /SKILL.md/);
        assert.match(msg, /"afterGrades"/);
        assert.equal(msg.split('Build a pivot table').length, 2);
        await ctx.callAgentTool('submit_difference', {
          ratings: {
            verification: { grade: 'pass', steps: [2] },
            recovery: { grade: 'not-applicable' },
            formula: { grade: 'unknown' },
          },
          observation: 'Skipped validation',
          cause: 'Missing step',
          action: 'refine',
          beforeSteps: [2],
          afterSteps: [2],
          hypothesisStatus: 'uncertain',
          direction: 'Reopen',
        });
      } else {
        assert.match(
          JSON.stringify(
            await ctx.callAgentTool('read_rollout_evidence', { step: 3 }),
          ),
          /TOOL_CONTENT/,
        );
        await ctx.callAgentTool('submit_rollout', {
          ratings: {
            verification: { grade: 'fail', issue: 1 },
            recovery: { grade: 'not-applicable' },
            formula: { grade: 'unknown' },
          },
          completion: 'Partial',
          issues: [issue, issue],
          limitations: [],
          preserve: [],
        });
      }
    }
    return { text: 'Submitted' };
  });
  const proposer = plugin(
    'fixture.propose',
    proposerContract,
    async (raw, ctx): Promise<JsonObject> => {
      if (!object(raw).observations) {
        const diffRef = await ctx.artifacts.putJson({
          kind: 'file-tree',
          files: [
            {
              path: 'SKILL.md',
              mode: 420,
              base64: Buffer.from('Write cells').toString('base64'),
            },
          ],
        });
        return {
          status: 'created',
          candidateRef: await ctx.recordCandidate(
            diffRef,
            string(object(raw).parent),
          ),
          diffRef,
          rationale: 'Changed skill',
        };
      }
      delivered = object(object(object(raw).observations).trainingAnalysis);
      const receipt = await ctx.facts.read(
        'calls',
        string(delivered.sourceCallId),
      );
      const report = object(
        await ctx.artifacts.readJson(string(object(receipt.output).reportRef)),
      );
      assert.deepEqual(report.trainingAnalysis, delivered);
      const behavior = object(
        Array.isArray(report.behavior) && report.behavior[0],
      );
      assert.equal(behavior.dimension, 'verification');
      assert.equal(behavior.assessed, 2);
      assert.equal(behavior.regressions, 1);
      assert.equal(object(behavior.counts).fail, 2);
      assert.equal(
        object(Array.isArray(report.behavior) && report.behavior[2]).assessed,
        0,
      );
      assert.match(
        JSON.stringify(delivered.previousAttempts),
        /verification 2\/0\/2/,
      );
      assert.match(
        JSON.stringify(delivered.recommendedDirections),
        /verification/,
      );
      assert.deepEqual(report.stability, [
        {
          taskId: 'task',
          n: 2,
          missing: 0,
          mean: 0.5,
          min: 0.5,
          max: 0.5,
          repeated: true,
        },
      ]);
      assert.equal(
        object(Array.isArray(report.top) && report.top[0]).impact,
        0.5,
      );
      assert.equal(
        object(Array.isArray(report.comparisons) && report.comparisons[0])
          .unpaired,
        1,
      );
      assert.doesNotMatch(
        JSON.stringify(report),
        /TOOL_CONTENT|HIDDEN_REASONING/,
      );
      return {
        status: 'no-change',
        candidateRef: object(raw).parent!,
        diffRef: null,
        rationale: 'Test',
      };
    },
  );
  const fixture = await managerFixture(async () => ({}), {
    plugins: [agent, grader, proposer],
    register(registry) {
      registry.registerOperation(harnessVerifierDefinition);
    },
  });
  try {
    const root = fixture.manager.rootDirectory;
    await writeFile(
      join(root, 'office.yaml'),
      'dimensions:\n  - id: formula\n    criterion: Independent recalculation\n',
    );
    await writeFile(
      join(root, 'policy.ts'),
      mode === 'tamper'
        ? policy.replace(
            'const trainingAnalysis=v.trainingAnalysis;',
            "const trainingAnalysis={...v.trainingAnalysis,previousAttempts:['forged']};",
          )
        : policy,
    );
    await writeFile(
      join(root, 'recipe.yaml'),
      JSON.stringify({
        schemaVersion: 'rsi.recipe/v1',
        id: 'test',
        watchdog: false,
        memory: false,
        reflection: false,
        application: { plugin: 'test.application' },
        policyExecution: { trust: 'cooperative' },
        policy: {
          file: './policy.ts',
          config: {
            dataset: {
              trainTaskIds: [mode === 'protected' ? 'other' : 'task'],
            },
          },
        },
        bindings: {
          grader: { plugin: grader.id },
          cheap: { plugin: agent.id },
          diagnose: {
            plugin: 'verifier.harness',
            config: {
              agentRef: 'cheap',
              aggregation: { topK: 1 },
              rubric: {
                dimensions: ['verification', 'recovery'],
                extensions: ['./office.yaml'],
              },
            },
          },
          propose: { plugin: proposer.id },
        },
      }),
    );
    if (mode === 'ok') {
      const result = await fixture.run();
      assert.ok(delivered, JSON.stringify(result));
      assert.equal(agents, 4);
      assert.match(JSON.stringify(delivered.failureClusters), /2\/2 rollouts/);
      assert.match(
        JSON.stringify(delivered.failureClusters),
        /steps 2 checks pivot/,
      );
      assert.match(
        JSON.stringify(delivered.previousAttempts),
        /Insufficient repeats/,
      );
      assert.match(
        JSON.stringify(delivered.severeRegressions),
        /Skipped validation/,
      );
      assert.match(JSON.stringify(delivered.recurringFailures), /task/);
    } else {
      await assert.rejects(
        fixture.run(),
        mode === 'protected'
          ? /protected split/
          : mode === 'mismatch'
            ? /matching conditions/
            : mode === 'missing'
              ? /Missing public task prompt/
              : /unverified trainingAnalysis/,
      );
      assert.equal(delivered, undefined);
      if (mode !== 'tamper') assert.equal(agents, 0);
    }
  } finally {
    await fixture.dispose();
  }
}
for (const mode of [
  'ok',
  'missing',
  'protected',
  'tamper',
  'mismatch',
] as const)
  test('Harness verifier through TypeScript Policy and Manager: ' + mode, () =>
    verify(mode),
  );

test('Cancellation drains in-flight diagnoses and prevents further Agent calls', async () => {
  const controller = new AbortController();
  const context = new RuntimeContext().extend({ signal: controller.signal });
  const finished: number[] = [];
  const batch = parallel([1, 2, 3], 2, context, async (item, scope) => {
    await new Promise<void>((resolve) =>
      scope.signal.addEventListener('abort', () => resolve(), { once: true }),
    );
    finished.push(item);
  });
  controller.abort(new Error('Stopped verification'));
  await assert.rejects(batch, /Stopped verification/);
  assert.deepEqual(finished, [1, 2]);
});
