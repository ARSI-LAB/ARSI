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

import { candidatePatch } from '../../src/runtime/evolution/candidate-evidence.js';
import { evidenceReadLimit } from '../../src/runtime/services/facts/evidence.js';

import { operatorSummaryEvidence } from '../../src/plugins/summarizer-operator/evidence.js';
import type { SummaryEvidence } from '../../src/contracts/models/summary-evidence.js';
import { FileAgentRecorder } from '../../src/runtime/storage/agent-records.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  truncate,
  mkdir,
  readFile,
  readdir,
  writeFile,
  rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeContext, type JsonObject } from '../../src/contracts/index.js';
import { FileArtifacts, FileFacts } from '../../src/runtime/storage/index.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { evolutionContext } from '../../src/plugins/shared/agent-editing/evolution-context.js';
import { Recipe } from '../../src/runtime/loaders/recipe.js';
import { registerBuiltins } from '../../src/runtime/builtins.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { collectEvolutionEvidence } from '../../src/runtime/evolution/evidence.js';
import { resolveCoveringRoots } from '../../src/runtime/evolution/resources.js';
import { object, string } from '../../src/shared/json.js';
import { createReflectionAgent } from '../../src/plugins/reflection-agent/service.js';
import { runResourceEditor } from '../fixtures/resource-editing.js';

const at = (second: number): string =>
  new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'rsi-reflection-evidence-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const facts = new FileFacts(join(root, 'facts'));
  const artifacts = new FileArtifacts(join(root, 'artifacts'));
  const context = new RuntimeContext().extend({
    experimentId: 'experiment',
    directory: root,
    facts,
    artifacts,
  });
  const call = async (
    id: string,
    binding: string,
    second: number,
    extra: JsonObject = {},
  ) => {
    await facts.write('calls', id, {
      callId: id,
      bindingId: binding,
      experimentId: context.experimentId,
      parentCallId: 'root',
      path: `loop/0/work/${id}`,
      input: { taskId: 'task' },
      output: { reason: 'useful observation' },
      status: 'succeeded',
      finishedAt: at(second),
      ...extra,
    });
  };
  const collect = async (
    id: string,
    second: number,
    extra: Partial<Parameters<typeof collectEvolutionEvidence>[0]> = {},
  ) => {
    const result = await collectEvolutionEvidence({
      kind: 'reflection',
      context,
      observe: { bindings: ['proposer'] },
      identity: id,
      capturedAt: at(second),
      policyScopeId: 'root',
      configDigest: 'module',
      directory: root,
      isAgentBinding: (binding) => binding === 'agent',
      ...extra,
    });
    return {
      result,
      snapshot: await facts.read('evidence-views', string(result.ref)),
    };
  };
  return { root, facts, artifacts, context, call, collect };
}

test('Reflection compares Strategy executions with the previous checkpoint inside the observed scope', async (t) => {
  const f = await fixture(t);
  await f.call('before', 'proposer', 1, { policyRevisionRef: 'r0' });
  await f.call('excluded', 'other', 2, { policyRevisionRef: 'r0' });
  await f.collect('first', 3);
  await f.facts.write('checkpoints', 'experiment', {
    schemaVersion: 'rsi.strategy-head/v1',
    active: { revision: 'r1' },
    previous: { revision: 'r0' },
  });
  await f.call('after', 'proposer', 4, { policyRevisionRef: 'r1' });
  const { result, snapshot } = await f.collect('second', 5);
  assert.deepEqual(result.callIds, ['after']);
  assert.deepEqual(result.includedCallIds, ['after', 'before']);
  const index = object(snapshot.index);
  const [comparison] = index.comparisons as JsonObject[];
  assert.equal(comparison?.parentRevisionRef, 'r0');
  assert.equal(comparison?.previousCallId, 'before');
  assert.equal(comparison?.callId, 'after');
  assert.deepEqual(
    (index.calls as JsonObject[]).map((call) => call.version),
    ['r1', 'r0'],
  );
  const { result: recovered } = await f.collect('second', 5, {
    priorRef: string(result.ref),
  });
  assert.deepEqual(recovered, result);
});

test('Reflection respects the supplied evidence byte limit and reports omitted content', async (t) => {
  const f = await fixture(t);
  await f.call('large', 'proposer', 1, {
    output: { reason: 'x'.repeat(4096) + 'END_OF_OBSERVATION' },
  });
  const { result, snapshot } = await f.collect('bounded', 2, { maxBytes: 256 });
  assert.deepEqual(result.callIds, ['large']);
  const content = string(
    object(snapshot.files)['context/evolution/calls/large.json'],
  );
  assert.match(content, /truncated: runtime evolution evidence byte limit/);
  assert.doesNotMatch(content, /END_OF_OBSERVATION/);
  assert.ok(Buffer.byteLength(content) < 512);
  assert.ok(
    Object.values(object(snapshot.files)).reduce<number>(
      (sum, file) =>
        sum + (typeof file === 'string' ? Buffer.byteLength(file) : 0),
      0,
    ) <= 256,
  );
  assert.match(
    JSON.stringify(object(snapshot.index).diagnostics),
    /virtual-file-truncated/,
  );
});

test('Reflection retains deep observations and all relationships without fixed metadata limits', async (t) => {
  const f = await fixture(t);
  let nested: JsonObject = {
    text: 'DEEP_OBSERVATION_END',
    feedback: 'PRIVATE_FEEDBACK',
  };
  for (let index = 0; index < 96; index++) nested = { next: nested };
  await f.call('deep', 'proposer', 1, {
    input: {
      sources: Array.from({ length: 130 }, (_, index) => ({
        candidateRef: `candidate-${index}`,
      })),
    },
    output: nested,
  });
  const { snapshot } = await f.collect('unbounded', 2);
  const content = JSON.stringify(snapshot);
  assert.match(content, /DEEP_OBSERVATION_END/);
  assert.doesNotMatch(content, /PRIVATE_FEEDBACK|omitted-depth-or-size/);
  const entry = (object(snapshot.index).calls as JsonObject[]).find(
    (call) => call.callId === 'deep',
  )!;
  assert.equal(
    (object(entry.relationships).sources as JsonObject[]).length,
    130,
  );
});

test('trigger windows use finish time, retain failure/unknown status, and recover the same snapshot', async (t) => {
  const f = await fixture(t);
  await f.call('first', 'proposer', 1);
  await f.call('at-boundary', 'proposer', 2, {
    status: 'failed',
    error: 'bounded error',
  });
  await f.call('still-running', 'proposer', 1, { status: 'running' });
  await f.call('foreign-binding', 'other', 1, {
    output: { text: 'unselected-secret-marker' },
  });
  const first = await f.collect('r1', 2);
  assert.deepEqual(first.result.callIds, ['first', 'at-boundary']);
  assert.equal(
    JSON.stringify(first.snapshot).includes('unselected-secret-marker'),
    false,
  );
  await f.call('still-running', 'proposer', 3, { status: 'cancelled' });
  await f.call('unknown', 'proposer', 4, {
    status: 'unknown',
    error: 'outcome not confirmed',
  });
  const second = await f.collect('r2', 4);
  assert.deepEqual(second.result.callIds, ['still-running', 'unknown']);
  assert.equal(second.snapshot.windowStart, at(2));
  const frozen = await f.collect('r2', 99, {
    priorRef: string(second.result.ref),
  });
  assert.deepEqual(frozen, second);
  assert.deepEqual((await f.collect('r3', 4)).result.callIds, []);
  const isolated = await f.collect('scope', 4, {
    policyScopeId: 'unrelated-scope',
  });
  assert.deepEqual(isolated.result.callIds, []);
});

test('the same qualified binding in separate Policy executions does not share observations or windows', async (t) => {
  const f = await fixture(t);
  await f.call('scope-a', 'child', 0, { status: 'running' });
  await f.call('scope-b', 'child', 0, { status: 'running' });
  await f.call('a-work', 'child.worker', 1, { parentCallId: 'scope-a' });
  await f.call('b-work', 'child.worker', 2, { parentCallId: 'scope-b' });
  const a = await f.collect('a1', 3, {
    observe: { bindings: ['child.worker'] },
    policyScopeId: 'scope-a',
  });
  const b = await f.collect('b1', 3, {
    observe: { bindings: ['child.worker'] },
    policyScopeId: 'scope-b',
  });
  assert.deepEqual(a.result.callIds, ['a-work']);
  assert.deepEqual(b.result.callIds, ['b-work']);
  assert.equal(b.snapshot.windowStart, null);
});

test('evidence filters also apply to late evaluations referencing an admitted candidate', async (t) => {
  const f = await fixture(t);
  await f.call('proposal', 'proposer', 1, {
    input: { parent: 'base' },
    output: { candidateRef: 'candidate' },
  });
  await f.collect('first', 2);
  await f.call('held-out', 'evaluator', 3, {
    input: { candidateRef: 'candidate' },
    output: {},
    error: 'held-out marker',
  });
  const restricted = await f.collect('next', 4);
  assert.equal(restricted.result.callCount, 0);
  assert.doesNotMatch(JSON.stringify(restricted.snapshot), /held-out marker/);
  const independent = await f.collect('memory', 4, {
    kind: 'memory',
    observe: {
      bindings: ['proposer', 'evaluator'],
      excludeBindings: ['proposer'],
    },
  });
  assert.deepEqual(independent.result.callIds, ['held-out']);
});

