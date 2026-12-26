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

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  RuntimeContext,
  type JsonObject,
  type AgentInput,
} from '../../src/contracts/index.js';
import type { HarnessEvidenceRequest } from '../../src/contracts/runtime/services.js';
import { FileArtifacts } from '../../src/runtime/storage/index.js';
import { object, string } from '../../src/shared/json.js';
import { compileSchema } from '../../src/shared/schema.js';
import { availableAgentTools } from '../../src/shared/agent-delivery.js';
import { managedAgentOperation } from '../../src/runtime/services/agent-execution/task.js';
import { agentFixture } from '../helpers/agent-delivery.js';
import {
  prepareHarnessEvidence,
  type HarnessScope,
} from '../../src/runtime/manager/harness-evidence.js';
import {
  evidenceRoot,
  indexHarnessEvidence,
  parseHarnessIndex,
} from '../../src/plugins/shared/evaluator-adapter/evidence-index.js';
import type { EvidenceApi } from '../../src/plugins/shared/evaluator-adapter/evidence-sdk.js';
import {
  activeTools,
  runtimeTools,
  type RuntimeTools,
} from '../../src/runtime/services/agent-execution/runtime-tools.js';
import {
  composeEvidenceReader,
  evidenceReader,
} from '../../src/runtime/services/agent-execution/evidence-tool.js';
import { proposerEvidence } from '../../src/plugins/proposer-agent/harness.js';
import { skillInput } from '../../src/plugins/proposer-agent/skill.js';

const train: HarnessEvidenceRequest = {
  view: 'training-summary',
  mode: 'query',
  focus: 'quality',
  agentRef: 'agent',
  textOnly: false,
};
const execution: HarnessEvidenceRequest = { ...train, view: 'execution' };
const request: AgentInput = {
  message: 'edit',
  cwd: 'workspace',
  capture: ['candidate'],
};
const unused = async (): Promise<never> => {
  throw new Error('unexpected service');
};

