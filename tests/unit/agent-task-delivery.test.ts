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

import { agentFixture } from '../helpers/agent-delivery.js';
import { parseProposal } from '../../src/plugins/proposer-agent/skill.js';
import { createProposerAgent } from '../../src/plugins/proposer-agent/service.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { getLogger } from '@logtape/logtape';
import {
  access,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import {
  parseFileTree,
  type AgentInput,
  type JsonObject,
  type Operation,
} from '../../src/contracts/index.js';
import {
  AgentSessionUnavailableError,
  OperationRejectedError,
} from '../../src/contracts/runtime/errors.js';
import { shouldRetainAgentSession } from '../../src/plugins/shared/native-agent/session.js';
import { deliverAgentTask } from '../../src/runtime/services/agent-execution/delivery.js';
import { managedAgentOperation } from '../../src/runtime/services/agent-execution/task.js';
import { object, string } from '../../src/shared/json.js';
import { deliverySupplement } from '../../src/shared/agent-delivery.js';

const deliveryTool = {
  name: 'submit_result',
  description: 'Submit a verified result.',
  inputSchema: {
    type: 'object',
    properties: { value: { type: 'string' } },
    required: ['value'],
    additionalProperties: false,
  },
};

for (const fails of [false, true]) {
  test(`a redirected checkpoint workspace cleans up after fallback ${fails ? 'failure' : 'success'}`, async (t) => {
    const { context, directory, execute } = await agentFixture(t);
    let redirected: string | undefined;
    const result = execute(
      {
        async execute(raw): Promise<JsonObject> {
          const { cwd, sessionId } = object(raw);
          if (!redirected) {
            redirected = string(cwd);
            await rm(redirected, { recursive: true });
            await symlink(
              directory,
              redirected,
              process.platform === 'win32' ? 'junction' : 'dir',
            );
            if (fails)
              context.artifacts.materialize = async () => {
                throw new Error('Artifact unavailable');
              };
            return { text: '', sessionId: 'stale-session' };
          }
          assert.notEqual(cwd, redirected);
          assert.equal(sessionId, undefined);
          return {
            text: await readFile(
              join(string(cwd), 'candidate/input.txt'),
              'utf8',
            ),
          };
        },
        async dispose() {},
      },
      { cwd: directory, message: 'Read the candidate.' },
      context.extend({
        agentDelivery: {
          missingDelivery: (_calls, text) => (text ? undefined : 'Explain.'),
        },
      }),
    );
    if (fails) await assert.rejects(result, /Artifact unavailable/);
    else assert.equal((await result).text, 'original');
    assert.ok(redirected);
    await assert.rejects(access(dirname(redirected)), { code: 'ENOENT' });
    assert.equal(
      await readFile(join(directory, 'candidate/input.txt'), 'utf8'),
      'original',
    );
  });
}

test('managed Agent admission rejects a caller-supplied session before execution', async (t) => {
  const { context, directory } = await agentFixture(t);
  const operation = managedAgentOperation({
    async execute() {
      assert.fail('Unexpected Agent launch');
    },
    async dispose() {},
  });
  t.after(() => operation.dispose());
  await assert.rejects(
    operation.execute(
      { cwd: directory, message: 'Read.', sessionId: 'caller-session' },
      context,
    ),
    /sessionId/,
  );
});

test('Runtime validates tool deliveries and restores verified changes after a dead session', async (t) => {
  const fixture = await agentFixture(t);
  const request: AgentInput = {
    cwd: fixture.directory,
    message: 'Edit the project and submit two results.',
    capture: ['candidate'],
    tools: [deliveryTool],
  };
  const scope = fixture.context.extend({
    agentDelivery: {
      validateTool(_name: string, input: { value?: unknown }) {
        if (input.value === 'invalid') throw new Error('Value rejected');
      },
      missingDelivery: (accepted: unknown[]) =>
        accepted.length < 2 ? 'Submit the remaining result.' : undefined,
    },
  });
  const rounds: { cwd: string; sessionId: unknown }[] = [];
  const operation: Operation = {
    async execute(input, context): Promise<JsonObject> {
      const task = object(input);
      const cwd = string(task.cwd);
      const candidate = join(cwd, 'candidate', 'input.txt');
      rounds.push({ cwd, sessionId: task.sessionId });
      assert.equal(
        deliverySupplement in context && context[deliverySupplement],
        rounds.length > 1,
      );
      if (rounds.length === 1) {
        assert.equal(task.message, request.message);
        assert.notEqual(cwd, fixture.directory);
        await assert.rejects(
          context.callAgentTool!('invented', {}),
          /invented/,
        );
        await assert.rejects(
          context.callAgentTool!('submit_result', {}),
          /value/,
        );
        await assert.rejects(
          context.callAgentTool!('submit_result', { value: 'invalid' }),
          /Value rejected/,
        );
        await context.callAgentTool!('submit_result', { value: 'first' });
        await writeFile(candidate, 'verified');
        return { text: 'First result submitted.', sessionId: 'native-session' };
      }
      if (rounds.length === 2) {
        assert.equal(cwd, rounds[0]!.cwd);
        assert.equal(task.sessionId, 'native-session');
        assert.match(string(task.message), /Submit the remaining result/);
        await writeFile(candidate, 'unconfirmed');
        throw new AgentSessionUnavailableError('Native session expired');
      }
      assert.notEqual(cwd, rounds[0]!.cwd);
      assert.equal(task.sessionId, undefined);
      assert.match(string(task.message), /first/);
      assert.equal(await readFile(candidate, 'utf8'), 'verified');
      await writeFile(join(cwd, 'private-draft.txt'), 'not a delivered file');
      await context.callAgentTool!('submit_result', { value: 'second' });
      return { text: 'Done.', toolCalls: [{ name: 'forged', input: {} }] };
    },
    async dispose() {},
  };

  const result = object(await fixture.execute(operation, request, scope));
  assert.equal(rounds.length, 3);
  assert.equal(result.text, 'Done.');
  assert.deepEqual(result.toolCalls, [
    { name: 'submit_result', input: { value: 'first' } },
    { name: 'submit_result', input: { value: 'second' } },
  ]);
  assert.equal(
    await readFile(join(fixture.directory, 'candidate', 'input.txt'), 'utf8'),
    'original',
  );
  const manifest = object(
    await fixture.context.artifacts.readJson(string(result.snapshotRef)),
  );
  assert.ok(Array.isArray(manifest.items));
  const item = object(manifest.items[0]);
  const tree = parseFileTree(
    await fixture.context.artifacts.readJson(string(item.artifactRef)),
  );
  assert.deepEqual(
    tree.files.map(({ path, base64 }) => [
      path,
      Buffer.from(base64, 'base64').toString(),
    ]),
    [['input.txt', 'verified']],
  );
  assert.deepEqual(await fixture.execute(operation, request, scope), result);
  assert.equal(rounds.length, 3);
});

test('Runtime stops after three supplements when prose supplies no accepted delivery', async (t) => {
  const fixture = await agentFixture(t);
  const request: AgentInput = {
    cwd: fixture.directory,
    message: 'Submit the result.',
    tools: [deliveryTool],
  };
  const scope = fixture.context.extend({
    agentDelivery: {
      missingDelivery: () => 'A submitted result is required.',
    },
  });
  let rounds = 0;
  const operation: Operation = {
    async execute() {
      rounds++;
      return { text: '{"value":"this is only prose"}' };
    },
    async dispose() {},
  };
  await assert.rejects(
    fixture.execute(operation, request, scope),
    /A submitted result is required/,
  );
  assert.equal(rounds, 4);
  await assert.rejects(fixture.execute(operation, request, scope));
  assert.equal(rounds, 4);
});

test('Runtime never restarts a round with unconfirmed cleanup', async (t) => {
  const fixture = await agentFixture(t);
  const request: AgentInput = {
    cwd: fixture.directory,
    message: 'Submit two results.',
    tools: [deliveryTool],
  };
  const scope = fixture.context.extend({
    agentDelivery: {
      missingDelivery: () => 'Submit the remaining result.',
    },
  });
  let rounds = 0;
  let unconfirmedDirectory = '';
  const operation: Operation = {
    async execute(input, context) {
      rounds++;
      if (rounds === 1) {
        await context.callAgentTool!('submit_result', { value: 'verified' });
        return { text: 'One result verified.' };
      }
      unconfirmedDirectory = string(object(input).cwd);
      await writeFile(join(unconfirmedDirectory, 'still-running'), 'pending');
      throw Object.assign(new Error('Work did not settle'), {
        status: 'unknown',
      });
    },
    async dispose() {},
  };
  await assert.rejects(
    fixture.execute(operation, request, scope),
    /Work did not settle/,
  );
  await assert.rejects(fixture.execute(operation, request, scope), {
    status: 'unknown',
  });
  assert.equal(rounds, 2);
  const active = await fixture.context.facts.read('agent-delivery', 'agent');
  assert.equal(active.phase, 'running');
  assert.deepEqual(object(active.checkpoint).accepted, [
    { name: 'submit_result', input: { value: 'verified' } },
  ]);
  assert.equal(active.workspace, basename(unconfirmedDirectory));
  assert.equal(
    await readFile(join(unconfirmedDirectory, 'still-running'), 'utf8'),
    'pending',
  );
});

test('sealed cleanup leaves a linked session entry target intact', async (t) => {
  const { directory, execute } = await agentFixture(t);
  let owner: string | undefined;
  await execute(
    {
      async execute(input) {
        owner = dirname(string(object(input).cwd));
        await symlink(
          directory,
          join(owner, 'session-link'),
          process.platform === 'win32' ? 'junction' : 'dir',
        );
        return { text: 'Finished.' };
      },
      async dispose() {},
    },
    { cwd: directory, message: 'Read the candidate.' },
  );
  assert.ok(owner);
  await assert.rejects(access(owner), { code: 'ENOENT' });
  assert.equal(
    await readFile(join(directory, 'candidate/input.txt'), 'utf8'),
    'original',
  );
});

test(
  'sealed cleanup waits for a Windows child to release its working directory',
  {
    skip: process.platform !== 'win32',
  },
  async (t) => {
    const { directory, execute } = await agentFixture(t);
    let owner: string | undefined;
    let closed: Promise<unknown> | undefined;
    try {
      const result = await execute(
        {
          async execute(input) {
            const cwd = string(object(input).cwd);
            owner = dirname(cwd);
            // Keep the directory busy beyond the ordinary 300 ms cleanup window.
            const child = spawn(
              process.execPath,
              ['-e', 'setTimeout(() => {}, 500)'],
              {
                cwd,
                windowsHide: true,
                stdio: 'ignore',
              },
            );
            closed = once(child, 'close');
            await once(child, 'spawn');
            return { text: 'Finished.' };
          },
          async dispose() {},
        },
        { cwd: directory, message: 'Read the candidate.' },
      );
      assert.equal(result.text, 'Finished.');
      assert.ok(owner);
      await assert.rejects(access(owner), { code: 'ENOENT' });
    } finally {
      await closed;
    }
  },
);

test('sealed cleanup recovers a denied first directory listing', async (t) => {
  const { directory, execute } = await agentFixture(t);
  const original = fs.promises.readdir;
  let owner: string | undefined;
  let denied = false;
  const listing = t.mock.method(
    fs.promises,
    'readdir',
    async (...args: Parameters<typeof original>) => {
      const [path] = args;
      if (!denied && owner && path === owner) {
        denied = true;
        throw Object.assign(new Error('listing denied'), { code: 'EACCES' });
      }
      return original(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    const delivery = await execute(
      {
        async execute(input) {
          owner = dirname(string(object(input).cwd));
          if (process.platform !== 'win32') await fs.promises.chmod(owner, 0);
          return { text: 'Finished.' };
        },
        async dispose() {},
      },
      { cwd: directory, message: 'Read the candidate.' },
    );
    assert.ok(owner && denied);
    assert.equal(delivery.text, 'Finished.');
    await assert.rejects(access(owner), { code: 'ENOENT' });
  } finally {
    listing.mock.restore();
    syncBuiltinESMExports();
  }
});

for (const [code, target] of [
  ['EPERM', 'workspace'],
  ['EACCES', 'owner'],
  ['EBUSY', 'workspace'],
  ['EIO', 'workspace'],
  ['EIO', 'sibling'],
  ['EIO', 'nested'],
] as const) {
  test(`Agent delivery after ${target} cleanup reports ${code}`, async (t) => {
    const { context, directory, execute } = await agentFixture(t);
    const request = {
      cwd: directory,
      message: 'Edit.',
      capture: ['candidate'],
    };
    let owner: string | undefined;
    let workspace: string | undefined;
    let sibling: string | undefined;
    let runs = 0;
    const operation: Operation = {
      async execute(input) {
        runs++;
        const cwd = string(object(input).cwd);
        workspace = cwd;
        owner = dirname(cwd);
        sibling = join(owner, 'session.json');
        await writeFile(sibling, '{}');
        await writeFile(join(cwd, 'candidate/output.txt'), 'delivered');
        return { text: 'Finished.' };
      },
      async dispose() {},
    };
    const original = fs.promises.rm;
    const mixed = target === 'sibling' || target === 'nested';
    const warnings = t.mock.method(
      getLogger(['arsi', 'runtime', 'cleanup']),
      'warn',
    );
    const mock = t.mock.method(
      fs.promises,
      'rm',
      async (...args: Parameters<typeof rm>) => {
        // A single recursive removal can report only the first error.
        if (
          args[0] === owner ||
          (target !== 'owner' && args[0] === workspace) ||
          (target === 'nested' &&
            workspace &&
            args[0] === join(workspace, 'candidate/input.txt'))
        )
          throw Object.assign(new Error('cleanup denied'), {
            code: mixed ? 'EPERM' : code,
          });
        if (
          (target === 'sibling' && args[0] === sibling) ||
          (target === 'nested' &&
            workspace &&
            args[0] === join(workspace, 'candidate/output.txt'))
        )
          throw Object.assign(new Error('session cleanup failed'), { code });
        await original(...args);
      },
    );
    syncBuiltinESMExports();
    try {
      const result = execute(operation, request);
      if (code === 'EIO') {
        await assert.rejects(result, { code });
        assert.equal(warnings.mock.callCount(), 0);
      } else {
        const delivery = await result;
        assert.equal(delivery.text, 'Finished.');
        const snapshot = object(
          await context.artifacts.readJson(string(delivery.snapshotRef)),
        );
        assert.deepEqual(snapshot.paths, ['candidate']);
        assert.deepEqual(await execute(operation, request), delivery);
        assert.equal(warnings.mock.callCount(), 1);
        const args: readonly unknown[] = warnings.mock.calls[0]!.arguments;
        const warning = object(args[1]);
        assert.equal(warning.code, code);
        assert.equal(warning.callId, context.callId);
        assert.match(string(warning.owner), /^[a-f0-9]{64}$/);
        assert.ok(sibling);
        await assert.rejects(access(sibling), { code: 'ENOENT' });
      }
      assert.equal(runs, 1);
      assert.equal(
        (await context.facts.read('agent-delivery', 'agent')).phase,
        'sealed',
      );
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
  });
}

for (const mode of ['failure', 'cancellation'] as const) {
  test(`Runtime preserves snapshot publication ${mode} across cleanup failure and replay`, async (t) => {
    const fixture = await agentFixture(t);
    const request: AgentInput = {
      cwd: fixture.directory,
      message: 'Edit and submit.',
      capture: ['candidate'],
      tools: [deliveryTool],
    };
    let runs = 0;
    let owner: string | undefined;
    const operation: Operation = {
      async execute(input, context) {
        runs++;
        owner = dirname(string(object(input).cwd));
        await writeFile(
          join(string(object(input).cwd), 'candidate/output.txt'),
          'ready',
        );
        await context.callAgentTool!('submit_result', { value: 'ready' });
        return { text: 'Finished.' };
      },
      async dispose() {},
    };
    const { artifacts, facts } = fixture.context;
    const putJson = artifacts.putJson.bind(artifacts);
    const controller = new AbortController();
    const failure = new Error('Snapshot publication interrupted');
    let interrupt = true;
    const remove = fs.promises.rm;
    const warnings = t.mock.method(
      getLogger(['arsi', 'runtime', 'cleanup']),
      'warn',
    );
    const cleanup = t.mock.method(
      fs.promises,
      'rm',
      async (...args: Parameters<typeof rm>) => {
        if (owner && args[0] === owner)
          throw Object.assign(new Error('cleanup failed'), { code: 'EIO' });
        await remove(...args);
      },
    );
    artifacts.putJson = async (value) => {
      if (interrupt && object(value).kind === 'agent-edit-snapshot') {
        interrupt = false;
        if (mode === 'failure') throw failure;
        controller.abort(failure);
      }
      return putJson(value);
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        fixture.execute(
          operation,
          request,
          fixture.context.extend({ signal: controller.signal }),
        ),
        failure,
      );
      assert.equal(warnings.mock.callCount(), 1);
      const args: readonly unknown[] = warnings.mock.calls[0]!.arguments;
      assert.equal(object(args[1]).code, 'EIO');
    } finally {
      cleanup.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal((await facts.read('agent-delivery', 'agent')).phase, 'sealed');
    const result = await fixture.execute(operation, request);
    assert.equal(runs, 1);
    assert.equal(result.text, 'Finished.');
    assert.deepEqual(result.toolCalls, [
      { name: 'submit_result', input: { value: 'ready' } },
    ]);
    const manifest = object(
      await artifacts.readJson(string(result.snapshotRef)),
    );
    assert.deepEqual(manifest.paths, ['candidate']);
  });
}

test('Runtime resumes a settled checkpoint after interruption before a supplement', async (t) => {
  const fixture = await agentFixture(t);
  const request: AgentInput = {
    cwd: fixture.directory,
    message: 'Edit and submit.',
    capture: ['candidate'],
    tools: [deliveryTool],
  };
  const scope = fixture.context.extend({
    agentDelivery: {
      missingDelivery: (calls: unknown[]) =>
        calls.length < 2 ? 'Submit the second result.' : undefined,
    },
  });
  let runs = 0;
  let originalDirectory: string | undefined;
  let originalSessionDirectory: string | undefined;
  const operation: Operation = {
    async execute(input, context): Promise<JsonObject> {
      runs++;
      const task = object(input);
      const cwd = string(task.cwd);
      const candidate = join(cwd, 'candidate/input.txt');
      if (runs === 1) {
        originalDirectory = cwd;
        originalSessionDirectory = context.agentSessionDirectory;
        assert(originalSessionDirectory);
        await writeFile(
          join(originalSessionDirectory, 'native-token'),
          'historical-session',
        );
        await writeFile(candidate, 'verified');
        await context.callAgentTool!('submit_result', { value: 'first' });
        return { text: 'First result.', sessionId: 'historical-session' };
      }
      assert.equal(context.agentSessionDirectory, originalSessionDirectory);
      assert.equal(await readFile(candidate, 'utf8'), 'verified');
      if (runs === 2) {
        assert.equal(task.sessionId, 'historical-session');
        assert.equal(cwd, originalDirectory);
        assert.equal(
          await readFile(
            join(originalSessionDirectory!, 'native-token'),
            'utf8',
          ),
          'historical-session',
        );
        await writeFile(candidate, 'unconfirmed');
        throw new AgentSessionUnavailableError('Native session expired');
      }
      assert.equal(task.sessionId, undefined);
      assert.notEqual(cwd, originalDirectory);
      assert.match(
        string(task.message),
        /supplement 1 of 3.*Submit the second result/,
      );
      await context.callAgentTool!('submit_result', { value: 'second' });
      return { text: 'Done.' };
    },
    async dispose() {},
  };
  const { facts } = fixture.context;
  const write = facts.write.bind(facts);
  let interrupt = true;
  facts.write = async (kind, id, value) => {
    if (
      interrupt &&
      kind === 'agent-delivery' &&
      value.phase === 'running' &&
      value.round === 1
    ) {
      interrupt = false;
      throw new Error('Interrupted before the supplement was launched');
    }
    return write(kind, id, value);
  };
  await assert.rejects(
    fixture.execute(operation, request, scope),
    /Interrupted before the supplement/,
  );
  assert.equal(runs, 1);
  assert.equal((await facts.read('agent-delivery', 'agent')).phase, 'settled');
  const resumedScope = scope.extend({
    directory: join(scope.directory, 'resume'),
  });
  const result = await fixture.execute(operation, request, resumedScope);
  assert.equal(runs, 3);
  assert.deepEqual(result.toolCalls, [
    { name: 'submit_result', input: { value: 'first' } },
    { name: 'submit_result', input: { value: 'second' } },
  ]);
});

test('a confirmed reply survives a capture failure and resumes without another model call', async (t) => {
  const fixture = await agentFixture(t);
  const request: AgentInput = {
    cwd: fixture.directory,
    message: 'Edit.',
    capture: ['candidate'],
    tools: [deliveryTool],
  };
  let runs = 0;
  const operation: Operation = {
    async execute(input, context) {
      runs++;
      const candidate = join(string(object(input).cwd), 'candidate/input.txt');
      assert.equal(await readFile(candidate, 'utf8'), 'original');
      await writeFile(candidate, 'after');
      await context.callAgentTool!('submit_result', {
        value: `attempt-${runs}`,
      });
      return { text: 'Edited.' };
    },
    async dispose() {},
  };
  const { artifacts, facts } = fixture.context;
  const capture = artifacts.capture.bind(artifacts);
  let interrupt = true;
  artifacts.capture = async (directory) => {
    if (interrupt) {
      interrupt = false;
      throw new Error('Could not persist captured files');
    }
    return capture(directory);
  };
  await assert.rejects(
    fixture.execute(operation, request),
    /Could not persist/,
  );
  const failed = await facts.read('agent-delivery', 'agent');
  assert.equal(failed.phase, 'returned');
  assert.equal(failed.nextRound, 0);
  const result = await fixture.execute(operation, request);
  assert.equal(typeof result.snapshotRef, 'string');
  assert.deepEqual(result.toolCalls, [
    { name: 'submit_result', input: { value: 'attempt-1' } },
  ]);
  assert.equal(runs, 1);
});

test('file supplements restore accepted content and notes while repairing rejected paths', async (t) => {
  const fixture = await agentFixture(t);
  const request: AgentInput = {
    cwd: fixture.directory,
    message: 'Deliver all candidates.',
    capture: ['candidate', 'backup', 'damaged'],
  };
  const validated: string[] = [];
  const scope = fixture.context.extend({
    agentDelivery: {
      async validateFile(path: string, artifactRef: string) {
        validated.push(path);
        const tree = parseFileTree(
          await fixture.context.artifacts.readJson(artifactRef),
        );
        if (
          path === 'backup' &&
          tree.files[0]?.base64 !== Buffer.from('valid').toString('base64')
        )
          throw new OperationRejectedError('Expected valid content');
      },
    },
  });
  const outside = join(fixture.context.directory, 'private.txt');
  await writeFile(outside, 'private');
  let runs = 0;
  let originalCwd = '';
  const operation: Operation = {
    async execute(input, context): Promise<JsonObject> {
      const task = object(input);
      const cwd = string(task.cwd);
      runs++;
      if (runs === 1) {
        originalCwd = cwd;
        await mkdir(join(cwd, 'notes'));
        await writeFile(
          join(cwd, 'notes', '01.md'),
          'Accepted unchanged candidate.',
        );
        await writeFile(join(cwd, 'backup', 'result.txt'), 'invalid');
        if (process.platform === 'win32')
          await rm(join(cwd, 'damaged'), { recursive: true });
        else await symlink(outside, join(cwd, 'damaged', 'external.txt'));
        return {
          text: 'First round.',
          ...(shouldRetainAgentSession(request, context)
            ? { sessionId: 'file-session' }
            : {}),
        };
      }
      assert.equal(task.sessionId, 'file-session');
      assert.equal(cwd, originalCwd);
      assert.match(string(task.message), /backup.*Expected valid content/);
      assert.match(
        string(task.message),
        /damaged.*(Symbolic link rejected|Missing candidate directory)/,
      );
      await assert.rejects(readFile(join(cwd, 'damaged', 'external.txt')), {
        code: 'ENOENT',
      });
      assert.equal(
        await readFile(join(cwd, 'candidate', 'input.txt'), 'utf8'),
        'original',
      );
      assert.equal(
        await readFile(join(cwd, 'notes', '01.md'), 'utf8'),
        'Accepted unchanged candidate.',
      );
      await writeFile(
        join(cwd, 'candidate', 'input.txt'),
        'try to overwrite accepted',
      );
      await mkdir(join(cwd, 'notes'), { recursive: true });
      await writeFile(join(cwd, 'notes', '01.md'), 'try to overwrite note');
      await writeFile(join(cwd, 'backup', 'result.txt'), 'valid');
      await writeFile(join(cwd, 'damaged', 'result.txt'), 'repaired');
      return { text: 'Done.' };
    },
    async dispose() {},
  };
  const write = fixture.context.facts.write.bind(fixture.context.facts);
  let interrupt = true;
  fixture.context.facts.write = async (kind, id, value) => {
    if (
      interrupt &&
      kind === 'agent-delivery' &&
      value.phase === 'running' &&
      value.round === 1
    ) {
      interrupt = false;
      throw new Error('Interrupted before file supplement');
    }
    return write(kind, id, value);
  };
  await assert.rejects(
    fixture.execute(operation, request, scope),
    /Interrupted before file supplement/,
  );
  const result = await fixture.execute(
    operation,
    request,
    scope.extend({ directory: join(scope.directory, 'resume') }),
  );
  assert.equal(runs, 2);
  assert.deepEqual(validated, ['candidate', 'backup', 'backup', 'damaged']);
  const manifest = object(
    await fixture.context.artifacts.readJson(string(result.snapshotRef)),
  );
  assert.ok(Array.isArray(manifest.items));
  const original = object(manifest.items[0]);
  assert.equal(original.reason, 'Accepted unchanged candidate.');
  const tree = parseFileTree(
    await fixture.context.artifacts.readJson(string(original.artifactRef)),
  );
  assert.equal(
    Buffer.from(tree.files[0]!.base64, 'base64').toString(),
    'original',
  );
  const repaired = parseFileTree(
    await fixture.context.artifacts.readJson(
      string(object(manifest.items[2]).artifactRef),
    ),
  );
  assert.deepEqual(
    repaired.files.map(({ path }) => path),
    ['result.txt'],
  );
  assert.equal(await readFile(outside, 'utf8'), 'private');
});

for (const toolRequired of [false, true]) {
  test(`exhausted file repair ${toolRequired ? 'still rejects a missing tool' : 'seals successful and rejected slots'}`, async (t) => {
    const fixture = await agentFixture(t);
    const request: AgentInput = {
      cwd: fixture.directory,
      message: 'Deliver candidates.',
      capture: ['candidate', 'missing'],
      ...(toolRequired ? { tools: [deliveryTool] } : {}),
    };
    const scope = fixture.context.extend({
      agentDelivery: {
        validateFile() {},
        ...(toolRequired
          ? { missingDelivery: () => 'Submit required result.' }
          : {}),
      },
    });
    let runs = 0;
    const operation: Operation = {
      async execute(input) {
        runs++;
        const task = object(input);
        if (runs > 1)
          assert.match(
            string(task.message),
            /missing.*Missing candidate directory/,
          );
        await rm(join(string(task.cwd), 'missing'), { recursive: true });
        return { text: 'Status only.' };
      },
      async dispose() {},
    };
    const result = fixture.execute(operation, request, scope);
    if (toolRequired) await assert.rejects(result, /Submit required result/);
    else {
      const delivery = await result;
      const manifest = object(
        await fixture.context.artifacts.readJson(string(delivery.snapshotRef)),
      );
      assert.ok(Array.isArray(manifest.items));
      assert.equal(typeof object(manifest.items[0]).artifactRef, 'string');
      assert.match(
        string(object(manifest.items[1]).error),
        /Missing candidate directory: missing/,
      );
      assert.deepEqual(
        await fixture.execute(operation, request, scope),
        delivery,
      );
    }
    assert.equal(runs, 4);
  });
}

for (const cancellation of [false, true]) {
  test(`file validation ${cancellation ? 'cancellation' : 'infrastructure failure'} does not trigger a supplement`, async (t) => {
    const fixture = await agentFixture(t);
    const request: AgentInput = {
      cwd: fixture.directory,
      message: 'Deliver a candidate.',
      capture: ['candidate'],
    };
    const controller = new AbortController();
    const error = new Error('Validation storage unavailable');
    const scope = fixture.context.extend({
      signal: controller.signal,
      agentDelivery: {
        validateFile(_path: string, _ref: string, signal: AbortSignal) {
          assert.equal(signal, controller.signal);
          if (cancellation) {
            controller.abort(error);
            throw new OperationRejectedError('The file is invalid');
          }
          throw error;
        },
      },
    });
    let runs = 0;
    await assert.rejects(
      fixture.execute(
        {
          async execute() {
            runs++;
            return { text: 'Done.' };
          },
          async dispose() {},
        },
        request,
        scope,
      ),
      error,
    );
    assert.equal(runs, 1);
    const journal = await fixture.context.facts.read('agent-delivery', 'agent');
    assert.equal(journal.phase, 'returned');
    assert.equal(journal.nextRound, 0);
  });
}

test('a tool-only supplement needs only the original project and accepted tools', async (t) => {
  const fixture = await agentFixture(t);
  const request = {
    cwd: fixture.directory,
    message: 'Select and explain.',
    tools: [deliveryTool],
  };
  let runs = 0;
  const result = await fixture.execute(
    {
      async execute(raw, context): Promise<JsonObject> {
        const cwd = string(object(raw).cwd);
        if (++runs === 1) {
          await context.callAgentTool('submit_result', { value: 'choice' });
          await writeFile(
            join(cwd, 'candidate/input.txt'),
            'unrequested change',
          );
          await symlink(
            cwd,
            join(cwd, 'scratch-link'),
            process.platform === 'win32' ? 'junction' : 'dir',
          );
          return { text: '', sessionId: 'choice-session' };
        }
        assert.equal(object(raw).sessionId, 'choice-session');
        assert.equal(
          await readFile(join(cwd, 'candidate/input.txt'), 'utf8'),
          'original',
        );
        return { text: 'The recorded choice fits the rubric.' };
      },
      async dispose() {},
    },
    request,
    fixture.context.extend({
      agentDelivery: {
        missingDelivery: (calls, text) =>
          calls.length && text.trim() ? undefined : 'Explain the choice.',
      },
    }),
  );
  assert.equal(runs, 2);
  assert.deepEqual(result.toolCalls, [
    { name: 'submit_result', input: { value: 'choice' } },
  ]);
});

test('resume verifies the final corrected candidate without launching a fifth round', async (t) => {
  const { context, directory, execute } = await agentFixture(t);
  const request = {
    cwd: directory,
    message: 'Edit two candidates.',
    capture: ['candidate', 'second'],
  };
  const failure = new Error('Preflight storage is unavailable');
  let launches = 0,
    firstChecks = 0,
    secondChecks = 0;
  const operation: Operation = {
    async execute(input) {
      launches++;
      await writeFile(
        join(string(object(input).cwd), 'second/result'),
        launches === 4 ? 'fixed' : 'invalid',
      );
      return { text: 'Edited both candidates.' };
    },
    async dispose() {},
  };
  const scope = context.extend({
    agentDelivery: {
      async validateFile(path, ref) {
        if (path === 'candidate') {
          firstChecks++;
          return;
        }
        secondChecks++;
        const files = parseFileTree(
          await context.artifacts.readJson(ref),
        ).files;
        if (Buffer.from(files[0]!.base64, 'base64').toString() !== 'fixed')
          throw new OperationRejectedError('Invalid second candidate');
        if (secondChecks === 4) throw failure;
      },
    },
  });
  await assert.rejects(execute(operation, request, scope), failure);
  const receipt = await context.facts.read('agent-delivery', 'agent');
  assert.equal(receipt.phase, 'returned');
  // Once captured, validation and publication use the immutable files on disk.
  await rm(join(context.dataDirectory, 'agent-delivery'), {
    recursive: true,
    force: true,
  });
  const output = await execute(operation, request, scope);
  const manifest = object(
    await context.artifacts.readJson(string(output.snapshotRef)),
  );
  assert.ok(Array.isArray(manifest.items));
  assert.ok(
    manifest.items.every(
      (item) => typeof object(item).artifactRef === 'string',
    ),
  );
  assert.equal(launches, 4);
  assert.equal(firstChecks, 1);
  assert.equal(secondChecks, 5);
});

test('cancellation releases pending business tool validation and ignores its late result', async (t) => {
  const fixture = await agentFixture(t);
  const controller = new AbortController();
  const expired = new Error('Agent execution timed out');
  let validationSignal: AbortSignal | undefined;
  let accepted = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const validating = new Promise<void>((resolve) => {
    started = resolve;
  });
  const run = fixture.execute(
    {
      async execute(_input, context) {
        await context.callAgentTool!('submit_result', { value: 'late' });
        accepted = true;
        return { text: 'done' };
      },
      async dispose() {},
    },
    { cwd: fixture.directory, message: 'Submit.', tools: [deliveryTool] },
    fixture.context.extend({
      signal: controller.signal,
      agentDelivery: {
        async validateTool(_name, _input, _accepted, signal) {
          validationSignal = signal;
          started();
          await gate;
        },
      },
    }),
  );
  await validating;
  controller.abort(expired);
  let timedOut = false;
  const watchdog = setTimeout(() => {
    timedOut = true;
    release();
  }, 1500);
  try {
    await assert.rejects(run, (error) => error === expired);
    assert.equal(timedOut, false);
    assert.equal(validationSignal?.reason, expired);
    assert.equal(
      (await fixture.context.facts.read('agent-delivery', 'agent')).phase,
      'settled',
    );
  } finally {
    clearTimeout(watchdog);
    release();
  }
  assert.equal(accepted, false);
});

for (const delivery of ['skill', 'files'] as const) {
  for (const scenario of [
    'execution',
    'training-summary',
    'exhausted',
  ] as const) {
    const exhausted = scenario === 'exhausted';
    const evidenceView = exhausted ? 'execution' : scenario;
    test(
      delivery +
        (exhausted
          ? ' stops after three invalid JSON supplements'
          : ' validates JSON before publishing and respects ' + evidenceView),
      async (t) => {
        const { context } = await agentFixture(t);
        const parent = await context.artifacts.putJson({
          kind: 'file-tree',
          files: [{ path: 'source/main.py', base64: 'cGFzcw==', mode: 420 }],
        });
        const target = {
          schemaVersion: 'rsi.target/v1',
          id: 'single',
          entries: [
            {
              kind: 'directory',
              path: 'source',
              description: 'source',
              include: ['main.py'],
              changes: ['modify'],
            },
          ],
        };
        let calls = 0,
          validations = 0,
          commits = 0;
        const services = context.extend({
          readCandidate: async (ref) => ({
            ref,
            artifactRef: parent,
            parentRef: null,
            experimentId: context.experimentId,
          }),
          applicationMetadata: async () => ({ target }),
          readEvidence: async (refs, opts): Promise<JsonObject> => {
            assert.deepEqual(refs, ['measurement']);
            assert.equal(opts?.view, evidenceView);
            return evidenceView === 'execution'
              ? { preview: 'public trace' }
              : { feedback: 'check inputs', score: 0.625 };
          },
          readMeasurement: async () => {
            throw new Error('unexpected direct metric lookup');
          },
          async invokeAgent(_ref, request, deliveryOptions) {
            assert.ok(deliveryOptions);
            assert.equal(
              request.message.includes('0.625'),
              evidenceView === 'training-summary',
            );
            assert.ok(
              request.message.includes(
                evidenceView === 'execution' ? 'public trace' : 'check inputs',
              ),
            );
            const result = await deliverAgentTask(
              {
                async execute(raw) {
                  calls++;
                  if (calls > 1)
                    assert.match(
                      string(object(raw).message),
                      /Delivery supplement/,
                    );
                  return {
                    text:
                      exhausted || calls === 1
                        ? 'broken'
                        : JSON.stringify(
                            delivery === 'skill'
                              ? {
                                  name: 'check',
                                  description: 'test',
                                  body: 'check ' + calls,
                                }
                              : {
                                  content: 'print(' + calls + ')',
                                  description: 'edit',
                                },
                          ),
                  };
                },
              },
              request,
              context.extend({ agentDelivery: deliveryOptions }),
            );
            return { text: string(result.text) };
          },
          workspaces: {
            async create() {
              return {
                ref: 'ws',
                directory: context.directory,
                parentCandidateRef: 'base',
              };
            },
            async release() {},
            async read() {
              throw new Error('unexpected workspace read');
            },
          },
          async application(input): Promise<JsonObject> {
            if (input.action === 'validate') {
              if (++validations === 1)
                throw new OperationRejectedError('Outside scope');
              return { action: 'validate' };
            }
            assert.equal(input.action, 'commit');
            commits++;
            return {
              action: 'commit',
              status: 'created',
              candidateRef: 'winner',
              diffRef: 'diff',
            };
          },
        });
        const proposer = await createProposerAgent(
          { delivery, evidenceView, prompt: 'src/policies/greedy/skill.md' },
          services,
        );
        const run = async () =>
          proposer.execute(
            { parent: 'base', goal: 'improve', evidenceRefs: ['measurement'] },
            services,
          );
        if (exhausted) {
          await assert.rejects(run(), /incomplete after 3 supplements/);
          assert.deepEqual([calls, validations, commits], [4, 0, 0]);
          return;
        }
        const result = await run();
        assert.equal(result.status, 'created');
        assert.deepEqual([calls, validations, commits], [3, 2, 1]);
      },
    );
  }
}

test('proposal delivery confines filenames and validates Markdown size', () => {
  const value = {
    name: 'check-count',
    description: 'Check: count',
    body: 'Count again.',
  };
  assert.equal(
    parseProposal(JSON.stringify(value)).path,
    'skills/check-count/SKILL.md',
  );
  for (const override of [
    { name: '../auth' },
    { body: '  ' },
    { path: 'ignored' },
    { body: '12345'.repeat(15000) },
  ]) {
    assert.throws(() =>
      parseProposal(JSON.stringify({ ...value, ...override })),
    );
  }
});