test('actual request, workspace, diagnostic trace and patch files are readable and scoring fields are projected out', async (t) => {
  const f = await fixture(t);
  const patch = await f.artifacts.putJson({
    text: '--- before\n+++ after\n+useful actual patch',
  });
  await f.call('proposal', 'proposer', 2, {
    input: { parent: 'base', goal: 'inspect sources', scores: { hidden: 42 } },
    output: {
      candidateRef: 'candidate',
      diffRef: patch,
      rationale: 'observed scope',
      gradingDiagnostics: 'private grading marker',
    },
  });
  const agentProjectArtifactRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: Object.entries({
      'AGENTS.md': 'Inspect the proposed changes.',
      'context/input.json': JSON.stringify({
        privateAnswer: 'hidden answer',
        evidence: {
          view: 'training',
          measurements: [{ checks: ['nested scoring marker'] }],
        },
      }),
      'candidate/context.txt': JSON.stringify({
        visible: 'project context marker',
        returnedHints: 'hidden answer in a text file',
      }),
    }).map(([path, content]) => ({
      path,
      mode: 0o644,
      base64: Buffer.from(content).toString('base64'),
    })),
  });
  await f.call('agent', 'agent', 1, {
    parentCallId: 'proposal',
    input: {
      cwd: join(f.root, 'project'),
      message: 'actual agent task',
    },
    agentProjectArtifactRef,
    output: { text: 'No changes.' },
  });
  const callDirectory = join(f.root, 'experiments/experiment/traces/agent');
  await mkdir(callDirectory, { recursive: true });
  const recorder = new FileAgentRecorder(callDirectory);
  recorder.record({
    runId: 'main',
    event: {
      type: 'tool.completed',
      toolCallId: 'read',
      name: 'read_file',
      status: 'succeeded',
      output: {
        path: 'source.md',
        scores: { forbidden: 'grading trace marker' },
      },
    },
  });
  recorder.close();
  const { snapshot } = await f.collect('r1', 3);
  const files = object(snapshot.files);
  assert.match(
    string(files['context/evolution/calls/proposal-descendant-agent.json']),
    /actual agent task/,
  );
  const workspace = JSON.parse(
    string(
      files['context/evolution/calls/proposal-workspace-agent/index.json'],
    ),
  ) as JsonObject[];
  const instructions = workspace.find(
    (file) => file.sourcePath === 'AGENTS.md',
  );
  assert.ok(instructions);
  assert.match(
    string(files[string(instructions.path)]),
    /Inspect the proposed changes/,
  );
  assert.match(
    string(files['context/evolution/calls/proposal-trace-agent.jsonl']),
    /read_file/,
  );
  assert.match(
    string(files['context/evolution/calls/proposal-patch.json']),
    /useful actual patch/,
  );
  const delivered = JSON.stringify(files);
  assert.equal(delivered.includes('private grading marker'), false);
  assert.equal(delivered.includes('grading trace marker'), false);
  assert.equal(delivered.includes('hidden answer'), false);
  assert.equal(delivered.includes('nested scoring marker'), false);
  assert.match(delivered, /project context marker/);
});

test('Reflection step filters keep Memory receipts and binding filters can exclude them', async (t) => {
  const f = await fixture(t);
  const memoryRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [
      {
        path: 'experience.md',
        mode: 0o644,
        base64: Buffer.from('retained reported experience').toString('base64'),
      },
    ],
  });
  await f.call('memory', '_memory', 1, {
    path: 'evolution/evolution-memory-update',
    output: { resourceRef: memoryRef },
  });
  await f.call('propose', 'proposer', 1, { path: 'steps/propose' });
  await f.call('other', 'proposer', 1, { path: 'steps/other' });
  await f.call('generator', 'agent', 1, {
    parentCallId: 'memory',
    path: 'steps/propose',
  });
  const steps = ['steps/propose'];
  const absent = await f.collect('r1', 2, {
    observe: { steps, excludeBindings: ['memory'] },
  });
  assert.deepEqual(absent.result.callIds, ['propose']);
  assert.equal(
    JSON.stringify(absent.snapshot).includes('retained reported experience'),
    false,
  );
  const present = await f.collect('selected', 2, {
    observe: { steps, bindings: ['proposer', 'memory', 'agent'] },
    configDigest: 'memory-module',
  });
  assert.deepEqual(present.result.callIds, ['memory', 'propose']);
  assert.equal(present.snapshot.evidenceView, 'training');
  const files = object(present.snapshot.files);
  assert.equal(
    files['context/evolution/calls/memory-memory/0.txt'],
    'retained reported experience',
  );
  assert.match(
    string(files['context/evolution/calls/memory-memory/index.json']),
    /experience.md/,
  );
  const training = await f.collect('summary', 2, {
    observe: { steps },
    view: 'training-summary',
    configDigest: 'training-module',
  });
  assert.deepEqual(training.result.callIds, ['memory', 'propose']);
  assert.doesNotMatch(
    JSON.stringify(training.snapshot),
    /retained reported experience/,
  );
});

test('one latest direct-previous-version call per binding supplies readable version content and differences', async (t) => {
  const f = await fixture(t);
  const resource = async (text: string) =>
    f.artifacts.putJson({
      kind: 'file-tree',
      files: [
        {
          path: 'bindings/proposer/resources/instructions/rules.md',
          mode: 0o644,
          base64: Buffer.from(text).toString('base64'),
        },
      ],
    });
  await f.facts.write('revisions', 'initial', {
    ref: 'initial',
    experimentId: 'experiment',
    binding: 'proposer',
    kind: 'initial',
    resourceRef: await resource('before'),
  });
  await f.facts.write('revisions', 'current', {
    ref: 'current',
    experimentId: 'experiment',
    binding: 'proposer',
    parentRef: 'initial',
    resourceRef: await resource('after'),
  });
  await f.call('oldest', 'proposer', 1, {
    revisionRef: null,
    input: { taskId: 'task' },
  });
  await f.call('latest', 'proposer', 2, {
    revisionRef: null,
    input: { taskId: 'other-task' },
  });
  await f.collect('r1', 3);
  await f.call('current-call', 'proposer', 4, {
    revisionRef: 'current',
    input: { taskId: 'task' },
  });
  const { snapshot } = await f.collect('r2', 5);
  const index = object(snapshot.index);
  const retrospective = (index.calls as JsonObject[]).filter(
    (entry) => entry.role === 'retrospective-comparison',
  );
  assert.deepEqual(
    retrospective.map((entry) => entry.callId),
    ['latest'],
  );
  assert.equal(
    (index.comparisons as JsonObject[])[0]!.taskComparison,
    'different',
  );
  assert.match(
    string(
      object(snapshot.files)[
        'context/evolution/versions/current-difference.patch'
      ],
    ),
    /-before\n\+after/,
  );
  assert.equal(
    object(snapshot.files)[
      'context/evolution/versions/initial/bindings/proposer/resources/instructions/rules.md'
    ],
    'before',
  );
});

test('Harness² execution is verifier-blind while training views include authorized feedback', async (t) => {
  const f = await fixture(t);
  const publicRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [
      {
        path: 'public.xlsx',
        mode: 0o644,
        base64: Buffer.from([0, 1, 2, 3]).toString('base64'),
      },
      {
        path: 'readable.txt',
        mode: 0o644,
        base64: Buffer.from('public execution').toString('base64'),
      },
    ],
  });
  const privateRef = await f.artifacts.putJson({
    text: 'private verifier marker',
  });
  const source = { artifactRef: privateRef, pointer: '' };
  const feedbackRef = await f.artifacts.putJson({
    schemaVersion: 'rsi.evaluation-feedback/v1',
    itemId: 'task',
    attemptId: null,
    executionStatus: 'succeeded',
    scoreStatus: 'valid',
    passed: false,
    primaryReward: '0.25',
    passThreshold: 0.5,
    checks: [],
    checksComplete: true,
    diagnostics: [
      {
        kind: 'hint',
        code: null,
        message:
          'authorized returned hint ' + 'x'.repeat(1024 * 1024) + ' HINT_END',
        source,
        truncated: false,
      },
    ],
    truncated: false,
    source,
  });
  const evidenceIndexRef = await f.artifacts.putJson({
    entries: [
      {
        kind: 'delivery',
        access: 'delivery',
        artifactRef: publicRef,
        integrity: 'complete',
      },
      {
        kind: 'delivery',
        access: 'delivery',
        artifactRef: publicRef,
        integrity: 'complete',
        itemId: 'another-task',
      },
      {
        kind: 'verifier',
        access: 'private',
        artifactRef: privateRef,
        integrity: 'complete',
      },
    ],
  });
  const itemsRef = await f.artifacts.putJson({
    items: [
      { id: 'task', metrics: {}, evaluation: { artifactRef: feedbackRef } },
    ],
  });
  await f.facts.write('measurements', 'measurement', {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'measurement',
    experimentId: 'experiment',
    evidenceIndexRef,
    itemsRef,
    status: 'succeeded',
    metrics: {},
  });
  await f.call('observer', 'proposer', 1, {
    output: {
      measurementRef: 'measurement',
      evaluation: { diagnostics: ['scoring input marker'] },
      datasetHints: ['dataset hint marker'],
      metrics: { secretScore: 42 },
    },
  });
  const registry = new Registry();
  t.after(() => registry.dispose());
  await registerBuiltins(registry);
  const harness = await Recipe.load(
    'examples/harness/dsh-harness2/recipe.yaml',
    registry,
  );
  const collectBlind = (kind: 'memory' | 'reflection') =>
    f.collect('blind-' + kind, 2, {
      kind,
      view: harness[kind]?.evidenceView,
    });
  const execution = await collectBlind('reflection');
  for (const blind of [execution, await collectBlind('memory')]) {
    assert.equal(blind.snapshot.evidenceView, 'execution');
    assert.equal(
      object(blind.snapshot.files)['context/evolution/training-summary.json'],
      undefined,
    );
    assert.doesNotMatch(
      JSON.stringify(blind.snapshot.files),
      /authorized returned hint|secretScore|scoring input marker|dataset hint marker/,
    );
  }
  const descriptors = execution.snapshot.sources as JsonObject[];
  assert.equal(descriptors.length, 1);
  assert.equal(descriptors[0]!.artifactRef, publicRef);
  assert.equal(descriptors[0]!.path, 'public.xlsx');
  assert.equal((descriptors[0]!.associations as JsonObject[]).length, 2);
  assert.equal(
    Object.values(object(execution.snapshot.files)).filter(
      (value) => value === 'public execution',
    ).length,
    1,
  );
  const training = await f.collect('training', 2, {
    configDigest: 'training-module',
    view: 'training-summary',
    maxBytes: 4 * 1024 * 1024,
  });
  const delivered = JSON.stringify(training.snapshot.files);
  assert.equal(delivered.includes('authorized returned hint'), true);
  assert.equal(delivered.includes('HINT_END'), true);
  assert.equal(delivered.includes('private verifier marker'), false);
  assert.equal(delivered.includes('public execution'), true);
  assert.equal(delivered.includes('scoring input marker'), false);
});