async function fixture(t: TestContext, pass = false) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'arsi-harness-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const controller = new AbortController();
  const artifacts = new FileArtifacts(dir);
  const ids = ['one', 'two', 'three', 'four', 'five'];
  const experimentId = 'exp.1',
    callId = 'proposal',
    bindingId = 'proposer',
    candidateRef = 'candidate-1';
  const ref = 'measurement-1',
    evalId = 'call-1';
  const directory = join(
    dir,
    'experiments',
    experimentId,
    'traces',
    evalId,
    'attempts',
    'retry1',
  );
  const runDirectory = join(directory, 'sdk', 'run-1');
  await mkdir(runDirectory, { recursive: true });
  const receipt: JsonObject = {
    experimentId,
    bindingId,
    status: 'running',
    pluginId: 'proposer.agent',
    input: { parent: candidateRef, evidenceRefs: [ref] },
  };
  const evaluation: JsonObject = {
    experimentId,
    bindingId: 'evaluator',
    attemptId: 'retry1',
    status: 'succeeded',
    pluginId: 'evaluator.agentbench',
    input: { candidateRef, taskIds: ids },
    output: { measurementRef: ref },
  };
  const facts: Record<string, JsonObject> = {
    [callId]: receipt,
    [evalId]: evaluation,
  };
  const run = { runId: 'run-1', units: ids.map((id) => ({ id })) };
  const m: JsonObject = {
    experimentId,
    ref,
    callId: evalId,
    candidateRef,
    status: 'succeeded',
    evaluator: { pluginId: 'evaluator.agentbench' },
    metrics: {
      successRate: {
        status: 'available',
        value: { kind: 'scalar', value: pass ? 0.4 : 0.2 },
      },
    },
    profile: {
      artifactRef: await artifacts.putJson({ actualTaskIds: ids, run }),
    },
  };
  const context = new RuntimeContext().extend({
    dataDirectory: dir,
    directory,
    experimentId,
    callId,
    bindingId,
    artifacts,
    signal: controller.signal,
    readMeasurement: async (id: string) => {
      assert.equal(id, ref);
      return m;
    },
    facts: {
      async read(kind: string, id: string) {
        assert.equal(kind, 'calls');
        return facts[id];
      },
      write: unused,
      list: unused,
    },
  });
  const records = ids.slice(0, 4).map(
    (taskId, n): JsonObject => ({
      key: { taskId, attemptId: 'official-' + taskId, runId: run.runId },
      assessment: object(
        n === 3
          ? { status: 'invalid' }
          : n === 2
            ? { status: 'valid', score: 0 }
            : {
                status: 'valid',
                passed: n === 1 || pass,
                score: n === 1 || pass ? 1 : 0,
              },
      ),
      stageDurationMs: { solve: 20 + n, verify: pass ? 4291 : 8392 },
      errors: n === 0 ? [{ code: 'SOLVER_AGENT_TIMEOUT', stage: 'solve' }] : [],
      solve: { usage: { totalTokens: n === 2 ? 0 : 12 } },
      accounting: { complete: n !== 0 },
    }),
  );
  const state = {
    snapshot: 'v1',
    selected: true,
    fields: [] as string[][],
    details: [] as string[][],
    fail: false,
  };
  const sdk: EvidenceApi = {
    async openHarnessEvidence(options) {
      assert.equal(options.directory, runDirectory);
      assert.deepEqual(options.unitIds, ids);
      state.fields.push(options.fields);
      return {
        runId: run.runId,
        snapshot: state.snapshot,
        async getAttempt(key, fields) {
          state.details.push(fields);
          if (state.fail)
            throw Object.assign(new Error('/hidden/token'), {
              code: 'snapshot_changed',
            });
          const passed = pass || key.unitId === 'two';
          return {
            key,
            snapshot: state.snapshot,
            committed: true,
            selected: state.selected,
            outcome: passed ? 'passed' : 'failed',
            assessment: { score: passed ? 1 : 0 },
            executionStatus: pass ? 'ok' : 'failed',
            task: {
              inputs: [{ prompt: 'Public task', solution: 'private material' }],
            },
            performance: {
              status: 'ok',
              stageMs: { solve: 20, verify: pass ? 4291 : 8392 },
              durationMs: pass ? 9000 : 5000,
              data: {
                count: 3,
                dropped: 0,
                reduced: 0,
                ref: 'private-id',
                sources: [
                  {
                    layer: 'http',
                    count: 3,
                    errors: 1,
                    retries: 0,
                    ttftMs: { observed: 2, p50: 72, p95: 93 },
                  },
                ],
              },
            },
            resources: {
              status: 'observed',
              items: [
                {
                  type: 'skill',
                  name: 'demo',
                  facts: {
                    configured: 'yes',
                    discovered: 'yes',
                    read: 'unknown',
                    invoked: 'not_applicable',
                    hidden: 'bad',
                  },
                },
              ],
            },
            behavior: {
              status: 'ok',
              data: {
                tools: [{ name: 'read', missing: 1 }],
                calls: [
                  {
                    name: 'read',
                    status: 'missing',
                    stepId: 3,
                    arguments: 'private material',
                  },
                ],
              },
            },
            context: [
              {
                fact: 'compaction',
                compaction: { tokensBefore: 99, estimatedTokensAfter: 44 },
              },
            ],
            verification: {
              overall: {
                coverage: 'failures_only',
                checks: [
                  {
                    id: 'format',
                    status: 'failed',
                    reason: 'private material',
                  },
                ],
              },
            },
            deliverables: {
              items: [
                { stage: 'verify', kind: 'artifact', size: 1317 },
                {
                  stage: 'solve',
                  kind: 'artifact',
                  size: 10,
                  path: 'private material',
                },
              ],
            },
          };
        },
        async listAttempts() {
          return {
            total: 2,
            items: [
              {
                ordinal: 1,
                selected: true,
                committed: true,
                assessment: { score: 0 },
              },
              { ordinal: 2, selected: false, committed: false },
            ],
          };
        },
        async readSteps(key, opts) {
          assert.equal(key.attemptId, 'official-' + key.unitId);
          assert.equal(opts.messages, undefined);
          return {
            items: [
              {
                source: 'agent',
                stepId: opts.offset ? 11 : 10,
                calls: [
                  {
                    name: 'read',
                    status: 'missing',
                    output: 'private material',
                  },
                ],
              },
            ],
            total: 2,
            nextOffset: opts.offset ? null : 1,
          };
        },
        async readEvidence(token) {
          assert.equal(token, 'private-id');
          return {
            items: [
              {
                source: 'pi',
                status: 'ok',
                ttftMs: 72,
                firstTextMs: 123,
                cachedTokens: 13,
                inputTokens: 20,
                hidden: 'private material',
              },
            ],
            total: 1,
          };
        },
      };
    },
    compareHarnessRuns: unused,
  };
  const extensions = await indexHarnessEvidence(
    context,
    { runDirectory },
    run,
    candidateRef,
    ids,
    records,
    sdk,
  );
  assert.equal(extensions.length, 1);
  m.extensions = extensions;
  const scope: HarnessScope = {
    policy: 'policy.greedy',
    config: { unitIds: ids },
    agent: 'agent.pi',
    resourceOnly: true,
  };
  async function prepare(q = train, s = scope, ctx: RuntimeContext = context) {
    return prepareHarnessEvidence(ctx, q, s, sdk);
  }
  return {
    context,
    controller,
    prepare,
    state,
    receipt,
    evaluation,
    m,
    scope,
    ids,
    sdk,
    directory,
    runDirectory,
    extensions,
  };
}

