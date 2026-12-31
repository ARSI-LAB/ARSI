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
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFileTree, RuntimeContext } from '../../src/contracts/index.js';
import {
  agentConfigSchema,
  editResource,
  readFileEdit,
  requestFileEdit,
  resourceFiles,
} from '../../src/plugins/shared/agent-editing/index.js';
import { prepareAgentProject } from '../../src/index.js';
import { createArtifactSelector } from '../../src/plugins/selector-artifacts/service.js';
import { runResourceEditor } from '../fixtures/resource-editing.js';
import {
  FileArtifacts,
  FileFacts,
  removePrivateTree,
} from '../../src/runtime/storage/index.js';
import { object, string } from '../../src/shared/json.js';
import { validate } from '../../src/shared/schema.js';

test('file edit snapshots require a reason on accepted entries', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-edit-manifest-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new FileArtifacts(root);
  const context = new RuntimeContext().extend({ artifacts });
  const snapshotRef = await artifacts.putJson({
    text: 'Updated.',
    items: [{ artifactRef: 'artifact:example' }],
  });
  await assert.rejects(readFileEdit({ snapshotRef }, context), /rationale/);
});

test('selector sends the rendered natural-language body and keeps candidate evidence in its project', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-selector-message-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prompt = join(root, 'prompt.md');
  const template = join(root, 'task.md');
  await writeFile(prompt, 'Review the deliverables.');
  await writeFile(
    template,
    '  Compare {{candidateCount}} candidates in {{candidatesPath}}.\n\n{{rubric}}  \n',
  );
  const context: RuntimeContext = new RuntimeContext().extend({
    directory: root,
    experimentId: 'editor-context',
    signal: new AbortController().signal,
    artifacts: new FileArtifacts(join(root, 'artifacts')),
    readEvidence: async () => ({ delivery: 'artifact text' }),
    invokeAgent: async (_binding, request) => {
      assert.equal(
        request.message,
        '  Compare 1 candidates in context/candidates.json.\n\nPrioritize correctness.  \n',
      );
      assert.deepEqual(
        JSON.parse(
          await readFile(join(request.cwd, 'context/candidates.json'), 'utf8'),
        ),
        [{ label: 0, delivery: { delivery: 'artifact text' } }],
      );
      assert.deepEqual(
        request.tools?.map(({ name }) => name),
        ['select'],
      );
      return {
        text: 'Correct',
        toolCalls: [{ name: 'select', input: { label: 0 } }],
      };
    },
  });
  const operation = await createArtifactSelector(
    { prompt, messageTemplates: { default: template } },
    context,
  );
  const result = await operation.execute(
    {
      rubric: 'Prioritize correctness.',
      candidates: [
        { candidateRef: 'candidate', measurementRef: 'measurement' },
      ],
    },
    context,
  );
  assert.equal(result.candidateRef, 'candidate');
});