test('Reflection uses the shared evidence budget for summary previews and preserves its snapshot on retry', async (t) => {
  const f = await fixture(t);
  const text = 'x'.repeat(9 * 1024 * 1024);
  const artifactRef = await f.artifacts.putJson({ text });
  const evidenceIndexRef = await f.artifacts.putJson({
    entries: [{ kind: 'final-text', access: 'execution', artifactRef }],
  });
  await f.facts.write('measurements', 'measurement', {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'measurement',
    experimentId: 'experiment',
    evidenceIndexRef,
  });
  await f.call('observe', 'proposer', 1, {
    output: { measurementRef: 'measurement' },
  });
  const collect = (id: string, maxBytes?: number) =>
    f.collect(id, 2, {
      view: 'training-summary',
      window: 'cumulative',
      ...(maxBytes && { maxBytes }),
    });
  const preview = (snapshot: JsonObject) =>
    JSON.parse(
      string(object(snapshot.files)['context/evolution/training-summary.json']),
    ).measurements[0].evidence[0].preview;
  const first = await collect('default');
  assert.equal(preview(first.snapshot).text.length, text.length);
  const bounded = await collect('bounded', 8192);
  const excerpt = preview(bounded.snapshot);
  assert.ok(excerpt.text.length > 0 && excerpt.text.length < 8192);
  assert.equal(excerpt.truncated, true);
  const read = t.mock.method(f.artifacts, 'readJson');
  assert.deepEqual((await collect('default')).result, first.result);
  assert.equal(read.mock.callCount(), 0);
});

test('default training reserves access to comparisons, metrics and the window index under a tight evidence budget', async (t) => {
  const f = await fixture(t);
  const trace = JSON.stringify({
    text: 'a large execution trace '.repeat(10_000),
    type: 'output',
  });
  const artifactRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [
      {
        path: 'trajectory.jsonl',
        mode: 0o644,
        base64: Buffer.from(trace).toString('base64'),
      },
    ],
  });
  const evidenceIndexRef = await f.artifacts.putJson({
    entries: [{ kind: 'trajectory', access: 'execution', artifactRef }],
  });
  await f.facts.write('measurements', 'measurement', {
    schemaVersion: 'rsi.measurement/v1',
    experimentId: 'experiment',
    ref: 'measurement',
    evidenceIndexRef,
    metrics: { latency: 12.75 },
  });
  await f.call('observe', 'proposer', 1, {
    output: {
      measurementRef: 'measurement',
      reason: 'large receipt '.repeat(4000),
    },
  });
  const limit = 8192;
  const signal = new AbortController().signal;
  const context = f.context.extend({
    signal,
    scope: { id: 'bounded-training', signal, limits: { evidenceBytes: limit } },
  });
  const { result, snapshot } = await f.collect('bounded-training', 2, {
    kind: 'memory',
    context,
    maxBytes: limit,
    observe: { includeCandidateDiffs: true },
  });
  assert.equal(snapshot.evidenceView, 'training');
  await assert.rejects(
    evolutionContext(
      'memory',
      [string(result.ref)],
      context.extend({
        scope: { id: 'other', signal, limits: { evidenceBytes: limit } },
      }),
    ),
    /ownership/,
  );
  const delivered = await evolutionContext(
    'memory',
    [string(result.ref)],
    context,
  );
  const files = delivered.files;
  assert.ok(files);
  const scores = JSON.parse(
    string(files['context/evolution/training-summary.json']),
  );
  assert.equal(scores.measurements[0].metrics.latency, 12.75);
  assert.deepEqual(
    JSON.parse(string(files['context/evolution/comparisons.json'])).candidates,
    [],
  );
  assert.equal(
    JSON.parse(string(files['context/evolution/index.json'])).indexes[0]
      .calls[0].callId,
    'observe',
  );
  assert.ok(
    Object.values(files).reduce<number>((sum, text) => {
      assert.equal(typeof text, 'string');
      return sum + Buffer.byteLength(String(text));
    }, 0) <= limit,
  );
  assert.doesNotMatch(
    string(files['context/evolution/calls/observe.json']),
    /12\.75/,
  );
  const { snapshot: full } = await f.collect('full-training', 2, {
    kind: 'memory',
    configDigest: 'unbounded',
  });
  const details = object(full.files);
  assert.match(
    string(details['context/evolution/evaluation-index.json']),
    /0\.txt/,
  );
  assert.match(
    string(details['context/evolution/packets/index.json']),
    /packets/,
  );
  assert.equal(string(details['context/evolution/evidence/0/0/0.txt']), trace);
});

test('held-out measurements cannot expose selector values or nested Agent receipts and workspaces', async (t) => {
  const f = await fixture(t);
  await f.call('validate', 'evaluator', 1, {
    path: 'steps/validate',
    output: {
      measurementRef: 'holdout-result',
      reason: 'HELD_OUT_MEASUREMENT',
    },
  });
  const workspace = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [
      {
        path: 'held-out.txt',
        mode: 0o644,
        base64: Buffer.from('PRIVATE_WORKSPACE').toString('base64'),
      },
    ],
  });
  await f.facts.write('evidence-views', 'evidence-prior', {
    experimentId: 'experiment',
    capturedAt: at(0),
    measurementRefs: ['holdout-result'],
  });
  const inputs: JsonObject[] = [
    { incumbentMeasurementRef: 'holdout-result' },
    { candidateMeasurementRef: 'holdout-result' },
    {},
    { measurementRef: 'holdout-result' },
    { measurementRefs: ['holdout-result'] },
    { evidenceRefs: ['evidence-prior'] },
    { diagnosticMeasurementRef: 'holdout-result' },
    { candidateDiagnosticMeasurementRef: 'holdout-result' },
    { baselineMeasurementRef: 'holdout-result' },
  ];
  for (const [i, input] of inputs.entries()) {
    const id = 'select-' + i;
    await f.call(id, 'selector', 2, {
      path: 'steps/select',
      contractId: 'contract.selector-metrics',
      input,
      output: {
        ...(i === 2 ? { measurementRef: 'holdout-result' } : {}),
        accepted: true,
        selectedValue: 734.51,
        candidateValue: 734.52,
        incumbentValue: 734.53,
      },
    });
    await f.call('nested-' + i, 'agent', 2, {
      parentCallId: id,
      output: { text: 'PRIVATE_CHILD' },
      agentProjectArtifactRef: workspace,
    });
  }
  await f.call('safe-parent', 'proposer', 2);
  await f.call('restricted-agent', 'agent', 2, {
    parentCallId: 'safe-parent',
    input: { measurementRefs: ['holdout-result'] },
    output: { text: 'PRIVATE_CHILD' },
    agentProjectArtifactRef: workspace,
  });
  await f.call('nested-grandchild', 'agent', 2, {
    parentCallId: 'restricted-agent',
    output: { text: 'PRIVATE_CHILD' },
    agentProjectArtifactRef: workspace,
  });
  for (const view of ['execution', 'training', 'training-summary'] as const) {
    const { snapshot } = await f.collect(view, 3, {
      view,
      configDigest: view,
      observe: { excludeSteps: ['steps/validate'] },
    });
    assert.deepEqual(snapshot.measurementRefs, []);
    const files = object(snapshot.files);
    for (const i of inputs.keys()) {
      const record = JSON.parse(
        string(files[`context/evolution/calls/select-${i}.json`]),
      );
      assert.equal(record.output.accepted, true);
      assert.doesNotMatch(
        JSON.stringify(record),
        /selectedValue|incumbentValue|candidateValue|734\.5/,
      );
    }
    assert.doesNotMatch(
      JSON.stringify(files),
      /HELD_OUT_MEASUREMENT|PRIVATE_CHILD|PRIVATE_WORKSPACE|nested-|restricted-agent/,
    );
  }
});

test('recovery finds a durably prepared snapshot before its controller link was saved', async (t) => {
  const f = await fixture(t);
  await f.call('first', 'proposer', 1);
  const original = await f.collect('same-invocation', 3);
  await f.call('late-durable-receipt', 'proposer', 2);
  const recovered = await f.collect('same-invocation', 3);
  assert.deepEqual(recovered, original);
  assert.deepEqual(recovered.result.callIds, ['first']);
  const changed = {
    ...original.snapshot,
    callCount: 2,
    callIds: ['first', 'late-durable-receipt'],
  };
  await f.facts.write('evidence-views', 'evidence-inconsistent', changed);
  await assert.rejects(
    f.collect('same-invocation', 3),
    /inconsistent persisted evidence/,
  );
});