function tool(context: RuntimeContext, old?: RuntimeTools) {
  const reader = evidenceReader(context, 'agent', request);
  assert.ok(reader);
  const parent = old ? context.extend({ [runtimeTools]: old }) : context;
  const attached = composeEvidenceReader(parent, request, reader);
  const tools = activeTools(attached.context);
  assert.ok(tools);
  const validate = compileSchema(reader.definition.inputSchema, 'evidence');
  const query = async (input: JsonObject) =>
    object(
      await tools.execute(
        'harness_evidence',
        input,
        validate,
        context.signal,
        unused,
      ),
    );
  return { tools, query, definition: reader.definition };
}

test('official selection, zero scores and partial denominators stay distinct without eager ATIF reads', async (t) => {
  const f = await fixture(t);
  const prepared = await f.prepare();
  assert.ok(prepared);
  assert.deepEqual(f.state.fields[0], []);
  assert.equal(f.state.details.length, 2);
  assert.ok(
    f.state.details.every(
      (fields) =>
        !fields.includes('behavior') && !fields.includes('trajectory'),
    ),
  );
  const { sample, ...summary } = prepared.summary;
  assert.deepEqual(summary, {
    cases: 5,
    selected: 4,
    passed: 1,
    failed: 1,
    unjudged: 2,
    scoreOnly: 1,
    successRate: 0.2,
    usage: 'partial',
    knownTokens: 36,
  });
  assert.ok(Array.isArray(sample));
  assert.equal(object(sample[0]).id, 'c1');
  assert.equal(object(sample[0]).timeout, true);
  assert.equal(object(sample[0]).score, 0);
  assert.equal(object(sample[0]).requests, 3);
  assert.doesNotMatch(
    JSON.stringify(sample),
    /private|TTFT|ttftMs|hidden|4291|8392/,
  );
  const { query } = tool(prepared.context);
  const cases = await query({ op: 'cases' });
  assert.match(JSON.stringify(cases), /score_only/);
  assert.match(
    JSON.stringify(await query({ op: 'attempts', id: 'c1' })),
    /"selected":false/,
  );
  assert.equal(
    (await query({ op: 'performance', id: 'c5' })).status,
    'pending',
  );
  const checks = JSON.stringify(await query({ op: 'verification', id: 'c1' }));
  assert.match(checks, /failures_only/);
  assert.doesNotMatch(checks, /passRate|private/);
  const details = JSON.stringify(await query({ op: 'resources', id: 'c1' }));
  assert.match(details, /"read":"unknown"/);
  assert.doesNotMatch(details, /hidden/);
  assert.match(
    JSON.stringify(await query({ op: 'requests', id: 'c1' })),
    /"cachedTokens":13/,
  );
  const performance = await f.prepare({ ...train, focus: 'latency' });
  assert.match(
    JSON.stringify(performance?.summary),
    /"observed":2,"p50":72,"p95":93/,
  );
});

test('execution-only summary, cursor, errors and reads are independent of grade, private fields and verifier latency', async (t) => {
  async function run(pass: boolean) {
    const f = await fixture(t, pass);
    const scope = {
      policy: 'policy.harness2',
      config: { dataset: { taskIds: f.ids } },
      agent: 'agent.codex',
    };
    const prepared = await f.prepare(execution, scope);
    assert.ok(prepared);
    const { query, definition } = tool(prepared.context);
    const items = [];
    for (const op of [
      'cases',
      'attempts',
      'performance',
      'behavior',
      'deliverables',
      'task',
      'resources',
    ]) {
      items.push(await query({ op, id: 'c1' }));
    }
    const steps = await query({ op: 'steps', id: 'c1', from: 10, through: 12 });
    assert.equal(typeof steps.next, 'string');
    const wrong = await query({
      op: 'steps',
      id: 'c2',
      from: 4,
      next: steps.next,
    });
    const next = await query({ next: steps.next });
    assert.equal(wrong.status, 'invalid_query');
    assert.match(string(wrong.hint), /only next/);
    assert.match(JSON.stringify(next), /"stepId":11/);
    assert.equal(
      (await query({ op: 'verification', id: 'c1' })).status !== undefined,
      true,
    );
    assert.ok(
      f.state.fields.every((fields) => !fields.includes('verification')),
    );
    const result = {
      summary: prepared.summary,
      definition,
      items,
      steps,
      next,
      wrong,
    };
    assert.doesNotMatch(
      JSON.stringify(result),
      /verification|assessment|passed|outcome|score|reward|verify|4291|8392|private|1317|material|56789/,
    );
    return result;
  }
  assert.deepEqual(await run(true), await run(false));
});