test('editor rejects removed context configuration and preserves large instructions in its workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-editor-context-'));
  try {
    const prompt = join(root, 'prompt.md');
    const content = 'context '.repeat(20000);
    await writeFile(prompt, content);
    validate(agentConfigSchema, { prompt }, 'config');
    validate(agentConfigSchema, { prompt, evidenceMaxBytes: 65536 }, 'config');
    assert.throws(() =>
      validate(
        agentConfigSchema,
        { prompt, maxContextBytes: 120000 },
        'config',
      ),
    );
    let invoked = false;
    const context: RuntimeContext = new RuntimeContext().extend({
      directory: root,
      experimentId: 'editor-context',
      signal: new AbortController().signal,
      artifacts: new FileArtifacts(join(root, 'artifacts')),
      facts: new FileFacts(join(root, 'facts')),
      readEvidence: async (refs, options) => {
        assert.deepEqual(refs, ['measurement']);
        assert.deepEqual(options, { view: 'execution' });
        return {};
      },
      invokeAgent: async (_binding, request) => {
        invoked = true;
        const cwd = string(request.cwd);
        const metadata = JSON.parse(
          await readFile(join(cwd, 'context/input.json'), 'utf8'),
        );
        assert.equal(Object.hasOwn(metadata, 'memory'), false);
        assert.match(
          await readFile(join(cwd, 'AGENTS.md'), 'utf8'),
          /Read context\/instructions\.md/,
        );
        assert.ok(
          (
            await readFile(join(cwd, 'context/instructions.md'), 'utf8')
          ).startsWith(`${content}\n\n`),
        );
        return runResourceEditor(context, request, async (directory) => {
          await mkdir(join(directory, 'candidate/context'), {
            recursive: true,
          });
          await writeFile(
            join(directory, 'candidate/context/notes.md'),
            'Tampered note',
          );
          return 'Record a note in the candidate tree';
        });
      },
    });
    await assert.rejects(
      editResource(
        { prompt },
        { goal: 'Improve', evidenceRefs: ['measurement'] },
        null,
        context,
        'Improve the supplied files.',
      ),
      /read-only context/,
    );
    assert.equal(invoked, true);
    await assert.rejects(
      prepareAgentProject(
        context,
        'Read the supplied files',
        { 'candidate/node_modules/input.txt': 'Snapshot input' },
        [],
        [],
      ),
      /Agent project file cannot be captured/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the editor reads text resources and the current prompt for each request', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-editor-resources-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prompt = join(root, 'prompt.md');
  const artifacts = new FileArtifacts(join(root, 'artifacts'));
  const context: RuntimeContext = new RuntimeContext().extend({
    directory: root,
    experimentId: 'editor-context',
    signal: new AbortController().signal,
    artifacts,
    readEvidence: async () => ({}),
    facts: new FileFacts(join(root, 'facts')),
    invokeAgent: async (_binding, request) =>
      runResourceEditor(context, request, (cwd) =>
        readFile(join(cwd, 'AGENTS.md'), 'utf8'),
      ),
  });
  const snapshot = await artifacts.putJson({
    kind: 'file-tree',
    files: [
      {
        path: 'note.txt',
        mode: 0o644,
        base64: Buffer.from('editable text').toString('base64'),
      },
      {
        path: 'binary.dat',
        mode: 0o644,
        base64: Buffer.from([0, 255]).toString('base64'),
      },
    ],
  });
  assert.deepEqual(await resourceFiles(snapshot, context), {
    'note.txt': 'editable text',
  });
  const malformed = await artifacts.putJson({
    kind: 'file-tree',
    files: [{ path: 'note.txt', mode: 0o644, base64: 'invalid!' }],
  });
  await assert.rejects(resourceFiles(malformed, context), /bytes/);
  for (const instructions of [
    'Base editor prompt.',
    'Check the revised evidence.',
  ]) {
    await writeFile(prompt, instructions);
    const response = await requestFileEdit(
      { prompt },
      { goal: 'Improve' },
      snapshot,
      context,
      'Improve the supplied files.',
    );
    assert.ok(response.text.startsWith(instructions + '\n'));
  }
});