test('composition source identities survive projection without expanding unselected histories', async (t) => {
  const f = await fixture(t);
  await f.call('hidden-producer', 'otherProposer', 1, {
    output: {
      candidateRef: 'source-candidate',
      rationale: 'unselected producer history marker',
    },
  });
  await f.call('composition', 'composer', 2, {
    input: {
      parent: 'base',
      sources: [
        {
          candidateRef: 'source-candidate',
          measurementRef: 'unloaded-measurement',
        },
        { candidateRef: 'second-source' },
      ],
    },
    output: { candidateRef: 'composed' },
  });
  const { snapshot } = await f.collect('composition-reflection', 3, {
    observe: { bindings: ['composer'] },
  });
  const calls = object(snapshot.index).calls as JsonObject[];
  assert.equal(calls.length, 1);
  assert.deepEqual(object(calls[0]!.relationships).sources, [
    { candidate: 'source-candidate', measurement: 'unloaded-measurement' },
    { candidate: 'second-source', measurement: null },
  ]);
  assert.deepEqual(snapshot.measurementRefs, []);
  assert.equal(
    JSON.stringify(snapshot).includes('unselected producer history marker'),
    false,
  );
});

test('a rejected trigger with failed evidence preparation still bounds the next window without admitting its calls', async (t) => {
  const f = await fixture(t);
  await f.call('old-primary', 'proposer', 1, {
    output: { candidateRef: 'candidate', measurementRef: 'broken-measurement' },
    input: { parent: 'base' },
  });
  const corruptIndex = await f.artifacts.putJson({
    entries: 'invalid evidence index',
  });
  await f.facts.write('measurements', 'broken-measurement', {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'broken-measurement',
    experimentId: 'experiment',
    evidenceIndexRef: corruptIndex,
  });
  await assert.rejects(
    f.collect('rejected-trigger', 2),
    /Invalid Measurement evidence index/,
  );
  assert.deepEqual(await f.facts.list('evidence-views'), []);
  await f.facts.write('evolution-runs', 'rejected-trigger', {
    kind: 'reflection',
    evolutionId: 'rejected-trigger',
    experimentId: 'experiment',
    policyScopeId: 'root',
    configDigest: 'module',
    stepPath: 'first',
    startedAt: at(2),
    status: 'rejected',
  });
  await f.call('late-unadmitted-result', 'evaluator', 3, {
    input: { candidateRef: 'candidate' },
    output: {},
    status: 'failed',
  });
  await f.call('new-primary', 'proposer', 3);
  const later = await f.collect('next-trigger', 4);
  assert.deepEqual(later.result.callIds, ['new-primary']);
  assert.equal(later.snapshot.windowStart, at(2));
  assert.equal(later.result.callCount, 1);
  assert.deepEqual(object(later.snapshot.index).lateResults, []);
  assert.equal(JSON.stringify(later.snapshot).includes('old-primary'), false);
  assert.equal(
    JSON.stringify(later.snapshot).includes('late-unadmitted-result'),
    false,
  );
});

test('prepared snapshot recovery rejects a changed evidence view or module configuration digest', async (t) => {
  const f = await fixture(t);
  await f.call('primary', 'proposer', 1);
  const prepared = await f.collect('same-invocation', 2, {
    configDigest: 'first-config',
  });
  await assert.rejects(
    f.collect('same-invocation', 2, {
      priorRef: string(prepared.result.ref),
      configDigest: 'first-config',
      view: 'training-summary',
    }),
    /snapshot ownership mismatch/,
  );
  await assert.rejects(
    f.collect('same-invocation', 2, {
      priorRef: string(prepared.result.ref),
      configDigest: 'changed-config',
    }),
    /snapshot ownership mismatch/,
  );
  await assert.rejects(
    f.collect('same-invocation', 2, { configDigest: 'changed-config' }),
    /inconsistent persisted evidence/,
  );
});

test('authorized empty execution files remain readable by the Reflection Agent and deduplicate normally', async (t) => {
  const f = await fixture(t);
  const executionRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [
      { path: 'stderr.txt', mode: 0o644, base64: '' },
      {
        path: 'stdout.txt',
        mode: 0o644,
        base64: Buffer.from('available output').toString('base64'),
      },
    ],
  });
  const evidenceIndexRef = await f.artifacts.putJson({
    entries: [
      {
        kind: 'trajectory',
        access: 'execution',
        artifactRef: executionRef,
        integrity: 'complete',
      },
      {
        kind: 'trajectory',
        access: 'execution',
        artifactRef: executionRef,
        integrity: 'complete',
      },
    ],
  });
  await f.facts.write('measurements', 'measurement', {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'measurement',
    experimentId: 'experiment',
    evidenceIndexRef,
  });
  await f.call('observer', 'proposer', 1, {
    output: { measurementRef: 'measurement' },
  });
  const { result, snapshot } = await f.collect('empty-execution', 2);
  const emptyPaths = Object.entries(object(snapshot.files))
    .filter(([, content]) => content === '')
    .map(([path]) => path);
  assert.equal(emptyPaths.length, 1);
  const emptyPath = emptyPaths[0]!;
  const resourcePath = 'bindings/proposer/resources/instructions/initial.md';
  const resourceRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [
      {
        path: resourcePath,
        mode: process.platform === 'win32' ? 0o666 : 0o644,
        base64: '',
      },
    ],
  });
  const prompt = join(f.root, 'reflection-prompt.md');
  await writeFile(prompt, 'Inspect authorized execution files.');
  let modelRequests = 0;
  const context: RuntimeContext = f.context.extend({
    signal: new AbortController().signal,
    invokeAgent: async (_binding, request) =>
      runResourceEditor(context, request, async (cwd) => {
        modelRequests++;
        assert.equal(await readFile(join(cwd, emptyPath), 'utf8'), '');
        assert.equal(
          await readFile(join(cwd, 'candidate', resourcePath), 'utf8'),
          '',
        );
        const files = await readdir(join(cwd, 'context'), {
          recursive: true,
          withFileTypes: true,
        });
        const contents = await Promise.all(
          files
            .filter((file) => file.isFile())
            .map((file) => readFile(join(file.parentPath, file.name), 'utf8')),
        );
        assert.equal(
          contents.filter((content) => content === 'available output').length,
          1,
        );
        return 'Empty captured stderr is readable evidence';
      }),
  });
  const operation = await createReflectionAgent({ prompt }, context);
  try {
    const output = await operation.execute(
      {
        draftId: 'draft',
        parentRevision: 'initial',
        resourceRef,
        goal: 'Inspect execution',
        evidenceRefs: [string(result.ref)],
        editConstraints: {},
      },
      context,
    );
    assert.equal(output.status, 'no-change');
    assert.equal(modelRequests, 1);
  } finally {
    await operation.dispose();
  }
});

test('ASCII PDF delivery reaches the Reflection Agent as page previews through evidence collection', async (t) => {
  const f = await fixture(t);
  const bytes = await readFile(
    new URL('../fixtures/reflection/pages.pdf', import.meta.url),
  );
  assert.match(
    new TextDecoder('utf8', { fatal: true }).decode(bytes),
    /^%PDF-/,
  );
  const artifactRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [
      { path: 'pages.PDF', mode: 0o644, base64: bytes.toString('base64') },
    ],
  });
  const evidenceIndexRef = await f.artifacts.putJson({
    entries: ['first-task', 'second-task'].map((itemId) => ({
      kind: 'delivery',
      access: 'delivery',
      artifactRef,
      integrity: 'complete',
      itemId,
    })),
  });
  await f.facts.write('measurements', 'measurement', {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'measurement',
    experimentId: 'experiment',
    evidenceIndexRef,
  });
  await f.call('observer', 'proposer', 1, {
    output: { measurementRef: 'measurement' },
  });
  const { result, snapshot } = await f.collect('pdf-evidence', 2);
  const sources = snapshot.sources as JsonObject[];
  assert.equal(sources.length, 1);
  assert.equal(sources[0]!.path, 'pages.PDF');
  assert.equal((sources[0]!.associations as JsonObject[]).length, 2);
  assert.doesNotMatch(JSON.stringify(snapshot.files), /%PDF-/);
  const resourceRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [],
  });
  const prompt = join(f.root, 'prompt.md');
  await writeFile(prompt, 'Inspect the delivery.');
  let requests = 0;
  const context: RuntimeContext = f.context.extend({
    signal: new AbortController().signal,
    invokeAgent: async (_binding, request) =>
      runResourceEditor(context, request, async (directory) => {
        requests++;
        const index = object(
          JSON.parse(
            await readFile(
              join(directory, 'context/evolution/index.json'),
              'utf8',
            ),
          ),
        );
        const previews = index.previews as JsonObject[];
        assert.equal(previews.length, 1);
        assert.equal(previews[0]!.inspection, 'complete');
        assert.equal(object(previews[0]!.source).artifactRef, artifactRef);
        assert.deepEqual(previews[0]!.locations, [
          { page: 1, extractableText: true },
          { page: 2, extractableText: true },
          { page: 3, extractableText: false },
        ]);
        const preview = await readFile(
          join(directory, string(previews[0]!.path)),
          'utf8',
        );
        assert.match(preview, /Page 1\nFirst page/);
        assert.match(preview, /Page 2\nSecond page/);
        assert.match(preview, /Page 3\n\[No extractable text/);
        const files = await readdir(join(directory, 'context'), {
          recursive: true,
          withFileTypes: true,
        });
        for (const file of files.filter((file) => file.isFile()))
          assert.doesNotMatch(
            await readFile(join(file.parentPath, file.name), 'utf8'),
            /%PDF-/,
          );
        return 'Read all three pages';
      }),
  });
  const operation = await createReflectionAgent({ prompt }, context);
  try {
    assert.equal(
      (
        await operation.execute(
          {
            draftId: 'draft',
            parentRevision: 'initial',
            resourceRef,
            goal: 'Inspect delivery',
            evidenceRefs: [string(result.ref)],
            editConstraints: {},
          },
          context,
        )
      ).status,
      'no-change',
    );
    assert.equal(requests, 1);
  } finally {
    await operation.dispose();
  }
});