test('only the invoking experiment, authorized policy, parent, split and confirmed evaluation can issue a read', async (t) => {
  const f = await fixture(t);
  for (const policy of ['policy.gepa', 'policy.wikiskill']) {
    const scope = { policy, config: { dataset: { trainTaskIds: f.ids } } };
    assert.ok(await f.prepare(train, scope));
    for (const split of [
      'validationTaskIds',
      'testTaskIds',
      'holdoutTaskIds',
    ]) {
      await assert.rejects(
        f.prepare(train, {
          policy,
          config: { dataset: { trainTaskIds: f.ids, [split]: ['two'] } },
        }),
        /Denied/,
      );
    }
  }
  await assert.rejects(
    f.prepare(train, {
      policy: 'policy.harness2',
      config: { dataset: { taskIds: f.ids } },
    }),
    /Denied/,
  );
  for (const [target, key, value] of [
    [
      f.receipt,
      'input',
      {
        parent: 'candidate-1',
        sources: [
          { candidateRef: 'candidate-1', measurementRef: 'measurement-1' },
          { candidateRef: 'candidate-2', measurementRef: 'measurement-1' },
        ],
      },
    ],
    [f.m, 'candidateRef', 'another'],
    [f.m, 'experimentId', 'other'],
    [f.receipt, 'status', 'succeeded'],
    [f.evaluation, 'bindingId', '_official'],
    [f.evaluation, 'status', 'running'],
    [f.evaluation, 'attemptId', '..'],
    [
      f.receipt,
      'input',
      { parent: 'candidate-1', evidenceRefs: ['artifact:fake'] },
    ],
    [f.evaluation, 'input', { candidateRef: 'candidate-1', taskIds: ['one'] }],
  ] as const) {
    const original = target[key];
    target[key] = typeof value === 'string' ? value : object(value);
    await assert.rejects(f.prepare(), /Denied/);
    target[key] = original;
  }
  const proposal = await f.prepare();
  assert.ok(proposal);
  const { query } = tool(proposal.context);
  assert.equal((await query({ op: 'task' })).status, 'invalid_query');
  assert.equal((await query({ op: 'task', id: 'c99' })).status, 'denied');
  assert.equal(
    (await query({ op: 'task', id: 'c1', directory: 'outside' })).status !==
      undefined,
    true,
  );
  assert.equal((await query({ next: '0011223344556677' })).status, 'denied');
  f.m.extensions = [];
  assert.equal(await f.prepare(), undefined);
});

test('tool reads coexist with memory, stay local, coalesce duplicates and restore the cumulative budget', async (t) => {
  const f = await fixture(t);
  const prepare = async () => {
    const out = await f.prepare();
    assert.ok(out);
    return out.context;
  };
  const ctx = await prepare();
  assert.equal(activeTools(ctx), undefined);
  assert.equal(evidenceReader(ctx, 'another', request), undefined);
  assert.equal(
    evidenceReader(ctx.extend({ callId: 'different' }), 'agent', request),
    undefined,
  );
  assert.equal(
    evidenceReader(ctx, 'agent', { cwd: 'a', message: 'text' }),
    undefined,
  );
  let restored = false;
  const memory: RuntimeTools = {
    handles: (name) => name === 'read_memory',
    execute: async () => ({ from: 'memory' }),
    checkpoint: () => ({ memory: true }),
    restoreReceipt(m) {
      restored = m.memory === true;
    },
  };
  const { tools, query, definition } = tool(ctx, memory);
  assert.throws(
    () =>
      composeEvidenceReader(
        ctx,
        { ...request, tools: [definition] },
        evidenceReader(ctx, 'agent', request),
      ),
    /Duplicate/,
  );
  assert.deepEqual(
    await tools.execute('read_memory', {}, () => {}, ctx.signal, unused),
    { from: 'memory' },
  );
  const input = { id: 'c1', op: 'steps' };
  const [first, repeated] = await Promise.all([query(input), query(input)]);
  assert.ok(first.next);
  assert.equal(repeated.alreadyRead, 1);
  const receipt = tools.checkpoint?.();
  assert.ok(receipt);
  assert.equal(receipt.memory, true);
  assert.doesNotMatch(
    JSON.stringify(receipt),
    /private|Public task|official-one|agent|candidate-1/,
  );
  const resumed = tool(await prepare(), memory);
  resumed.tools.restoreReceipt?.(receipt);
  assert.ok(restored);
  const reissued = await resumed.query(input);
  assert.equal(reissued.alreadyRead, 1);
  assert.equal(typeof reissued.next, 'string');
  assert.notEqual(reissued.next, first.next);
  assert.equal((await resumed.query({ next: first.next })).status, 'denied');
  assert.match(
    JSON.stringify(await resumed.query({ next: reissued.next })),
    /"stepId":11/,
  );
  assert.throws(() => resumed.tools.restoreReceipt?.(receipt), /budget/);
  for (let i = 0; i < 7; i++) await resumed.query(input);
  assert.equal((await resumed.query(input)).status, 'budget_exhausted');
  const limited = await f.prepare(
    train,
    f.scope,
    ctx.extend({
      scope: {
        id: 'small',
        limits: { evidenceBytes: 200 },
        signal: ctx.signal,
      },
    }),
  );
  assert.ok(limited);
  assert.ok(Buffer.byteLength(JSON.stringify(limited.summary)) <= 200);
});

