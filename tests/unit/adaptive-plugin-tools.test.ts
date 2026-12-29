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
import { PluginDraft } from '../../src/runtime/evolution/plugin-tools.js';
import { FileArtifacts, FileFacts } from '../../src/runtime/storage/index.js';
import type {
  FileTreeArtifact,
  JsonObject,
} from '../../src/contracts/index.js';
import { digest, object } from '../../src/shared/json.js';
const signal = new AbortController().signal;
const contract = {
  id: 'contract.failure-analysis',
  input_schema: true,
  output_schema: true,
};
function draftFixture(parentPlugins: JsonObject = {}, storage?: string) {
  const draft = new PluginDraft({
    id: 'd',
    ...(storage && {
      journal: {
        experimentId: 'test',
        facts: new FileFacts(join(storage, 'facts')),
        artifacts: new FileArtifacts(join(storage, 'artifacts')),
      },
    }),
    parentPlugins,
    grants: {
      edits: { create: true },
      immutable: ['recovery'],
      canExecute: true,
    },
    scope: { plugins: { create: { allowNewContracts: true } } },
    runtime: {
      execution: { trust: 'cooperative', minimumIsolation: [] },
      maxAddedBindings: 1,
      workerTimeoutSeconds: 10,
    },
    bindings: {},
    known: () => undefined,
  });
  const tree: FileTreeArtifact = { kind: 'file-tree', files: [] };
  async function run(name: string, data: JsonObject = {}) {
    const { result, edits } = await draft.run(
      name,
      { draftId: 'd', snapshot: digest(tree), ...data },
      tree,
      signal,
    );
    for (const file of edits ?? [])
      tree.files = [...tree.files.filter((p) => p.path !== file.path), file];
    return result;
  }
  return { run, tree, draft };
}
test('keeps development independent of binding and live state', async () => {
  const { run, tree, draft } = draftFixture();
  const input = { binding: 'analyzer', plugin: 'failure.analyzer', config: {} };
  const scaffold = await run('plugin_scaffold', { id: input.plugin, contract });
  assert.deepEqual(scaffold.bindingNames, []);
  assert.equal(
    (await run('plugin_validate', { plugin: input.plugin })).valid,
    true,
  );
  const bound = await run('plugin_bind', input);
  assert.equal(object(object(bound.require).analyzer).contract, contract.id);
  assert.equal(
    object((await run('plugin_inspect')).permissions).remainingSlots,
    0,
  );
  assert.deepEqual((await run('plugin_bind', input)).changes, bound.changes);
  await assert.rejects(
    run('plugin_bind', { ...input, snapshot: 'old' }),
    /stale/i,
  );
  assert.equal((await draft.capture(tree, signal)).length, 1);
  tree.files.find((f) => f.path.endsWith('service.ts'))!.base64 =
    Buffer.from('invalid').toString('base64');
  await assert.rejects(draft.capture(tree, signal), /stale/i);
});
test('inspection counts retained plugins and binding denies an exhausted allowance', async () => {
  const { run } = draftFixture({
    retained: { action: 'add' },
    existing: { action: 'replace' },
  });
  const permissions = object((await run('plugin_inspect')).permissions);
  assert.equal(permissions.remainingSlots, 0);
  assert.equal(permissions.canAddBinding, false);
  assert.deepEqual(permissions.immutableBindings, ['recovery']);
  await run('plugin_scaffold', { id: 'another', contract });
  await assert.rejects(
    run('plugin_bind', { binding: 'extra', plugin: 'another' }),
    /maxAddedBindings/,
  );
});
test('E02 rejects direct registration edits and self-authorization at final capture', async () => {
  const { run, tree, draft } = draftFixture();
  await assert.rejects(
    run('plugin_scaffold', { id: 'bad', contract, binding: 'recovery' }),
    /immutable/i,
  );
  for (const path of [
    'plugins/changes.json',
    'plugins/evolutionScope.json',
    'plugins/recovery/index.ts',
  ]) {
    const tampered: FileTreeArtifact = {
      ...tree,
      files: [{ path, mode: 420, base64: 'e30=' }],
    };
    await assert.rejects(
      draft.capture(tampered, signal),
      /unauthorized|metadata/i,
    );
  }
  assert.deepEqual(await draft.capture(tree, signal), []);
});
import { RuntimeContext } from '../../src/contracts/index.js';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compileSchema } from '../../src/shared/schema.js';
import { executeAgentRound } from '../../src/runtime/services/agent-execution/execute-round.js';
import {
  inspectCandidate,
  applyDraftEdits,
} from '../../src/runtime/services/agent-execution/edit-snapshot.js';