test('an observed binding with no new current-version call exposes only its direct resource difference', async (t) => {
  const f = await fixture(t);
  const resource = async (content: string) =>
    f.artifacts.putJson({
      kind: 'file-tree',
      files: [
        {
          path: 'bindings/proposer/resources/instructions/rules.md',
          mode: 0o644,
          base64: Buffer.from(content).toString('base64'),
        },
      ],
    });
  await f.facts.write('revisions', 'initial', {
    ref: 'initial',
    experimentId: 'experiment',
    binding: 'proposer',
    kind: 'initial',
    resourceRef: await resource('original rule'),
  });
  await f.call('before-call', 'proposer', 1, { revisionRef: null });
  await f.collect('r1', 2);
  await f.facts.write('revisions', 'generated-final', {
    ref: 'generated-final',
    experimentId: 'experiment',
    binding: 'proposer',
    parentRef: 'initial',
    resourceRef: await resource('revised rule'),
  });
  const emptyWindow = await f.collect('r2', 3, {
    currentRevisionRefs: {
      proposer: 'generated-final',
      unselected: 'must-not-load',
    },
  });
  assert.equal(emptyWindow.result.callCount, 0);
  assert.deepEqual(emptyWindow.result.callIds, []);
  assert.deepEqual(object(emptyWindow.snapshot.index).calls, []);
  const comparisons = object(emptyWindow.snapshot.index)
    .comparisons as JsonObject[];
  assert.equal(comparisons.length, 1);
  assert.equal(comparisons[0]!.binding, 'proposer');
  assert.equal(comparisons[0]!.callId, null);
  assert.equal(comparisons[0]!.previousCallId, null);
  assert.equal(comparisons[0]!.afterExecution, 'not-in-window');
  assert.equal(comparisons[0]!.resourceOnly, true);
  assert.match(
    string(comparisons[0]!.limitation),
    /No current-version execution call/,
  );
  const files = object(emptyWindow.snapshot.files);
  assert.match(
    string(
      files['context/evolution/versions/generated-final-difference.patch'],
    ),
    /-original rule\n\+revised rule/,
  );
  assert.equal(
    files[
      'context/evolution/versions/initial/bindings/proposer/resources/instructions/rules.md'
    ],
    'original rule',
  );
  assert.equal(
    files[
      'context/evolution/versions/generated-final/bindings/proposer/resources/instructions/rules.md'
    ],
    'revised rule',
  );
  assert.equal(JSON.stringify(files).includes('before-call'), false);
  await f.call('new-memory-call', 'memoryUpdater', 4);
  const next = await f.collect('r3', 5, {
    observe: { bindings: ['proposer', 'memoryUpdater'] },
    currentRevisionRefs: { proposer: 'generated-final' },
  });
  assert.equal(next.result.callCount, 1);
  assert.deepEqual(next.result.callIds, ['new-memory-call']);
  assert.deepEqual(
    (object(next.snapshot.index).calls as JsonObject[]).map(
      (entry) => entry.callId,
    ),
    ['new-memory-call'],
  );
  assert.equal(
    (object(next.snapshot.index).comparisons as JsonObject[])[0]!
      .afterExecution,
    'not-in-window',
  );
});