test('unsupported workers and text modes get bounded summaries without tool instructions, legacy bypasses the SDK', async (t) => {
  const f = await fixture(t);
  const compact = await f.prepare({ ...train, mode: 'compact' });
  assert.equal(
    await f.prepare(train, { ...f.scope, policy: 'custom.other' }),
    undefined,
  );
  const focused = await f.prepare({
    ...execution,
    mode: 'compact',
    focus: 'tools',
  });
  assert.ok(focused);
  assert.match(JSON.stringify(focused.summary), /"stepId":3/);
  assert.doesNotMatch(
    JSON.stringify(focused.summary),
    /Public task|private|outcome|verification/,
  );
  assert.equal(focused.context, f.context);
  assert.equal(compact?.context, f.context);
  for (const result of [
    await f.prepare({ ...train, textOnly: true }),
    await f.prepare(train, { ...f.scope, agent: 'agent.custom' }),
  ]) {
    assert.equal(result?.context, f.context);
    assert.equal(result?.summary.cases, 5);
    assert.doesNotMatch(
      JSON.stringify(result?.summary),
      /harness_evidence|artifact:/,
    );
  }
  const host = f.context.extend({ prepareHarnessEvidence: unused });
  assert.equal(
    await proposerEvidence(
      { prompt: 'p', harnessEvidence: 'legacy' },
      host,
      false,
    ),
    undefined,
  );
  assert.equal(
    await proposerEvidence(
      { prompt: 'p', evidenceView: 'execution' },
      host,
      false,
    ),
    undefined,
  );
  assert.equal(
    await proposerEvidence(
      { prompt: 'p', evidenceView: 'training' },
      host.extend({ grantedServices: [] }),
      false,
    ),
    undefined,
  );
  assert.deepEqual(
    JSON.parse(skillInput({ cases: 1 }, ['a', 'x'.repeat(64000)])),
    { evidence: { cases: 1 }, skills: ['a'], omittedSkills: 1 },
  );
});

test('moved, stale and inconsistent evidence cannot replace archived outcomes or escape the call root', async (t) => {
  const f = await fixture(t);
  const ext = f.extensions[0];
  const index = await f.context.artifacts.readJson(string(ext.artifactRef));
  assert.throws(
    () => parseHarnessIndex(index, { ...ext, schemaDigest: 'fake' }),
    /schema/,
  );
  assert.doesNotMatch(
    JSON.stringify(index),
    /Public task|private material|AGENTS|trajectory/,
  );
  for (const bad of ['..', '../other', 'C:/data', '/outside', 'a\\..\\data'])
    await assert.rejects(evidenceRoot(f.directory, bad));
  if (process.platform !== 'win32') {
    await symlink(f.runDirectory, join(f.directory, 'sdk', 'link'), 'dir');
    await assert.rejects(evidenceRoot(f.directory, 'link'));
  }
  f.state.selected = false;
  const conflict = await f.prepare();
  assert.match(JSON.stringify(conflict?.summary), /integrity_failure/);
  assert.equal(conflict?.summary.failed, 1);
  f.state.selected = true;
  f.state.snapshot = 'changed';
  assert.match(
    JSON.stringify((await f.prepare())?.summary),
    /snapshot_changed/,
  );
  f.state.snapshot = 'v1';
  const ready = await f.prepare();
  assert.ok(ready);
  f.state.fail = true;
  assert.deepEqual(
    await tool(ready.context).query({ op: 'behavior', id: 'c2' }),
    {
      status: 'snapshot_changed',
      id: 'c2',
      remainingReads: 11,
      remainingTurns: 3,
    },
  );
  await rm(f.runDirectory, { recursive: true, force: true });
  assert.match(JSON.stringify((await f.prepare())?.summary), /missing/);
  f.controller.abort();
  await assert.rejects(f.prepare(), { name: 'AbortError' });
});