test(
  'plugin drafts written under a restrictive umask reopen from disk and reject mode changes',
  { skip: process.platform === 'win32' },
  async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), 'draft-'));
    const { draft } = draftFixture({}, cwd);
    t.after(() => rm(cwd, { recursive: true, force: true }));
    await mkdir(join(cwd, 'candidate'));

    async function publish(name: string, input: JsonObject) {
      const tree = await inspectCandidate(cwd);
      const { edits } = await draft.run(
        name,
        { draftId: 'd', snapshot: digest(tree), ...input },
        tree,
        signal,
      );
      assert.ok(edits);
      const previous = process.umask(0o077);
      try {
        await applyDraftEdits(cwd, tree, edits, signal);
      } finally {
        process.umask(previous);
      }
    }

    await publish('plugin_scaffold', { id: 'example', contract });
    await publish('plugin_bind', { plugin: 'example', binding: 'analyzer' });
    const { draft: reopened } = draftFixture({}, cwd);
    const bindings = await reopened.capture(
      await inspectCandidate(cwd),
      signal,
    );
    assert.deepEqual(
      bindings.map((change) => change.binding),
      ['analyzer'],
    );

    await chmod(join(cwd, 'candidate/plugins/changes.json'), 0o600);
    await assert.rejects(reopened.capture(await inspectCandidate(cwd), signal));
  },
);

test('Agent tools patch only the captured candidate and leave concurrent edits intact', async (t) => {
  const { draft } = draftFixture();
  const cwd = await mkdtemp(join(tmpdir(), 'tool-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, 'candidate'));
  const ctx = new RuntimeContext().extend({
    signal,
    agentDelivery: { development: draft },
  });
  const tools = new Map(
    draft.tools.map((x) => [x.name, compileSchema(x.inputSchema, x.name)]),
  );
  await executeAgentRound(
    {
      async execute(_, c) {
        const { draftId, snapshot } = object(
          await c.callAgentTool('plugin_inspect', {}),
        );
        await c.callAgentTool('plugin_scaffold', {
          draftId,
          snapshot,
          id: 'example',
          contract,
        });
        const current = await inspectCandidate(cwd);
        assert.ok(
          current.files.some((f) => f.path === 'plugins/example/index.ts'),
        );
        await writeFile(join(cwd, 'candidate', 'change'), 'human');
        await assert.rejects(
          applyDraftEdits(
            cwd,
            current,
            [{ path: 'plugins/changes.json', mode: 420, base64: 'e30=' }],
            signal,
          ),
          /stale/i,
        );
        assert.ok(
          (await inspectCandidate(cwd)).files.some((f) => f.path === 'change'),
        );
        return { text: 'ok' };
      },
    },
    { message: 'create', cwd, capture: ['candidate'] },
    ctx,
    tools,
    [],
  );
});

test('inspection lists usable permissions without exposing storage paths or editing their source', async () => {
  const { run } = draftFixture();
  const permissions = object((await run('plugin_inspect')).permissions);
  assert.deepEqual(permissions.create, { allowNewContracts: true });
  assert.deepEqual(permissions.added, { services: [], invoke: [] });
  assert.equal(permissions.maxAddedBindings, 1);
  assert.equal(permissions.sourceDirectories, undefined);
  object(permissions.added).services = ['readMeasurement'];
  assert.deepEqual(
    object(object((await run('plugin_inspect')).permissions).added).services,
    [],
  );
});
