import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentOutputError,
  RuntimeContext,
  type JsonObject,
} from '../../src/contracts/index.js';
import {
  agentConfigSchema,
  editResource,
  requestEdit,
  resourceFiles,
  validateEdits,
} from '../../src/plugins/shared/agent-editing/index.js';
import { prepareAgentProject } from '../../src/index.js';
import { createArtifactSelector } from '../../src/plugins/selector-artifacts/service.js';
import { proposerEditOutputSchema } from '../../src/plugins/proposer-agent/edits.js';
import {
  FileArtifacts,
  FileWorkspaces,
} from '../../src/runtime/storage/index.js';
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
  const context = new RuntimeContext().extend({
    directory: root,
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
      assert.deepEqual(request.outputSchema.required, [
        'selectedIndex',
        'reason',
      ]);
      return { selectedIndex: 0, reason: 'Correct' };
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
    const context = new RuntimeContext().extend({
      directory: root,
      artifacts: new FileArtifacts(join(root, 'artifacts')),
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
        return {
          edits: [{ path: 'context/notes.md', content: 'Tampered note' }],
          reason: 'Record a note in the candidate tree',
        };
      },
    });
    await assert.rejects(
      requestEdit(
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
  const context = new RuntimeContext().extend({
    directory: root,
    artifacts,
    readEvidence: async () => ({}),
    invokeAgent: async (_binding, request) => ({
      edits: [],
      reason: await readFile(join(string(request.cwd), 'AGENTS.md'), 'utf8'),
    }),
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
    const response = await requestEdit(
      { prompt },
      { goal: 'Improve' },
      snapshot,
      context,
      'Improve the supplied files.',
    );
    assert.ok(string(response.reason).startsWith(instructions + '\n'));
  }
});

test('editor retries one schema-invalid result and surfaces a second failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-editor-retry-'));
  try {
    const prompt = join(root, 'prompt.md');
    await writeFile(prompt, 'Return the edit contract.\n');
    const cases = [
      {
        name: 'missing edits',
        detail: "Agent output: data must have required property 'edits'",
      },
      {
        name: 'result envelope',
        detail: 'Agent output: data must NOT have additional properties',
      },
      {
        name: 'foreign error identity',
        detail: "Agent output: data must have required property 'proposals'",
        foreign: true,
      },
    ];
    for (const item of cases) {
      let calls = 0;
      const context = new RuntimeContext().extend({
        directory: root,
        signal: new AbortController().signal,
        artifacts: new FileArtifacts(join(root, `artifacts-${calls}`)),
        readEvidence: async () => ({}),
        invokeAgent: async (_binding, request) => {
          calls += 1;
          if (calls === 1 && 'foreign' in item && item.foreign)
            throw Object.assign(new Error(item.detail), {
              name: 'AgentOutputError',
            });
          if (calls === 1)
            throw new AgentOutputError(item.detail, {
              cause: new Error(item.name),
            });
          assert.match(
            request.message,
            /previous final response failed output validation/u,
          );
          assert.match(
            request.message,
            /top-level structure required by that schema/u,
          );
          assert.match(
            request.message,
            /Return \{"edits":\[\.\.\.\],"reason":"\.\.\."\}/u,
          );
          return { edits: [], reason: `Recovered from ${item.name}` };
        },
      });
      assert.deepEqual(
        await requestEdit(
          { prompt },
          { goal: 'Improve guidance' },
          null,
          context,
          'Improve the supplied files.',
          undefined,
          undefined,
          [],
          true,
        ),
        { edits: [], reason: `Recovered from ${item.name}` },
      );
      assert.equal(calls, 2);
    }

    let exhaustedCalls = 0;
    const exhausted = new RuntimeContext().extend({
      directory: root,
      signal: new AbortController().signal,
      artifacts: new FileArtifacts(join(root, 'artifacts-exhausted')),
      readEvidence: async () => ({}),
      invokeAgent: async () => {
        exhaustedCalls += 1;
        throw new AgentOutputError(
          "Agent output: data must have required property 'edits'",
        );
      },
    });
    await assert.rejects(
      requestEdit(
        { prompt },
        { goal: 'Improve guidance' },
        null,
        exhausted,
        'Improve the supplied files.',
        undefined,
        undefined,
        [],
        true,
      ),
      AgentOutputError,
    );
    assert.equal(exhaustedCalls, 2);
    await assert.rejects(
      validateEdits(
        root,
        { edits: [{ path: '../escape.md', content: 'blocked' }], reason: 'x' },
        exhausted,
      ),
      /Invalid|outside|scope|path/iu,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('editor retries one invalid edit plan before changing the resource', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-editor-plan-retry-'));
  try {
    const prompt = join(root, 'prompt.md');
    await writeFile(prompt, 'Return the edit contract.\n');
    const artifacts = new FileArtifacts(join(root, 'artifacts'));
    let calls = 0;
    const context = new RuntimeContext().extend({
      directory: root,
      signal: new AbortController().signal,
      artifacts,
      workspaces: new FileWorkspaces(join(root, 'workspaces'), artifacts),
      readEvidence: async () => ({}),
      invokeAgent: async (_binding, request) => {
        calls += 1;
        if (calls === 1)
          return {
            edits: [
              { path: 'note.md', content: 'first' },
              { path: 'note.md', content: 'second' },
            ],
            reason: 'Duplicate path',
          };
        assert.match(request.message, /Invalid or duplicate edit path/u);
        assert.match(request.message, /unique normalized relative paths/u);
        return {
          edits: [{ path: 'note.md', content: 'recovered' }],
          reason: 'Use one edit per path',
        };
      },
    });
    const updated = await editResource(
      { prompt },
      { goal: 'Improve guidance' },
      null,
      context,
      'Improve the supplied files.',
      undefined,
      undefined,
      true,
    );
    assert.equal(calls, 2);
    assert.deepEqual(await resourceFiles(updated.resourceRef, context), {
      'note.md': 'recovered',
    });
    assert.match(updated.reason, /one edit per path/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Proposer correction prompts describe the tagged edit variants', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-editor-tagged-retry-'));
  try {
    const prompt = join(root, 'prompt.md');
    await writeFile(prompt, 'Return the proposer edit contract.\n');
    const batchSchema = {
      type: 'object',
      additionalProperties: false,
      required: ['proposals'],
      properties: {
        proposals: {
          type: 'array',
          maxItems: 1,
          items: proposerEditOutputSchema,
        },
      },
    };
    const response = {
      reason: 'Apply tagged operations',
      edits: [
        { op: 'create', path: 'new.md', content: 'new' },
        { op: 'replace', path: 'existing.md', content: 'replacement' },
        {
          op: 'patch',
          path: 'patched.md',
          changes: [{ oldText: 'old', newText: 'new' }],
        },
        { op: 'delete', path: 'deleted.md' },
      ],
    };
    for (const [schema, result] of [
      [proposerEditOutputSchema, response],
      [batchSchema, { proposals: [response] }],
    ] as const) {
      let calls = 0;
      const context = new RuntimeContext().extend({
        directory: root,
        signal: new AbortController().signal,
        artifacts: new FileArtifacts(join(root, 'artifacts')),
        readEvidence: async () => ({}),
        invokeAgent: async (_binding, request) => {
          calls += 1;
          if (calls === 1)
            throw new AgentOutputError(
              "Agent output: data must have required property 'op'",
            );
          assert.match(
            request.message,
            /\{"op":"create","path":"\.\.\.","content":"\.\.\."\}/u,
          );
          assert.match(
            request.message,
            /\{"op":"patch","path":"\.\.\.","changes"/u,
          );
          assert.match(request.message, /Delete must omit content/u);
          return result as unknown as JsonObject;
        },
      });
      const actual = await requestEdit(
        { prompt },
        { goal: 'Improve guidance' },
        null,
        context,
        'Improve the supplied files.',
        undefined,
        schema,
        [],
        true,
      );
      validate(schema, actual, 'corrected output');
      assert.equal(calls, 2);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('editor retries file-versus-directory conflicts before applying edits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-editor-tree-retry-'));
  try {
    const prompt = join(root, 'prompt.md');
    await writeFile(prompt, 'Return the edit contract.\n');
    const artifacts = new FileArtifacts(join(root, 'artifacts'));
    const snapshot = await artifacts.putJson({
      kind: 'file-tree',
      files: [
        {
          path: 'notes',
          mode: 0o644,
          base64: Buffer.from('existing file').toString('base64'),
        },
        {
          path: 'folder/input.md',
          mode: 0o644,
          base64: Buffer.from('existing input').toString('base64'),
        },
      ],
    });
    for (const [invalidPath, correctedPath] of [
      ['notes/summary.md', 'summary.md'],
      ['folder', 'folder/summary.md'],
    ] as const) {
      let calls = 0;
      const context = new RuntimeContext().extend({
        directory: root,
        signal: new AbortController().signal,
        artifacts,
        workspaces: new FileWorkspaces(join(root, 'workspaces'), artifacts),
        readEvidence: async () => ({}),
        invokeAgent: async (_binding, request) => {
          calls += 1;
          if (calls === 1)
            return {
              edits: [{ path: invalidPath, content: 'invalid' }],
              reason: `Initial ${invalidPath}`,
            };
          assert.match(
            request.message,
            /conflicts with a file|cannot overwrite a directory/u,
          );
          return {
            edits: [{ path: correctedPath, content: 'recovered' }],
            reason: `Corrected ${correctedPath}`,
          };
        },
      });
      const updated = await editResource(
        { prompt },
        { goal: 'Improve guidance' },
        snapshot,
        context,
        'Improve the supplied files.',
        undefined,
        undefined,
        true,
      );
      assert.equal(calls, 2);
      const files = await resourceFiles(updated.resourceRef, context);
      assert.equal(files[correctedPath], 'recovered');
      assert.equal(files.notes, 'existing file');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