test('Composer keeps parent and source positions, comparison needs independent authorized training pairs', async (t) => {
  const f = await fixture(t);
  const { context, m, receipt, evaluation, sdk } = f;
  const other = 'candidate-2',
    ref = 'measurement-2',
    id = 'call-2';
  const runId = 'run-2';
  const directory = join(
    context.dataDirectory,
    'experiments',
    context.experimentId,
    'traces',
    id,
    'sdk',
    runId,
  );
  await mkdir(directory, { recursive: true });
  const extension = f.extensions[0];
  const parent = object(
    await context.artifacts.readJson(string(extension.artifactRef)),
  );
  const next = { ...parent, candidateRef: other, runId, relativeRoot: runId };
  m.comparisonKey = 'fixed';
  const peer: JsonObject = {
    ...m,
    ref,
    candidateRef: other,
    callId: id,
    extensions: [
      { ...extension, artifactRef: await context.artifacts.putJson(next) },
    ],
    profile: {
      artifactRef: await context.artifacts.putJson({
        actualTaskIds: f.ids,
        run: { runId },
      }),
    },
  };
  object(receipt.input).sources = [
    { candidateRef: other, measurementRef: ref },
  ];
  const sourceCall: JsonObject = {
    ...evaluation,
    attemptId: null,
    input: { candidateRef: other, taskIds: f.ids },
    output: { measurementRef: ref },
  };
  const ctx = context.extend({
    readMeasurement: async (key: string) => (key === ref ? peer : m),
    facts: {
      ...context.facts,
      read: async (kind: string, key: string) =>
        key === id ? sourceCall : context.facts.read(kind, key),
    },
  });
  const original = sdk.openHarnessEvidence;
  sdk.openHarnessEvidence = async (options) => {
    const view = await original({ ...options, directory: f.runDirectory });
    return options.directory === directory ? { ...view, runId } : view;
  };
  let comparisons = 0;
  sdk.compareHarnessRuns = async (a, b, controlled) => {
    assert.deepEqual(controlled, ['resources']);
    assert.notEqual(a.runId, b.runId);
    comparisons++;
    return {
      items: [
        {
          unitId: 'one',
          transition: 'failed_both',
          beforeOutcome: 'failed',
          afterOutcome: 'failed',
          checks: 'private material',
        },
      ],
    };
  };
  const multi = await f.prepare(
    execution,
    {
      policy: 'policy.harness2',
      config: { dataset: { taskIds: f.ids } },
      agent: 'agent.pi',
    },
    ctx,
  );
  assert.ok(multi);
  assert.ok(Array.isArray(multi.summary.sample));
  assert.deepEqual(
    multi.summary.sample.map((c) => object(c).source),
    [0, 1],
  );
  const reader = tool(multi.context);
  assert.doesNotMatch(
    JSON.stringify([reader.definition, multi.summary]),
    /passed|failed|score|grade|verification|compare/,
  );
  const list = await reader.query({ op: 'cases' });
  assert.equal(list.total, 10);
  const nextPage = await reader.query({ next: list.next });
  assert.ok(Array.isArray(nextPage.items));
  assert.equal(nextPage.items.length, 4);
  reader.tools.beginTurn?.();
  const batch = await reader.query({ op: 'behavior', ids: ['c6', 'c1'] });
  assert.ok(Array.isArray(batch.items));
  assert.deepEqual(
    batch.items.map((item) => {
      const { id, path } = object(item);
      return [id, path];
    }),
    [
      ['c6', 'sources/0/'],
      ['c1', 'candidate/'],
    ],
  );
  assert.equal(batch.remainingReads, 8);
  assert.equal(batch.remainingTurns, 1);
  reader.tools.beginTurn?.();
  const steps = await reader.query({
    op: 'steps',
    ids: ['c1', 'c6'],
    focus: 'tools',
  });
  assert.doesNotMatch(
    JSON.stringify(steps),
    /private|assessment|passed|verification/,
  );
  assert.equal(steps.stop, true);
  assert.equal(steps.remainingTurns, 0);
  assert.equal(reader.tools.available?.('harness_evidence'), false);
  reader.tools.beginTurn?.();
  assert.equal(
    (await reader.query({ op: 'task', id: 'c1' })).status,
    'budget_exhausted',
  );
  const pair = await f.prepare(train, f.scope, ctx);
  assert.ok(pair);
  const questions = tool(pair.context);
  const query = { op: 'compare', id: 'c1', other: 'c6' };
  assert.equal(
    (await questions.query({ ...query, other: 'c7' })).status,
    'denied',
  );
  assert.deepEqual(await questions.query(query), {
    id: 'c1',
    remainingReads: 10,
    remainingTurns: 3,
    transition: 'failed_both',
    beforeOutcome: 'failed',
    afterOutcome: 'failed',
  });
  assert.equal(comparisons, 1);
  peer.comparisonKey = 'mismatched';
  const incompatible = await f.prepare(train, f.scope, ctx);
  assert.ok(incompatible);
  assert.doesNotMatch(
    JSON.stringify(tool(incompatible.context).definition),
    /compare/,
  );
  peer.candidateRef = 'unexpected';
  await assert.rejects(f.prepare(train, f.scope, ctx), /Denied/);
});

