import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeContext } from '../../src/contracts/index.js';
import { createMemoryAgent } from '../../src/plugins/memory-agent/service.js';
import {
  FileArtifacts,
  FileFacts,
  FileWorkspaces,
} from '../../src/runtime/storage/index.js';
import { object, string } from '../../src/shared/json.js';

test('memory retries one non-JSON response with a JSON-only correction', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'rsi-memory-json-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = new FileArtifacts(join(root, 'artifacts'));
  const facts = new FileFacts(join(root, 'facts'));
  const workspaces = new FileWorkspaces(join(root, 'workspaces'), artifacts);
  const factsPath = 'context/evolution/training-summary.json';
  await facts.write('evidence-views', 'window', {
    experimentId: 'experiment',
    view: 'evolution-observations/v1',
    moduleKind: 'memory',
    evidenceView: 'training-summary',
    index: { calls: ['training'] },
    files: { [factsPath]: JSON.stringify({ measurements: [] }) },
  });
  const prompt = join(root, 'prompt.md');
  await writeFile(prompt, 'Record the retained experience.');
  let calls = 0;
  const services = new RuntimeContext().extend({
    rootDirectory: root,
    dataDirectory: root,
    artifacts,
    facts,
    workspaces,
    invokeAgent: async (_binding, request) => {
      calls += 1;
      if (calls === 1)
        throw {
          name: 'AgentOutputError',
          message:
            'Agent final response must be a JSON object; cause: Unexpected token \'A\', "All three "... is not valid JSON',
          cause: { name: 'SyntaxError', message: 'Unexpected token A in JSON' },
        };
      assert.match(
        request.message,
        /previous final response was not parseable as a JSON object/u,
      );
      assert.match(request.message, /Do not explain, summarize/u);
      assert.match(
        request.message,
        /Use the shape \{"edits":\[\{"path":"\.\.\.","content":"\.\.\."\}\],"reason":"\.\.\."\}/u,
      );
      return {
        edits: [{ path: 'memory.md', content: 'Recovered memory.\n' }],
        reason: 'Recover the invalid response',
      };
    },
  });
  const operation = await createMemoryAgent({ prompt }, services);
  t.after(() => operation.dispose());
  const context = new RuntimeContext()
    .extend({
      experimentId: 'experiment',
      callId: 'remember',
      bindingId: 'memory',
      idempotencyKey: 'remember',
      directory: root,
      signal: new AbortController().signal,
      cleanup: new AbortController().signal,
    })
    .extend(services);

  const output = object(
    await operation.execute(
      {
        parentVersionRef: null,
        resourceRef: null,
        goal: 'Retain the useful result.',
        evidenceRefs: ['window'],
        editConstraints: {},
      },
      context,
    ),
  );

  assert.equal(calls, 2);
  assert.equal(output.status, 'updated');
  const snapshot = join(root, 'snapshot');
  await artifacts.materialize(string(output.resourceRef), snapshot);
  assert.equal(
    await readFile(join(snapshot, 'memory.md'), 'utf8'),
    'Recovered memory.\n',
  );
});