test('numeric-only revision history exposes the previous and current values of observed bindings', async (t) => {
  const f = await fixture(t);
  const proposer = 'parameters/proposer.json';
  for (const [ref, parentRef, value] of [
    ['initial-numeric', null, 5],
    ['next-numeric', 'initial-numeric', 2],
  ] as const) {
    const resourceRef = await f.artifacts.putJson({
      kind: 'file-tree',
      files: [
        {
          path: proposer,
          mode: 0o644,
          base64: Buffer.from(
            JSON.stringify({ '/historyWindow': value }),
          ).toString('base64'),
        },
        {
          path: 'parameters/other.json',
          mode: 0o644,
          base64: Buffer.from('unobserved parameter').toString('base64'),
        },
      ],
    });
    await f.facts.write('revisions', ref, {
      ref,
      parentRef,
      rootRef: 'initial-numeric',
      experimentId: 'experiment',
      kind: parentRef ? 'generated' : 'initial',
      bindings: ['proposer', 'other'],
      sourceRoots: [],
      targetRules: {
        proposer: {
          parameters: { '/historyWindow': { minimum: 0, maximum: 10 } },
        },
        other: { parameters: { '/threshold': { minimum: 0, maximum: 1 } } },
      },
      resourceRef,
    });
  }
  const result = await f.collect('compare-numeric', 1, {
    observe: { bindings: ['proposer'] },
    currentRevisionRefs: { proposer: 'next-numeric', other: 'next-numeric' },
  });
  const files = object(result.snapshot.files);
  assert.equal(
    files['context/evolution/versions/initial-numeric/' + proposer],
    '{"/historyWindow":5}',
  );
  assert.equal(
    files['context/evolution/versions/next-numeric/' + proposer],
    '{"/historyWindow":2}',
  );
  const patch = string(
    files['context/evolution/versions/next-numeric-difference.patch'],
  );
  assert.match(patch, /historyWindow":5/);
  assert.match(patch, /historyWindow":2/);
  assert.doesNotMatch(
    JSON.stringify(files),
    /unobserved parameter|parameters\/other/,
  );
});

test('a joint revision comparison emits one patch restricted to observed resource members', async (t) => {
  const f = await fixture(t);
  const roots = await resolveCoveringRoots([
    {
      binding: 'proposer',
      pointer: '/instructions',
      kind: 'directory',
      path: join(f.root, 'instructions'),
    },
    {
      binding: 'summarizer',
      pointer: '/prompt',
      kind: 'file',
      path: join(f.root, 'instructions/summary.md'),
    },
    {
      binding: 'other',
      pointer: '/prompt',
      kind: 'file',
      path: join(f.root, 'other.md'),
    },
  ]);
  const instructions = 'resources/proposer/instructions';
  for (const [ref, parentRef, suffix] of [
    ['first', null, 'initial'],
    ['second', 'first', 'updated'],
  ] as const) {
    const resourceRef = await f.artifacts.putJson({
      kind: 'file-tree',
      files: [
        [instructions + '/summary.md', suffix + ' summary'],
        [instructions + '/proposal.md', suffix + ' proposal'],
        ['resources/other/prompt', 'private-other-content'],
        ['manifest.json', 'private-manifest-content'],
      ].map(([path, content]) => ({
        path: path!,
        mode: 0o644,
        base64: Buffer.from(content!).toString('base64'),
      })),
    });
    await f.facts.write('revisions', ref, {
      ref,
      parentRef,
      rootRef: 'first',
      experimentId: 'experiment',
      kind: parentRef ? 'generated' : 'initial',
      bindings: ['proposer', 'summarizer', 'other'],
      sourceRoots: roots,
      resourceRef,
    });
  }
  const currentRevisionRefs = {
    proposer: 'second',
    summarizer: 'second',
    other: 'second',
  };
  const parentAndChild = await f.collect('r1', 1, {
    observe: {
      bindings: ['proposer', 'summarizer', 'other'],
      excludeBindings: ['other'],
    },
    currentRevisionRefs,
  });
  const files = object(parentAndChild.snapshot.files);
  assert.deepEqual(
    Object.keys(files).filter((p) => p.endsWith('-difference.patch')),
    ['context/evolution/versions/second-difference.patch'],
  );
  assert.match(
    string(files['context/evolution/versions/second-difference.patch']),
    /updated proposal/,
  );
  assert.match(
    string(files['context/evolution/versions/second-difference.patch']),
    /updated summary/,
  );
  assert.doesNotMatch(
    JSON.stringify(files),
    /private-other-content|private-manifest-content/,
  );
  const childOnly = await f.collect('r2', 2, {
    observe: { bindings: ['summarizer'] },
    currentRevisionRefs,
  });
  const childFiles = object(childOnly.snapshot.files);
  assert.match(
    string(childFiles['context/evolution/versions/second-difference.patch']),
    /updated summary/,
  );
  assert.doesNotMatch(
    JSON.stringify(childFiles),
    /updated proposal|proposal\.md|private-other-content/,
  );
  const initial = await f.facts.read('revisions', 'first');
  await f.facts.write('revisions', 'intervening', {
    ...initial,
    ref: 'intervening',
    parentRef: 'first',
    kind: 'generated',
    changedBindings: ['proposer'],
  });
  await f.facts.write('revisions', 'latest', {
    ...(await f.facts.read('revisions', 'second')),
    ref: 'latest',
    parentRef: 'intervening',
    changedBindings: ['summarizer'],
  });
  await f.call('previous-summary', 'summarizer', 3, { revisionRef: 'first' });
  await f.collect('r3', 4, { observe: { bindings: ['summarizer'] } });
  await f.call('next-summary', 'summarizer', 5, { revisionRef: 'latest' });
  const { snapshot } = await f.collect('r4', 6, {
    observe: { bindings: ['summarizer'] },
  });
  const [comparison] = object(snapshot.index).comparisons as JsonObject[];
  assert.equal(comparison?.parentRevisionRef, 'intervening');
  assert.equal(comparison?.previousCallId, 'previous-summary');
  assert.equal(comparison?.callId, 'next-summary');
});

test('Reflection reads the current retry conversation and its payloads', async (t) => {
  const f = await fixture(t);
  await f.call('proposal', 'proposer', 2);
  await f.call('agent', 'agent', 1, {
    parentCallId: 'proposal',
    attemptId: 'retry',
  });
  const recorder = new FileAgentRecorder(
    join(f.root, 'experiments/experiment/traces/agent/attempts/retry'),
  );
  recorder.record({
    runId: 'main',
    event: {
      type: 'message.completed',
      messageId: 'result',
      role: 'assistant',
      text: 'retry payload '.repeat(1000) + 'CURRENT_RETRY_TAIL',
    },
  });
  recorder.close();
  const { snapshot } = await f.collect('retried', 3);
  assert.match(
    string(
      object(snapshot.files)[
        'context/evolution/calls/proposal-trace-agent.jsonl'
      ],
    ),
    /CURRENT_RETRY_TAIL/,
  );
});

test('cumulative Reflection rereads earlier completed rounds and freezes each scoped boundary', async (t) => {
  const f = await fixture(t);
  const options = { window: 'cumulative' as const, policyScopeId: 'scope' };
  await f.call('early', 'proposer', 1, { parentCallId: 'scope' });
  await f.call('other', 'proposer', 2, { parentCallId: 'other-scope' });
  await f.collect('first', 2, options);
  await f.call('later', 'proposer', 3, { parentCallId: 'scope' });
  await f.call('future', 'proposer', 5, { parentCallId: 'scope' });
  const second = await f.collect('second', 4, options);
  assert.deepEqual(second.result.callIds, ['early', 'later']);
  assert.equal(second.snapshot.windowStart, null);
  assert.deepEqual(await f.collect('second', 4, options), second);
  await assert.rejects(
    f.collect('second', 4, {
      ...options,
      window: 'incremental',
      priorRef: string(second.result.ref),
    }),
    /ownership mismatch/,
  );
});

test('Reflection admits a summary only through its configured evidence rules', async (t) => {
  const f = await fixture(t);
  const body = {
    experimentId: 'experiment',
    source: 'source',
    text: 'allowed',
  };
  await f.call('source', 'producer', 1);
  await f.call('derived', 'summary', 2, {
    contractId: 'contract.summarizer-example',
    input: { source: 'source', text: 'DERIVED_DETAILS' },
    output: { summaryRef: await f.artifacts.putJson(body) },
  });
  await f.call('child', 'agent', 2, {
    parentCallId: 'derived',
    input: { text: 'CHILD_DETAILS' },
  });
  const summaryEvidence: SummaryEvidence = {
    matches: (record) => record.contractId === 'contract.summarizer-example',
    sourcesAllowed: (calls) => (call) =>
      calls.some(({ record }) => record.callId === call.input.source),
    matchesArtifact: (call, value) => value.source === call.input.source,
  };
  const options = {
    observe: {},
    window: 'cumulative' as const,
    summaryEvidence,
  };
  const path = 'context/evolution/calls/derived-summary.json';
  const visible = await f.collect('admitted', 3, options);
  assert.deepEqual(
    JSON.parse(string(object(visible.snapshot.files)[path])),
    body,
  );
  const hidden = await f.collect('excluded', 3, {
    ...options,
    observe: { excludeBindings: ['producer'] },
  });
  assert.equal(object(hidden.snapshot.files)[path], undefined);
  const unconfigured = await f.collect('unconfigured', 3, {
    observe: {},
    window: 'cumulative',
  });
  for (const result of [hidden, unconfigured])
    assert.doesNotMatch(
      JSON.stringify(result.snapshot.files),
      /DERIVED_DETAILS|CHILD_DETAILS|derived-summary/,
    );
});

test('Reflection mounts scoped operator round summaries only in training views with access to their sources', async (t) => {
  const f = await fixture(t);
  for (const [id, measurementRef] of [
    ['assess', 'm0'],
    ['profile', 'p0'],
    ['failed-evaluation', 'm1'],
  ]) {
    await f.call(id, 'eval', 1, {
      path: 'steps/' + id,
      contractId: 'contract.operatorbench',
      output: { measurementRef },
    });
  }
  const proposal = {
    action: 'propose',
    status: 'created',
    candidateRef: 'candidate',
    analysisRef: 'analysis',
    rationale: 'Try a tile change',
  };
  const repair = {
    action: 'repair',
    status: 'failed',
    candidateRef: 'candidate',
    analysisRef: 'analysis',
    rationale: 'REPAIR_RATIONALE',
  };
  await f.call('propose', 'proposer', 2, {
    contractId: 'contract.proposer-operator',
    input: {
      action: 'propose',
      phase: 'metrics',
      round: 1,
      parentCandidateRef: 'base',
      incumbentMeasurementRef: 'm0',
      diagnosticMeasurementRef: 'p0',
    },
    output: proposal,
  });
  const repairReceipt = {
    contractId: 'contract.proposer-operator',
    input: {
      action: 'repair',
      phase: 'metrics',
      round: 1,
      analysisRef: 'analysis',
      failedCandidateRef: 'candidate',
      measurementRef: 'm1',
      repairIndex: 1,
    },
    output: repair,
  };
  await f.call('repair', 'proposer', 2, {
    ...repairReceipt,
    path: 'steps/repair',
  });
  // An identical action emitted by a different scoped call cannot authorize the hidden repair.
  await f.call('another-repair', 'proposer', 2, {
    ...repairReceipt,
    parentCallId: 'another-policy',
  });
  const identity = {
    round: 1,
    parentCandidateRef: 'base',
    analysisRef: 'analysis',
    candidateDiagnosticMeasurementRef: null,
    incumbentMeasurementRef: 'm0',
    decisionRef: null,
    measurementRefs: ['m1'],
    candidateRefs: ['candidate'],
  };
  const summary = {
    ...identity,
    schemaVersion: 'rsi.operator-metrics-summary/v1',
    experimentId: 'experiment',
    actionSummary:
      'propose: created; Try a tile change\nrepair: failed; REPAIR_RATIONALE',
    facts: { baselineMs: 5, candidateMs: null, outcome: 'verification-failed' },
  };
  const receipt = {
    contractId: 'contract.summarizer-operator',
    input: { ...identity, phase: 'metrics', actions: [proposal, repair] },
  };
  await f.call('round', 'summary', 3, {
    ...receipt,
    output: { summaryRef: await f.artifacts.putJson(summary) },
  });
  const agentProjectArtifactRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [
      {
        path: 'context/input.json',
        mode: 0o644,
        base64: Buffer.from('SUMMARY_WORKSPACE').toString('base64'),
      },
    ],
  });
  await f.call('summarizer-agent', 'agent', 3, {
    parentCallId: 'round',
    input: { message: 'SUMMARY_CHILD' },
    agentProjectArtifactRef,
  });
  const agentDirectory = join(
    f.root,
    'experiments/experiment/traces/summarizer-agent',
  );
  await mkdir(agentDirectory, { recursive: true });
  const recorder = new FileAgentRecorder(agentDirectory);
  recorder.record({
    runId: 'main',
    event: { type: 'task.submitted', text: 'SUMMARY_TRACE' },
  });
  recorder.close();
  const withheld = {
    foreign: { ...summary, experimentId: 'other' },
    mismatched: { ...summary, candidateRefs: ['other-candidate'] },
    differentActions: {
      ...summary,
      actionReportRef: await f.artifacts.putJson({ actions: [proposal] }),
    },
    private: { ...summary, access: 'private' },
  };
  for (const [id, body] of Object.entries(withheld)) {
    await f.call(id, 'summary', 3, {
      ...receipt,
      output: { summaryRef: await f.artifacts.putJson(body) },
    });
  }
  const bindings = ['eval', 'proposer', 'summary', 'agent'];
  const options = {
    summaryEvidence: operatorSummaryEvidence,
    view: 'training-summary' as const,
    window: 'cumulative' as const,
    observe: { bindings },
  };
  const files = object((await f.collect('full', 4, options)).snapshot.files);
  const path = 'context/evolution/calls/round-summary.json';
  assert.deepEqual(JSON.parse(string(files[path])), summary);
  for (const id of Object.keys(withheld))
    assert.equal(
      files[`context/evolution/calls/${id}-summary.json`],
      undefined,
    );
  const blind = await f.collect('execution', 4, {
    ...options,
    view: 'execution',
  });
  assert.equal(object(blind.snapshot.files)[path], undefined);
  assert.match(JSON.stringify(blind.snapshot.files), /SUMMARY_CHILD/);
  assert.match(JSON.stringify(blind.snapshot.files), /SUMMARY_WORKSPACE/);
  assert.match(JSON.stringify(blind.snapshot.files), /SUMMARY_TRACE/);
  const hidden = await f.collect('hidden', 4, {
    ...options,
    observe: { bindings, excludeSteps: ['steps/profile'] },
  });
  assert.equal(object(hidden.snapshot.files)[path], undefined);
  for (const view of ['training', 'execution', 'training-summary'] as const) {
    const hiddenRepair = await f.collect('hidden-repair-' + view, 4, {
      ...options,
      view,
      observe: { bindings, excludeSteps: ['steps/repair'] },
    });
    assert.equal(object(hiddenRepair.snapshot.files)[path], undefined);
    for (const [file, content] of Object.entries(
      object(hiddenRepair.snapshot.files),
    )) {
      if (file === 'context/evolution/calls/another-repair.json') continue;
      assert.doesNotMatch(
        string(content),
        /REPAIR_RATIONALE|SUMMARY_CHILD|SUMMARY_WORKSPACE|SUMMARY_TRACE/,
        file,
      );
    }
  }
});

test('Reflection checks the actual Memory evidence and its ancestors before admitting any derived content', async (t) => {
  const f = await fixture(t);
  await f.call('train', 'evaluator', 1, {
    path: 'steps/train',
    input: { taskIds: ['train'] },
  });
  await f.call('private', 'evaluator', 1, {
    path: 'steps/renamed',
    input: { taskIds: ['validation'] },
    output: { note: 'HELD_OUT' },
  });
  await f.facts.write('evidence-views', 'evidence-memory', {
    experimentId: 'experiment',
    moduleKind: 'memory',
    evidenceView: 'training',
    callIds: ['private'],
    measurementRefs: [],
  });
  await f.call('remember', '_memory', 2, {
    path: 'evolution/old',
    input: { evidenceRefs: ['evidence-memory'] },
    output: { reason: 'HELD_OUT' },
  });
  await f.facts.write('memory-revisions', 'memory-1', {
    ref: 'memory-1',
    kind: 'generated',
    experimentId: 'experiment',
    evolutionId: 'old',
  });
  await f.call('update', '_memory', 3, {
    path: 'evolution/new',
    input: { parentVersionRef: 'memory-1' },
    output: { reason: 'HELD_OUT' },
  });
  await f.call('child', 'agent', 4, {
    metadata: { memoryVersionRef: 'memory-1' },
    output: { text: 'HELD_OUT' },
  });
  const { result, snapshot } = await f.collect('derived', 5, {
    observe: { bindings: ['evaluator', 'agent', 'memory'] },
    dataset: { trainTaskIds: ['train'], validationTaskIds: ['validation'] },
  });
  assert.deepEqual(result.callIds, ['train']);
  assert.doesNotMatch(JSON.stringify(snapshot), /HELD_OUT/);
});