test('a cancelled batch stops the SDK without publishing or charging a partial response', async (t) => {
  const f = await fixture(t);
  const open = f.sdk.openHarnessEvidence;
  const controller = new AbortController();
  let reads = 0;
  f.sdk.openHarnessEvidence = async (options) => {
    const view = await open(options);
    return {
      ...view,
      async readSteps(key, opts) {
        if (++reads === 1) return view.readSteps(key, opts);
        queueMicrotask(() => controller.abort());
        return new Promise<never>((_, reject) =>
          options.signal.addEventListener(
            'abort',
            () => reject(options.signal.reason),
            { once: true },
          ),
        );
      },
    };
  };
  const prepared = await f.prepare();
  assert.ok(prepared);
  const { tools } = tool(prepared.context);
  const response = tools.execute(
    'harness_evidence',
    { op: 'steps', ids: ['c1', 'c2', 'c3'] },
    () => {},
    controller.signal,
    unused,
  );
  await assert.rejects(response, { name: 'AbortError' });
  assert.equal(reads, 2);
  assert.deepEqual(object(tools.checkpoint?.()?.harnessEvidence).reads, []);
});

test('the reader stops and stays closed after recovery when the remaining bytes cannot fund a page', async (t) => {
  const f = await fixture(t);
  const full = await f.prepare();
  assert.ok(full);
  const initial = object(
    tool(full.context).tools.checkpoint?.()?.harnessEvidence,
  );
  const budget = Number(initial.spent) + 1024;
  const prepare = async () => {
    const prepared = await f.prepare(
      train,
      f.scope,
      f.context.extend({
        scope: {
          id: 'tight',
          limits: { evidenceBytes: budget },
          signal: f.controller.signal,
        },
      }),
    );
    assert.ok(prepared);
    return tool(prepared.context);
  };
  const reader = await prepare();
  const result = await reader.query({ op: 'steps', id: 'c1' });
  assert.equal(result.remainingReads, 11);
  assert.equal(result.stop, true);
  const receipt = reader.tools.checkpoint?.();
  assert.ok(receipt);
  assert.ok(Number(object(receipt.harnessEvidence).spent) <= budget);
  const resumed = await prepare();
  resumed.tools.restoreReceipt?.(receipt);
  const details = f.state.details.length;
  for (const r of [reader, resumed]) {
    assert.equal(r.tools.available?.('harness_evidence'), false);
    assert.equal(
      (await r.query({ op: 'task', id: 'c2' })).status,
      'budget_exhausted',
    );
    assert.deepEqual(r.tools.checkpoint?.(), receipt);
  }
  assert.equal(f.state.details.length, details);
});

test('an oversized request closes the reader before SDK access and stays closed on recovery', async (t) => {
  const f = await fixture(t);
  const prepared = await f.prepare();
  assert.ok(prepared);
  const r = tool(prepared.context);
  const before = r.tools.checkpoint?.();
  assert.ok(before);
  const count = f.state.details.length;
  assert.deepEqual(await r.query({ op: 'task', id: 'x'.repeat(60000) }), {
    status: 'budget_exhausted',
    stop: true,
  });
  const saved = r.tools.checkpoint?.();
  assert.ok(saved);
  assert.throws(() => r.tools.restoreReceipt?.(before), /Invalid Harness/);
  assert.equal(f.state.details.length, count);
  const fresh = await f.prepare();
  assert.ok(fresh);
  const resumed = tool(fresh.context);
  resumed.tools.restoreReceipt?.(saved);
  const after = f.state.details.length;
  for (const reader of [r, resumed]) {
    assert.equal(reader.tools.available?.('harness_evidence'), false);
    assert.equal(
      (await reader.query({ op: 'task', id: 'c1' })).status,
      'budget_exhausted',
    );
  }
  assert.equal(f.state.details.length, after);
});