test('Reflection preserves explicit allowed paths alongside its Runtime resource validator', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-resource-correction-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prompt = join(root, 'prompt.md');
  await writeFile(prompt, 'Edit notes.md');
  let rounds = 0;
  let delivery: ReturnType<typeof runResourceEditor> | undefined;
  const artifacts = new FileArtifacts(join(root, 'artifacts'));
  const reads = t.mock.method(artifacts, 'readJson');
  const context: RuntimeContext = new RuntimeContext().extend({
    directory: root,
    experimentId: 'resource-correction',
    signal: new AbortController().signal,
    artifacts,
    facts: new FileFacts(join(root, 'facts')),
    readEvidence: async () => ({}),
    validateResourceEdit: async () => {},
    invokeAgent: (_binding, request, options) =>
      (delivery ??= runResourceEditor(
        context.extend({ agentDelivery: options }),
        request,
        async (cwd, message) => {
          rounds++;
          const candidate = join(cwd, 'candidate');
          if (rounds === 1) {
            await mkdir(join(candidate, 'resources/editable/guidance'), {
              recursive: true,
            });
            await writeFile(
              join(candidate, 'resources/editable/guidance/.instructions'),
              'unauthorized',
            );
          } else if (rounds === 2) {
            assert.match(message, /\.instructions/);
            await writeFile(join(candidate, 'notes.md'), Buffer.from([0xff]));
          } else {
            assert.match(message, /notes\.md/);
            assert.match(message, /UTF-8/i);
            await writeFile(join(candidate, 'notes.md'), 'corrected');
          }
          return 'Revise notes';
        },
      )),
  });
  const parent = await artifacts.putJson({ kind: 'file-tree', files: [] });
  const edit = () =>
    editResource(
      { prompt },
      {
        goal: 'Improve',
        parentRevisionRefs: { proposer: 'revision-1' },
        editConstraints: {
          allowedPaths: ['resources/editable/guidance/**/*', 'notes.md'],
        },
      },
      parent,
      context,
      'Revise notes',
    );
  const result = await edit();
  const readsOfAcceptedTree = () =>
    reads.mock.calls.filter((call) => call.arguments[0] === result.resourceRef)
      .length;
  assert.equal(readsOfAcceptedTree(), 1);
  assert.deepEqual(await edit(), result);
  assert.equal(readsOfAcceptedTree(), 2);
  assert.equal(rounds, 3);
  assert.deepEqual(await resourceFiles(result.resourceRef, context), {
    'notes.md': 'corrected',
  });
});

test('resource editing normalizes host-only file modes before validation and commit', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-resource-mode-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prompt = join(root, 'prompt.md');
  await writeFile(prompt, 'Edit notes.md');
  const artifacts = new FileArtifacts(join(root, 'artifacts'));
  const mode = process.platform === 'win32' ? 0o666 : 0o644;
  const manifest = Buffer.from('{"manifest":true}').toString('base64');
  const parent = await artifacts.putJson({
    kind: 'file-tree',
    files: [
      { path: 'manifest.json', mode, base64: manifest },
      {
        path: 'notes.md',
        mode,
        base64: Buffer.from('old').toString('base64'),
      },
    ],
  });
  let validated = false;
  const context: RuntimeContext = new RuntimeContext().extend({
    directory: root,
    experimentId: 'mode-normalization',
    signal: new AbortController().signal,
    artifacts,
    facts: new FileFacts(join(root, 'facts')),
    readEvidence: async () => ({}),
    validateResourceEdit: async (ref: string) => {
      validated = true;
      const tree = parseFileTree(await artifacts.readJson(ref));
      assert.deepEqual(
        new Map(tree.files.map((file) => [file.path, file.mode])),
        new Map([
          ['manifest.json', mode],
          ['notes.md', mode],
        ]),
      );
    },
    invokeAgent: async (_binding, _request, delivery) => {
      const raw = await artifacts.putJson({
        kind: 'file-tree',
        files: [
          { path: 'manifest.json', mode: 0o777, base64: manifest },
          {
            path: 'notes.md',
            mode: 0o777,
            base64: Buffer.from('new').toString('base64'),
          },
        ],
      });
      const snapshotRef = await artifacts.putJson({
        text: 'Update notes',
        items: [{ artifactRef: raw, reason: 'Update notes' }],
      });
      await delivery?.validateFile?.('candidate', raw, context.signal);
      return { text: 'Update notes', snapshotRef };
    },
  });
  const result = await editResource(
    { prompt },
    {
      goal: 'Improve',
      editConstraints: { allowedPaths: ['notes.md'] },
    },
    parent,
    context,
    'Update notes',
  );
  assert.equal(validated, true);
  assert.ok(result.resourceRef);
  const accepted = parseFileTree(await artifacts.readJson(result.resourceRef));
  assert.deepEqual(
    new Map(accepted.files.map((file) => [file.path, file.mode])),
    new Map([
      ['manifest.json', mode],
      ['notes.md', mode],
    ]),
  );
  assert.ok(result.changeRef);
  assert.deepEqual(object(await artifacts.readJson(result.changeRef)).edits, [
    { path: 'notes.md', content: 'new' },
  ]);
});