async function measuredObservation(t: TestContext, size: number) {
  const f = await fixture(t);
  const large = await f.artifacts.putJson('placeholder');
  await truncate(
    join(f.root, 'artifacts', large.slice(9) + '.json'),
    evidenceReadLimit + 1,
  );
  const small = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [
      {
        path: 'stdout.txt',
        mode: 0o644,
        base64: Buffer.from('useful output' + 'x'.repeat(size)).toString(
          'base64',
        ),
      },
    ],
  });
  const evidenceIndexRef = await f.artifacts.putJson({
    entries: [small, large].map((artifactRef) => ({
      kind: 'trajectory',
      access: 'execution',
      integrity: 'complete',
      artifactRef,
    })),
  });
  await f.facts.write('measurements', 'measurement', {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'measurement',
    experimentId: 'experiment',
    evidenceIndexRef,
  });
  await f.call('observer', 'proposer', 1, {
    output: { candidateRef: 'candidate', measurementRef: 'measurement' },
  });
  return { f, large };
}

test('Oversized candidate snapshots leave a reference and preserve smaller observations', async (t) => {
  const { f, large } = await measuredObservation(t, 0);
  const context = f.context.extend({
    signal: t.signal,
    readCandidate: async (ref) => ({
      ref,
      parentRef: null,
      artifactRef: large,
      experimentId: 'experiment',
    }),
  });
  const { snapshot } = await f.collect('large-candidate', 2, {
    context,
    view: 'execution',
    observe: { bindings: ['proposer'], includeCandidateDiffs: true },
  });
  const files = object(snapshot.files);
  const comparison = JSON.parse(
    string(files['context/evolution/comparisons.json']),
  ).candidates[0];
  const omission = {
    candidateRef: 'candidate',
    artifactRef: large,
    omitted: 'candidate archive exceeds evidence read limit',
  };
  assert.deepEqual(comparison, { ...omission, parentRef: null, diffs: [] });
  assert.deepEqual(await candidatePatch(context, 'candidate'), omission);
  assert.match(JSON.stringify(files), /useful output/);
});

test('Default Reflection publishes both sides of a revision comparison even when training archives are oversized', async (t) => {
  const f = await fixture(t);
  const resourceRef = await f.artifacts.putJson({
    kind: 'file-tree',
    files: [],
  });
  const omitted: JsonObject[] = [];
  for (const [round, revision] of ['initial', 'updated'].entries()) {
    await f.facts.write('revisions', revision, {
      experimentId: 'experiment',
      ref: revision,
      rootRef: 'initial',
      parentRef: round ? 'initial' : null,
      kind: round ? 'generated' : 'initial',
      bindings: ['proposer'],
      resourceRef,
    });
    // Sparse placeholders must be omitted on size alone, before any JSON read.
    const artifactRef = await f.artifacts.putJson(revision);
    await truncate(
      join(f.root, 'artifacts', artifactRef.slice(9) + '.json'),
      evidenceReadLimit + 1,
    );
    const ref = 'train-' + revision;
    omitted.unshift({
      sourceMeasurement: ref,
      entries: [{ artifactRef, truncated: true }],
    });
    const evidenceIndexRef = await f.artifacts.putJson({
      entries: [{ access: 'execution', kind: 'trajectory', artifactRef }],
    });
    await f.facts.write('measurements', ref, {
      schemaVersion: 'rsi.measurement/v1',
      experimentId: 'experiment',
      ref,
      evidenceIndexRef,
      metrics: { score: round },
    });
    await f.call('proposal-' + revision, 'proposer', 2 * round + 1, {
      revisionRef: revision,
      input: { evidenceRefs: [ref] },
    });
    const { result } = await f.collect(revision, 2 * round + 2);
    const evidence = await evolutionContext(
      'reflection',
      [string(result.ref)],
      f.context,
    );
    const cwd = await prepareAgentProject(
      f.context,
      'Compare training results.',
      evidence.files,
      [],
      [],
    );
    const read = async (name: string): Promise<unknown> =>
      JSON.parse(
        await readFile(join(cwd, 'context/evolution', name + '.json'), 'utf8'),
      );
    assert.partialDeepStrictEqual(await read('evaluation-index'), {
      measurements: omitted,
    });
    if (round) {
      assert.deepEqual(result.callIds, ['proposal-updated']);
      assert.partialDeepStrictEqual(await read('index'), {
        indexes: [{ comparisons: [{ previousCallId: 'proposal-initial' }] }],
      });
      assert.partialDeepStrictEqual(await read('training-summary'), {
        measurements: [{ metrics: { score: 1 } }, { metrics: { score: 0 } }],
      });
      const recovered = await f.collect(revision, 2 * round + 2, {
        priorRef: string(result.ref),
      });
      assert.equal(recovered.result.ref, result.ref);
    }
  }
});

test('Execution files cannot starve the index of omitted archives', async (t) => {
  const { f, large } = await measuredObservation(t, 1850);
  const { snapshot } = await f.collect('bounded-archive', 2, {
    view: 'execution',
    maxBytes: 4096,
  });
  const files = object(snapshot.files);
  const index = JSON.parse(
    string(files['context/evolution/evaluation-index.json']),
  );
  assert.match(JSON.stringify(index), new RegExp(large));
  assert.match(JSON.stringify(index), /"truncated":true/);
  assert.match(JSON.stringify(files), /useful output/);
  assert.ok(
    Object.values(files).reduce<number>(
      (sum, v) => sum + Buffer.byteLength(string(v)),
      0,
    ) <= 4096,
  );
});

test('Candidate snapshots share the window allowance and leave small measurements readable', async (t) => {
  const { f } = await measuredObservation(t, 0);
  const refs = new Map<string, string>();
  for (let i = 0; i < 5; i++) {
    const ref = 'c' + i;
    const artifact = await f.artifacts.putJson({
      kind: 'file-tree',
      files: [
        {
          path: ref,
          mode: 0o644,
          base64: Buffer.alloc(4500, i).toString('base64'),
        },
      ],
    });
    refs.set(ref, artifact);
    await f.call('call' + i, 'proposer', i + 2, {
      output: { candidateRef: ref },
    });
  }
  const context = f.context.extend({
    signal: t.signal,
    readCandidate: async (ref) => ({
      ref,
      experimentId: 'experiment',
      parentRef: null,
      artifactRef: refs.get(ref) ?? refs.get('c0')!,
    }),
  });
  const { snapshot } = await f.collect('window-budget', 8, {
    context,
    maxBytes: 16384,
    view: 'execution',
    observe: { bindings: ['proposer'], includeCandidateDiffs: true },
  });
  const files = object(snapshot.files);
  const candidates: JsonObject[] = JSON.parse(
    string(files['context/evolution/comparisons.json']),
  ).candidates;
  assert.ok(candidates.some((c) => !c.omitted));
  assert.ok(
    candidates.some((c) => c.omitted && c.artifactRef === refs.get('c4')),
  );
  assert.match(JSON.stringify(files), /useful output/);
});

test('Compact evaluation index keeps the longest fitting prefix and counts remaining references', async (t) => {
  const f = await fixture(t);
  const refs = await Promise.all(
    [1, 2, 3].map((i) => f.artifacts.putJson({ i })),
  );
  const evidenceIndexRef = await f.artifacts.putJson({
    entries: refs.map((artifactRef) => ({
      kind: 'trajectory',
      access: 'execution',
      integrity: 'complete',
      artifactRef,
    })),
  });
  await f.facts.write('measurements', 'measurement', {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'measurement',
    experimentId: 'experiment',
    evidenceIndexRef,
  });
  await f.call('observer', 'proposer', 1, {
    output: { measurementRef: 'measurement', reason: 'x'.repeat(2048) },
  });
  const { snapshot } = await f.collect('compact', 2, {
    view: 'execution',
    maxBytes: 1280,
  });
  const text = string(
    object(snapshot.files)['context/evolution/evaluation-index.json'],
  );
  assert.ok(Buffer.byteLength(text) <= 256);
  assert.deepEqual(JSON.parse(text), {
    truncated: true,
    omittedArtifactRefs: refs.slice(0, 2),
    remainingRefs: 1,
  });
});