test('batch requests validate every alias, bound the whole page, and debit per member once', async (t) => {
  const f = await fixture(t);
  const prepared = await f.prepare();
  assert.ok(prepared);
  const { tools, query } = tool(prepared.context);
  const count = f.state.details.length;
  const denied = await query({ op: 'task', ids: ['c1', 'c99'] });
  assert.equal(denied.status, 'denied');
  assert.doesNotMatch(JSON.stringify(denied), /c1|c99|Public/);
  const invalid: JsonObject[] = [
    { op: 'behavior', id: 'c1', ids: ['c1', 'c2'] },
    { op: 'task', ids: ['c1', 'c1'] },
    { op: 'steps', id: 'c1', focus: 'tools', from: 3 },
    { op: 'steps', id: 'c1', focus: 'last', track: 1 },
  ];
  for (const input of invalid) {
    assert.equal((await query(input)).status, 'invalid_query');
  }
  assert.equal(f.state.details.length, count);
  const prior = object(tools.checkpoint?.()?.harnessEvidence);
  const input = { op: 'steps', ids: ['c2', 'c1', 'c3', 'c4'] };
  const result = await query(input);
  assert.equal(result.remainingReads, 3);
  const bytes = (value: JsonObject) => Buffer.byteLength(JSON.stringify(value));
  assert.ok(bytes(result) <= 4096);
  const receipt = object(tools.checkpoint?.()?.harnessEvidence);
  assert.equal(
    receipt.spent,
    Number(prior.spent) + bytes(input) + bytes(result),
  );
  assert.ok(Array.isArray(result.items));
  const first = object(result.items[0]);
  assert.equal(first.id, 'c2');
  assert.equal(typeof first.next, 'string');
  const next = await query({ next: first.next });
  assert.equal(next.id, 'c2');
  assert.match(JSON.stringify(next), /"stepId":11/);
  const details = f.state.details.length;
  const refused = await query({ op: 'task', ids: ['c1', 'c2', 'c3'] });
  assert.equal(refused.status, 'invalid_query');
  assert.equal(f.state.details.length, details);
  const last = await query({ op: 'task', id: 'c1' });
  assert.equal(last.stop, true);
  assert.equal(last.remainingReads, 0);
  assert.equal(tools.available?.('harness_evidence'), false);
});

test('the managed Agent counts only query turns, stops between requests and restores the turn ceiling', async (t) => {
  const f = await fixture(t);
  const prepared = await f.prepare();
  assert.ok(prepared);
  const r = tool(prepared.context);
  const a = await agentFixture(t);
  const op = managedAgentOperation({
    async execute(_input, ctx) {
      const message = (id: string, runId = 'main') =>
        ctx.event.emit('rsi/agent-observation', {
          runId,
          event: {
            type: 'message.completed',
            messageId: id,
            role: 'assistant',
            text: '',
          },
        });
      const read = async (id: string) =>
        object(await ctx.callAgentTool('harness_evidence', { op: 'task', id }));
      message('only-file-reads');
      message('a');
      assert.equal((await read('c1')).remainingTurns, 3);
      message('child', 'child-run');
      assert.equal((await read('c2')).remainingTurns, 3);
      message('b');
      assert.equal((await read('c3')).remainingTurns, 2);
      message('c');
      assert.equal((await read('c4')).remainingTurns, 1);
      const names = [{ name: 'harness_evidence' }, { name: 'read_memory' }];
      assert.deepEqual(availableAgentTools(ctx, names), names);
      ctx.event.emit('rsi/agent-observation', {
        runId: 'main',
        event: {
          type: 'usage.reported',
          usageId: 'session',
          mode: 'cumulative',
          scope: 'session',
          values: {},
        },
      });
      const last = await read('c5');
      assert.equal(last.stop, true);
      assert.equal(last.remainingReads, 7);
      assert.deepEqual(availableAgentTools(ctx, names), [names[1]]);
      const count = f.state.details.length;
      message('too-late');
      assert.equal((await read('c1')).status, 'budget_exhausted');
      assert.equal(f.state.details.length, count);
      return { text: 'done' };
    },
    async dispose() {},
  });
  t.after(() => op.dispose());
  await op.execute(
    { ...request, cwd: a.directory, tools: [r.definition] },
    a.context.extend({ [runtimeTools]: r.tools }),
  );
  const saved = r.tools.checkpoint?.();
  assert.ok(saved);
  const again = await f.prepare();
  assert.ok(again);
  const resumed = tool(again.context);
  resumed.tools.restoreReceipt?.(saved);
  assert.equal(resumed.tools.available?.('harness_evidence'), false);
  assert.equal(
    (await resumed.query({ op: 'cases' })).status,
    'budget_exhausted',
  );
  const forged = structuredClone(saved);
  object(forged.harnessEvidence).turns = 1;
  assert.throws(() => r.tools.restoreReceipt?.(forged), /accounting|budget/);
});