for (const failure of [
  'unreadable file',
  'unreadable directory',
  'unreadable note',
  'storage permission',
  'unused note',
  'invalid note directory',
] as const) {
  test(
    `resource delivery handles ${failure} at its source`,
    {
      skip:
        failure.startsWith('unreadable') &&
        (process.platform === 'win32' || process.geteuid?.() === 0),
    },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'rsi-resource-capture-'));
      t.after(() => removePrivateTree(root));
      const prompt = join(root, 'prompt.md');
      await writeFile(prompt, 'Edit the resource.');
      const artifacts = new FileArtifacts(join(root, 'artifacts'));
      const unavailable = Object.assign(
        new Error('Cannot write the artifact store'),
        { code: 'EACCES', path: join(root, 'artifacts', 'blocked') },
      );
      let attempts = 0;
      const context: RuntimeContext = new RuntimeContext().extend({
        directory: root,
        experimentId: 'capture',
        signal: new AbortController().signal,
        artifacts,
        facts: new FileFacts(join(root, 'facts')),
        readEvidence: async () => ({}),
        invokeAgent: (_binding, request, delivery) =>
          runResourceEditor(
            context.extend({ agentDelivery: delivery }),
            request,
            async (cwd, message) => {
              attempts++;
              const candidate = join(cwd, 'candidate');
              if (attempts === 1 && failure.startsWith('unreadable')) {
                const locked = join(candidate, 'locked');
                if (failure === 'unreadable note') {
                  await writeFile(join(candidate, 'notes.md'), 'corrected');
                  await mkdir(join(cwd, 'notes'));
                  const note = join(cwd, 'notes/01.md');
                  await writeFile(note, 'Unreadable note');
                  await chmod(note, 0);
                  return '';
                }
                if (failure === 'unreadable directory') {
                  await mkdir(locked);
                  await writeFile(join(locked, 'entry.md'), 'unreadable');
                  const external = join(root, 'outside');
                  await mkdir(external, { mode: 0o500 });
                  await symlink(external, join(locked, 'linked-dir'), 'dir');
                } else await writeFile(locked, 'unreadable');
                await chmod(locked, 0);
              } else {
                if (failure.startsWith('unreadable'))
                  assert.match(message, /unreadable.*locked/i);
                await writeFile(join(candidate, 'notes.md'), 'corrected');
                if (failure === 'unused note') {
                  await mkdir(join(cwd, 'notes'));
                  await symlink(
                    candidate,
                    join(cwd, 'notes/01.md'),
                    process.platform === 'win32' ? 'junction' : 'dir',
                  );
                }
                if (failure === 'invalid note directory' && attempts === 1) {
                  await symlink(
                    'notes',
                    join(cwd, 'notes'),
                    process.platform === 'win32' ? 'junction' : 'dir',
                  );
                  return '';
                }
                if (failure === 'storage permission')
                  artifacts.putJson = async () => {
                    throw unavailable;
                  };
              }
              return 'Use the final reply.';
            },
          ),
      });
      const result = editResource(
        { prompt },
        { goal: 'Improve' },
        null,
        context,
        'Update notes',
      );
      if (failure === 'storage permission') {
        await assert.rejects(result, (error) => error === unavailable);
        assert.equal(attempts, 1);
      } else {
        assert.deepEqual(
          await resourceFiles((await result).resourceRef, context),
          { 'notes.md': 'corrected' },
        );
        const invalidSource =
          failure === 'unreadable directory' || failure === 'unreadable file';
        assert.equal(attempts, invalidSource ? 2 : 1);
        if (failure === 'unreadable directory')
          assert.equal((await stat(join(root, 'outside'))).mode & 0o777, 0o500);
      }
    },
  );
}