test('Reflection isolates validation and test dependencies, including nested workspaces and retry receipts', async (t) => {
  const dataset = {
    trainTaskIds: ['t'],
    validationTaskIds: ['v'],
    testTaskIds: ['h'],
  };
  const observe = {
    bindings: ['evaluator', 'proposer', 'agent', 'added'],
  };
  async function collect(marker: string) {
    const f = await fixture(t);
    for (const task of ['v', 'h']) {
      await f.call(task + '-' + marker, 'evaluator', 1, {
        path: 'steps/' + task,
        contractId: 'contract.agentbench',
        input: { taskIds: ['t', task], candidateRef: 'base' },
        output: { measurementRef: task + '-result-' + marker },
      });
    }
    const measurementRef = 'measurement-train';
    await f.facts.write('measurements', measurementRef, {
      ref: measurementRef,
      experimentId: 'experiment',
      callId: 'train',
      candidateRef: 'base',
      status: 'succeeded',
      schemaVersion: 'rsi.measurement/v1',
      evidenceIndexRef: await f.artifacts.putJson({ entries: [] }),
    });
    await f.call('train', 'evaluator', 2, {
      path: 'steps/train',
      contractId: 'contract.agentbench',
      input: { candidateRef: 'base', taskIds: ['t'] },
      output: { measurementRef },
    });
    const sourceCallId = 'analyze-' + marker;
    const trainingAnalysis = {
      sourceCallId,
      evidenceRefs: [measurementRef],
      failureClusters: [marker],
    };
    await f.call(sourceCallId, 'added', 3, {
      path: 'steps/analysis',
      policyRevisionRef: 'rev-1',
      policySources: ['steps/train', 'steps/v'],
      contractId: 'contract.analysis',
      pluginArtifactDigest: 'code',
      attemptId: 'current',
      input: { measurementRef, goal: marker },
      output: { trainingAnalysis },
    });
    const proposal = {
      contractId: 'contract.proposer',
      path: 'steps/proposal',
      sessionAttemptId: 'first',
      policyRevisionRef: 'rev-1',
      strategyCall: true,
      stepPath: ['proposal'],
      policySources: ['steps/analysis', 'steps/h', 'steps/train'],
      analysisSourceAttempt: sourceCallId + '-current',
      input: {
        parent: 'base',
        goal: marker,
        observations: { trainingAnalysis },
        evidenceRefs: [measurementRef],
      },
      output: {
        rationale: marker,
        candidateRef: 'improved',
        diffRef: await f.artifacts.putJson({ text: marker }),
      },
      metadata: { remark: marker },
      error: marker,
    };
    await f.call('proposal-' + marker, 'proposer', 4, proposal);
    await f.call('child-' + marker, 'agent', 4, {
      parentCallId: 'proposal-' + marker,
      input: { message: marker },
      output: { text: marker },
      agentProjectArtifactRef: await f.artifacts.putJson({ text: marker }),
    });
    await f.call('mixed-' + marker, 'proposer', 4, {
      ...proposal,
      path: 'steps/mixed',
      input: {
        ...proposal.input,
        evidenceRefs: [measurementRef, 'h-result-' + marker],
      },
    });
    const { snapshot } = await f.collect('after', 5, { observe, dataset });
    const entries = object(snapshot.index).calls;
    assert.ok(Array.isArray(entries));
    assert.deepEqual(
      entries.map((row) => object(row).bindingId),
      ['evaluator', 'added', 'proposer'],
    );
    assert.equal(object(entries[2]).analysisSource, object(entries[1]).callId);
    assert.equal(object(entries[2]).outputCandidateRef, undefined);
    assert.ok(!JSON.stringify(snapshot).includes(marker));
    const excluded = await f.collect('deny', 6, {
      dataset,
      observe: { ...observe, excludeSteps: ['steps/analysis'] },
      window: 'cumulative',
    });
    assert.doesNotMatch(
      JSON.stringify(excluded.snapshot),
      /analysisSource|trainingReads|deliveredTo/,
    );
    const memory = await f.collect('other', 6, {
      dataset,
      observe: { bindings: observe.bindings },
      kind: 'memory',
    });
    assert.deepEqual(memory.result.callIds, ['train']);
    assert.equal(memory.snapshot.trainingItems, undefined);
    const blind = await f.collect('blind', 6, {
      dataset,
      observe,
      view: 'execution',
      window: 'cumulative',
    });
    assert.equal(blind.snapshot.trainingItems, undefined);
    assert.doesNotMatch(
      JSON.stringify(blind.snapshot),
      /training-receipt|trainingReads/,
    );
    await f.call('retry-' + marker, 'proposer', 7, {
      ...proposal,
      path: 'steps/retry',
      analysisSourceAttempt: sourceCallId + '-earlier',
    });
    const retry = await f.collect('retry', 8, { dataset, observe });
    assert.doesNotMatch(
      JSON.stringify(retry.snapshot),
      /analysisSource|trainingReads|deliveredTo/,
    );
    const late = 'late-training-measurement';
    await f.facts.write('measurements', late, {
      ref: late,
      experimentId: 'experiment',
      callId: 'next',
      candidateRef: 'improved',
      status: 'succeeded',
      schemaVersion: 'rsi.measurement/v1',
      evidenceIndexRef: await f.artifacts.putJson({ entries: [] }),
    });
    await f.call('next', 'evaluator', 9, {
      path: 'steps/next',
      sessionAttemptId: 'first',
      policyRevisionRef: 'rev-1',
      contractId: 'contract.agentbench',
      policySources: ['steps/proposal'],
      input: { candidateRef: 'improved', taskIds: ['t'] },
      output: { measurementRef: late },
    });
    const later = await f.collect('next', 10, { observe, dataset });
    assert.deepEqual(later.result.callIds, ['next']);
    assert.ok(!JSON.stringify(later.snapshot).includes(marker));
    const observations = object(later.snapshot.index).calls;
    assert.ok(Array.isArray(observations));
    assert.deepEqual(
      observations.map((row) => object(row).role),
      ['primary', 'training-proposal', 'training-analysis'],
    );
    assert.equal(object(observations[1]).revisionRef, 'rev-1');
    // A Strategy delivers the old proposal path to all later Sessions too.
    const repeat = 'same-candidate-again';
    await f.facts.write('measurements', repeat, {
      ...(await f.facts.read('measurements', late)),
      ref: repeat,
      callId: 'repeat',
    });
    await f.call('repeat', 'evaluator', 11, {
      path: 'steps/repeat',
      sessionAttemptId: 'second',
      policyRevisionRef: 'rev-1',
      contractId: 'contract.agentbench',
      policySources: ['steps/proposal', 'steps/next'],
      input: { candidateRef: 'improved', taskIds: ['t'] },
      output: { measurementRef: repeat },
    });
    const laterSession = await f.collect('repeat', 12, { observe, dataset });
    assert.deepEqual(laterSession.result.includedCallIds, ['repeat']);
    const replay = await f.collect('after', 5, { observe, dataset });
    assert.deepEqual(replay.snapshot, snapshot);
    return snapshot;
  }
  assert.deepEqual(await collect('HELD_A'), await collect('HELD_B'));
});

test('Reflection admits only the verified measurement-only finding and the no-change receipt', async (t) => {
  const f = await fixture(t);
  const measurementRef = 'measurement-' + '1'.repeat(64);
  const sourceCallId = 'call-' + 'a'.repeat(32);
  const options = {
    dataset: {
      trainTaskIds: ['t'],
      validationTaskIds: ['v'],
      testTaskIds: ['h'],
    },
    observe: {},
    window: 'cumulative' as const,
  };
  await f.call('selection', 'evaluator', 1, {
    contractId: 'contract.agentbench',
    path: 'validation',
    input: { candidateRef: 'base', taskIds: ['v'] },
    output: { measurementRef: 'validation-ref' },
  });
  await f.facts.write('measurements', measurementRef, {
    ref: measurementRef,
    experimentId: 'experiment',
    callId: 'train',
    candidateRef: 'base',
    status: 'succeeded',
    schemaVersion: 'rsi.measurement/v1',
    evidenceIndexRef: await f.artifacts.putJson({ entries: [] }),
  });
  await f.call('train', 'evaluator', 2, {
    contractId: 'contract.agentbench',
    path: 'train',
    input: { candidateRef: 'base', taskIds: ['t'] },
    output: { measurementRef },
  });
  const trainingAnalysis = {
    sourceCallId,
    evidenceRefs: [measurementRef],
    failureClusters: ['training finding'],
  };
  await f.call(sourceCallId, 'added', 3, {
    path: 'analysis',
    policySources: ['train', 'validation'],
    contractId: 'contract.analysis',
    pluginArtifactDigest: 'code',
    input: { measurementRef },
    output: { trainingAnalysis, raw: 'private output' },
  });
  await f.call('proposal', 'proposer', 4, {
    path: 'proposal',
    policySources: ['analysis', 'validation'],
    analysisSourceAttempt: sourceCallId,
    contractId: 'contract.proposer',
    input: {
      parent: 'base',
      evidenceRefs: [measurementRef],
      observations: { trainingAnalysis },
    },
    output: {
      status: 'no-change',
      candidateRef: 'base',
      rationale: 'private reason',
    },
  });
  const row = {
    experimentId: 'experiment',
    callId: sourceCallId,
    attempt: sourceCallId,
    view: 'training-summary',
    refs: [measurementRef],
  };
  await f.facts.write('plugin-reads', 'stale', {
    ...row,
    attempt: 'unrelated',
  });
  const stale = await f.collect('stale', 5, options);
  assert.doesNotMatch(JSON.stringify(stale.snapshot), /training finding/);
  await f.facts.write('plugin-reads', 'matching', row);
  const { snapshot } = await f.collect('good', 6, options);
  const files = Object.values(object(snapshot.files)).join('\n');
  assert.match(files, /training finding/);
  assert.match(files, /verifiedTrainingReads/);
  assert.match(files, /"decision":"no-change"/);
  assert.doesNotMatch(
    files,
    /private output|private reason|validation-ref|sourceCallId/,
  );
  // Earlier call bodies can consume a cumulative window before the latest
  // analyzer receipt, even though its finding fits in the remaining budget.
  await f.call('earlier', 'worker', 0, {
    input: {},
    output: { detail: 'x'.repeat(65536) },
  });
  const budget = 32768;
  const limited = await f.collect('limited', 7, {
    ...options,
    maxBytes: budget,
  });
  const projected = Object.values(object(limited.snapshot.files)).map(String);
  assert.ok(
    projected.reduce((n, file) => n + Buffer.byteLength(file), 0) <= budget,
  );
  assert.match(projected.join('\n'), /training finding/);
  await f.facts.write('plugin-reads', 'mixed', {
    ...row,
    refs: ['validation-ref'],
  });
  const mixed = await f.collect('mixed', 7, options);
  assert.doesNotMatch(
    JSON.stringify(mixed.snapshot),
    /training finding|validation-ref/,
  );
});
