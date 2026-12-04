import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeContext } from '../../src/contracts/index.js';
import {
  agentConfigSchema,
  editResource,
  requestFileEdit,
  resourceFiles,
} from '../../src/plugins/shared/agent-editing/index.js';
import { prepareAgentProject } from '../../src/index.js';
import { createArtifactSelector } from '../../src/plugins/selector-artifacts/service.js';
import { runResourceEditor } from '../fixtures/resource-editing.js';
import { FileArtifacts, FileFacts } from '../../src/runtime/storage/index.js';
import { string } from '../../src/shared/json.js';
import { validate } from '../../src/shared/schema.js';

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

test('resource editors receive the path and validation error until their files are valid', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-resource-correction-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prompt = join(root, 'prompt.md');
  await writeFile(prompt, 'Edit notes.md');
  let rounds = 0;
  const context: RuntimeContext = new RuntimeContext().extend({
    directory: root,
    experimentId: 'resource-correction',
    signal: new AbortController().signal,
    artifacts: new FileArtifacts(join(root, 'artifacts')),
    facts: new FileFacts(join(root, 'facts')),
    readEvidence: async () => ({}),
    invokeAgent: (_binding, request, options) =>
      runResourceEditor(
        context.extend({ agentDelivery: options }),
        request,
        async (cwd, message) => {
          rounds++;
          const candidate = join(cwd, 'candidate');
          if (rounds === 1) {
            await writeFile(join(candidate, 'private.md'), 'unauthorized');
          } else if (rounds === 2) {
            assert.match(message, /private\.md/);
            await writeFile(join(candidate, 'notes.md'), Buffer.from([0xff]));
          } else {
            assert.match(message, /notes\.md/);
            assert.match(message, /UTF-8/i);
            await writeFile(join(candidate, 'notes.md'), 'corrected');
          }
          return 'Revise notes';
        },
      ),
  });
  const result = await editResource(
    { prompt },
    { goal: 'Improve', editConstraints: { allowedPaths: ['notes.md'] } },
    null,
    context,
    'Revise notes',
  );
  assert.equal(rounds, 3);
  assert.deepEqual(await resourceFiles(result.resourceRef, context), {
    'notes.md': 'corrected',
  });
});
