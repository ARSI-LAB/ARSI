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
import {
  mkdir,
  mkdtemp,
  rm,
  readdir,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  RuntimeContext,
  applicationContract,
  type ApplicationInput,
  type Candidate,
  type JsonObject,
} from '../../src/contracts/index.js';
import {
  FileArtifacts,
  FileFacts,
  FileWorkspaces,
} from '../../src/runtime/storage/index.js';
import { createFileApplication } from '../../src/plugins/shared/file-application/files.js';
import { createProposerAgent } from '../../src/plugins/proposer-agent/service.js';
import { managedAgentOperation } from '../../src/runtime/services/agent-execution/task.js';
import { object, string, strings } from '../../src/shared/json.js';
import { parseConfig } from '../../src/shared/schema.js';
import { resourceFiles } from '../../src/plugins/shared/agent-editing/index.js';

async function fixture(
  edit: (cwd: string, slots: string[], message: string) => Promise<string>,
  evidence?: {
    read: RuntimeContext['readEvidence'];
    check: (agent: RuntimeContext) => Promise<void>;
  },
) {
  const root = await mkdtemp(join(tmpdir(), 'rsi-proposer-recovery-'));
  const artifacts = new FileArtifacts(join(root, 'artifacts'));
  const workspaces = new FileWorkspaces(join(root, 'workspaces'), artifacts);
  const facts = new FileFacts(join(root, 'facts'));
  const initial = {
    'skill.md': 'one\nmiddle\nthree\n',
    'other.md': 'original',
    'notes.md': 'original notes',
  };
  const baseline = join(root, 'baseline');
  await mkdir(baseline);
  for (const [path, content] of Object.entries(initial))
    await writeFile(join(baseline, path), content);
  const base = await artifacts.capture(baseline);
  const candidates = new Map<string, Candidate>([
    [
      'base',
      { ref: 'base', parentRef: null, artifactRef: base, experimentId: 'exp' },
    ],
  ]);
  const target = {
    schemaVersion: 'rsi.target/v1',
    id: 'edit-recovery',
    protected: ['notes.md'],
    entries: ['skill.md', 'other.md', 'new.md'].map((path) => ({
      path,
      kind: 'file',
      description: 'editable instructions',
      changes: ['create', 'modify', 'delete'],
      content: { encoding: 'utf-8', maxBytes: 131072 },
    })),
  };
  const controller = new AbortController();
  let requests = 0;
  const managed = managedAgentOperation({
    async execute(raw, agent) {
      const input = object(raw);
      requests++;
      if (evidence) await evidence.check(agent);
      else assert.equal(input.tools, undefined);
      return {
        text: await edit(
          string(input.cwd),
          strings(input.capture),
          string(input.message),
        ),
      };
    },
    async dispose() {},
  });
  const context: RuntimeContext = new RuntimeContext().extend({
    experimentId: 'exp',
    callId: 'call',
    bindingId: 'composer',
    idempotencyKey: 'call',
    directory: root,
    rootDirectory: root,
    dataDirectory: root,
    readMeasurement: async (ref) => {
      assert.equal(ref, 'measurement-train');
      return { candidateRef: 'base', status: 'succeeded', metrics: {} };
    },
    signal: controller.signal,
    cleanup: new AbortController().signal,
    artifacts,
    workspaces,
    facts,
    readCandidate: async (ref) => {
      const candidate = candidates.get(ref);
      assert.ok(candidate);
      return candidate;
    },
    recordCandidate: async (artifactRef, parentRef) => {
      const ref = `candidate-${candidates.size}`;
      candidates.set(ref, { ref, artifactRef, parentRef, experimentId: 'exp' });
      return ref;
    },
    applicationMetadata: async () => ({ target }),
    readEvidence: evidence?.read ?? (async () => ({})),
    invokeAgent: async (_binding, input, options) => {
      const result = object(
        await managed.execute(
          input,
          context.extend({ agentDelivery: options }),
        ),
      );
      return {
        text: string(result.text),
        snapshotRef: string(result.snapshotRef),
      };
    },
  });
  const unused = async (): Promise<never> => {
    throw new Error('Unexpected backend call');
  };
  const application = await createFileApplication(
    { target: { schema: target }, baseline: { artifactRef: base } },
    context,
    {
      capability: 'test',
      verify: async (directory) => {
        await readFile(join(directory, 'skill.md'), 'utf8');
        return {};
      },
      acquire: unused,
      release: unused,
      dispose: async () => {},
    },
  );
  const execution = context.extend({
    application: (input) =>
      application.execute(
        parseConfig<ApplicationInput>(applicationContract.input_schema, input),
        context,
      ),
  });
  const proposer = await createProposerAgent(
    {
      prompt: 'src/policies/harness2/prompts/compose.md',
      evidenceView: 'training-summary',
    },
    execution,
  );
  return {
    root,
    initial,
    execution,
    controller,
    requests: () => requests,
    candidateCount: () => candidates.size,
    execute: (maxCandidates?: number) =>
      proposer.execute(
        {
          parent: 'base',
          goal: 'Improve instructions',
          evidenceRefs: evidence ? ['measurement-train'] : [],
          ...(maxCandidates === undefined ? {} : { maxCandidates }),
        },
        execution,
      ),
    close: async () => {
      await managed.dispose();
      await proposer.dispose();
      await application.dispose();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('a proposer narrows a truncated training summary without changing the source or confirming delivery', async (t) => {
  let reads = 0;
  const f = await fixture(async () => 'Keep the current skill', {
    async read(refs, options): Promise<JsonObject> {
      assert.deepEqual(refs, ['measurement-train']);
      assert.equal(options?.view, 'training-summary');
      reads++;
      if (reads === 1) return { truncated: true };
      assert.deepEqual(options?.itemIds, ['task-19']);
      return { matched: true };
    },
    async check(agent) {
      await assert.rejects(
        agent.callAgentTool('training_detail', {
          measurementRef: 'measurement-test',
          itemId: 'task-19',
        }),
      );
      assert.deepEqual(
        await agent.callAgentTool('training_detail', {
          measurementRef: 'measurement-train',
          itemId: 'task-19',
        }),
        { matched: true },
      );
    },
  });
  t.after(f.close);
  assert.equal((await f.execute()).status, 'no-change');
  assert.equal(reads, 2);
});

test('a single file proposal can replace, create and delete authorized files', async (t) => {
  const f = await fixture(async (cwd, slots) => {
    assert.deepEqual(slots, ['candidate']);
    const candidate = join(cwd, 'candidate');
    await writeFile(join(candidate, 'skill.md'), 'ONE\nmiddle\nTHREE\n');
    await writeFile(join(candidate, 'new.md'), '');
    await rm(join(candidate, 'other.md'));
    return 'Revise instructions';
  });
  t.after(f.close);
  const result = await f.execute();
  assert.equal(result.status, 'created');
  assert.equal(result.rationale, 'Revise instructions');
  const candidate = await f.execution.readCandidate(result.candidateRef);
  assert.deepEqual(await resourceFiles(candidate.artifactRef, f.execution), {
    'skill.md': 'ONE\nmiddle\nTHREE\n',
    'new.md': '',
    'notes.md': 'original notes',
  });
  const parent = await f.execution.readCandidate('base');
  assert.deepEqual(
    await resourceFiles(parent.artifactRef, f.execution),
    f.initial,
  );
  assert.deepEqual(await readdir(join(f.root, 'workspaces')), []);
});

test('a ranked batch keeps valid edits in order when one candidate is rejected', async (t) => {
  const f = await fixture(async (cwd, slots) => {
    assert.deepEqual(slots, [
      'candidates/01',
      'candidates/02',
      'candidates/03',
    ]);
    await writeFile(join(cwd, slots[0]!, 'skill.md'), 'First valid candidate');
    await writeFile(join(cwd, slots[1]!, 'notes.md'), 'Unauthorized');
    await writeFile(join(cwd, slots[2]!, 'skill.md'), 'Third valid candidate');
    await mkdir(join(cwd, 'notes'), { recursive: true });
    await writeFile(join(cwd, 'notes/01.md'), 'Prefer the first candidate.');
    return 'Prefer the first candidate.';
  });
  t.after(f.close);
  const result = await f.execute(3);
  assert.equal(result.status, 'batch');
  assert.equal(f.requests(), 4);
  assert.equal(f.candidateCount(), 3);
  assert.deepEqual(
    result.candidates.map((entry) => entry.rationale),
    ['Prefer the first candidate.', 'Changed skill.md.'],
  );
  assert.deepEqual(
    await Promise.all(
      result.candidates.map(async ({ candidateRef }) => {
        const candidate = await f.execution.readCandidate(candidateRef);
        assert.equal(candidate.parentRef, 'base');
        return (await resourceFiles(candidate.artifactRef, f.execution))[
          'skill.md'
        ];
      }),
    ),
    ['First valid candidate', 'Third valid candidate'],
  );
});

test('a rejected edit and unchanged siblings fail with the original slot number', async (t) => {
  const f = await fixture(async (cwd, slots) => {
    await writeFile(join(cwd, slots[1]!, 'notes.md'), 'Unauthorized');
    return 'Changed only the second candidate.';
  });
  t.after(f.close);
  await assert.rejects(f.execute(2), /Candidate 02: protected path: notes\.md/);
  assert.equal(f.candidateCount(), 1);
});

test('a corrected file delivery publishes each accepted candidate exactly once', async (t) => {
  let rounds = 0;
  const f = await fixture(async (cwd, slots, message) => {
    rounds++;
    assert.equal(f.candidateCount(), 1);
    const [first, second] = slots;
    if (rounds === 1) {
      await writeFile(join(cwd, first!, 'skill.md'), 'Accepted first version');
      await writeFile(join(cwd, second!, 'notes.md'), 'Unauthorized');
    } else {
      assert.match(message, /candidates\/02/);
      assert.match(message, /protected path: notes\.md/);
      await writeFile(join(cwd, first!, 'skill.md'), 'Unexpected later edit');
      await writeFile(
        join(cwd, second!, 'skill.md'),
        'Corrected second version',
      );
    }
    return 'Improve the candidates.';
  });
  t.after(f.close);
  const result = await f.execute(2);
  assert.equal(result.status, 'batch');
  assert.equal(rounds, 2);
  assert.equal(f.candidateCount(), 3);
  const skills = await Promise.all(
    result.candidates.map(async ({ candidateRef }) => {
      const { artifactRef } = await f.execution.readCandidate(candidateRef);
      return (await resourceFiles(artifactRef, f.execution))['skill.md'];
    }),
  );
  assert.deepEqual(skills, [
    'Accepted first version',
    'Corrected second version',
  ]);
});

test('a valid ranked edit with an invalid optional note publishes on the first round', async (t) => {
  const f = await fixture(async (cwd, slots) => {
    await writeFile(join(cwd, slots[0]!, 'skill.md'), 'Correct source');
    await mkdir(join(cwd, 'notes/01.md'), { recursive: true });
    return 'Ranked delivery';
  });
  t.after(f.close);
  const result = await f.execute(2);
  assert.equal(result.status, 'batch');
  assert.equal(f.requests(), 1);
  assert.deepEqual(
    result.candidates.map((entry) => entry.rationale),
    ['Changed skill.md.'],
  );
  const [saved] = await f.execution.facts.list('agent-delivery');
  const items = object(saved!.snapshot).items;
  assert(Array.isArray(items));
  assert.match(string(object(items[0]).noteError), /regular candidate note/);
});
