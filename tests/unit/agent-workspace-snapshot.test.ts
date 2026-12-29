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

import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  agentContract,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';

for (const status of ['running', 'unknown'] as const) {
  test(`resume handles ${status} Agent receipts without delivery journals`, async (t) => {
    let runs = 0;
    const agent: OperationDefinition = {
      id: 'test.pre-launch-agent',
      contract: agentContract,
      configSchema: { type: 'object' },
      async create() {
        return {
          async execute() {
            runs++;
            return { text: 'Done.' };
          },
          async dispose() {},
        };
      },
    };
    const fixture = await managerFixture(
      async (ctx) => {
        const cwd = await prepareAgentProject(ctx, 'work', {}, [], []);
        return ctx.invokeAgent('agent', { message: 'Run.', cwd });
      },
      {
        plugins: [agent],
        bindings: { agent: { plugin: agent.id, config: {} } },
      },
    );
    t.after(() => fixture.dispose());
    const { manager } = fixture;
    const write = manager
      .records('test')
      .commitAttempt!.bind(manager.records('test'));
    let interrupted = false;
    manager.records('test').commitAttempt = async (value, change) => {
      if (
        !interrupted &&
        value.bindingId === 'agent' &&
        change.type === 'attempt.started'
      ) {
        interrupted = true;
        await write({ ...value, status }, change);
        throw new Error('Interrupted before Agent admission');
      }
      await write(value, change);
    };

    await assert.rejects(fixture.run(), /Interrupted before Agent admission/);
    assert.equal(runs, 0);
    const prior = (await manager.facts.list('calls')).find(
      (call) => call.bindingId === 'agent',
    )!;
    assert.equal(prior.status, status);
    await assert.rejects(
      manager.facts.read('agent-delivery', string(prior.agentDeliveryKey)),
      { code: 'ENOENT' },
    );
    const resume = manager.run(join(manager.rootDirectory, 'recipe.yaml'), {
      id: 'test',
      resume: true,
    });
    if (status === 'unknown') {
      await assert.rejects(resume, /unconfirmed execution outcome/);
      assert.equal(runs, 0);
      return;
    }
    assert.equal((await resume).status, 'succeeded');
    assert.equal(runs, 1);
    assert.equal(object((await manager.get('test')).usage).operations, 5);
    const receipt = await manager.facts.read('calls', string(prior.callId));
    assert.equal(receipt.status, 'succeeded');
  });
}

for (const outcome of ['unknown', 'succeeded'] as const) {
  test(`resume compares changes to Agent admission with the prior ${outcome} call`, async (t) => {
    const submitted: string[] = [];
    const firstMessage = 'Run. First admission.';
    const secondMessage = 'Run. Second admission.';
    let admittedMessage = firstMessage;
    let projectPrompt = 'work';
    let finish = false;
    const agent: OperationDefinition = {
      id: 'test.rewritten-agent',
      contract: agentContract,
      configSchema: { type: 'object' },
      async create() {
        return {
          async execute(input) {
            const message = string(object(input).message);
            submitted.push(message);
            if (outcome === 'unknown')
              throw Object.assign(new Error('Agent cleanup was unconfirmed'), {
                status: 'unknown',
              });
            return { text: message };
          },
          async dispose() {},
        };
      },
    };
    const fixture = await managerFixture(
      async (ctx) => {
        const cwd = await prepareAgentProject(ctx, projectPrompt, {}, [], []);
        ctx.event.on('rsi/before-agent-invoke', async (_event, next) => {
          const decision = await next();
          if (decision.kind === 'proceed')
            decision.input.message = admittedMessage;
          return decision;
        });
        const output = await ctx.invokeAgent('agent', { message: 'Run.', cwd });
        if (!finish) throw new Error('Interrupted after Agent success');
        return output;
      },
      {
        plugins: [agent],
        bindings: { agent: { plugin: agent.id, config: {} } },
      },
    );
    t.after(() => fixture.dispose());
    const { manager } = fixture;
    await assert.rejects(
      fixture.run(),
      outcome === 'unknown'
        ? /cleanup was unconfirmed/
        : /Interrupted after Agent success/,
    );
    const prior = (await manager.facts.list('calls')).find(
      (call) => call.bindingId === 'agent',
    )!;
    assert.equal(prior.status, outcome);
    assert.match(string(prior.path), /^agent\/[a-f0-9]{64}\/1$/);
    const resume = () =>
      manager.run(join(manager.rootDirectory, 'recipe.yaml'), {
        id: 'test',
        resume: true,
      });
    if (outcome === 'unknown') {
      admittedMessage = secondMessage;
      await assert.rejects(
        resume(),
        /outcome remains unconfirmed|unconfirmed outcome/,
      );
      projectPrompt = 'Revised business prompt';
      await assert.rejects(
        resume(),
        /outcome remains unconfirmed|unconfirmed outcome/,
      );
      assert.deepEqual(submitted, [firstMessage]);
    } else {
      // A fully delivered Agent call is a completed sample. A resumed parent
      // explicitly asking again starts a distinct operation.
      const messages = [
        firstMessage,
        secondMessage,
        firstMessage,
        secondMessage,
      ];
      for (const [index, message] of messages.entries()) {
        admittedMessage = message;
        finish = index === messages.length - 1;
        if (finish) assert.equal((await resume()).status, 'succeeded');
        else await assert.rejects(resume(), /Interrupted after Agent success/);
      }
      const calls = (await manager.facts.list('calls')).filter(
        (row) => row.bindingId === 'agent',
      );
      assert.equal(new Set(calls.map((row) => row.agentDeliveryKey)).size, 5);
      assert.equal(new Set(calls.map((row) => row.parentCallId)).size, 5);
      assert.deepEqual(submitted, [firstMessage, ...messages]);
      assert.equal(object((await manager.get('test')).usage).operations, 11);
    }
  });
}

test('a direct Agent step recovers a sealed delivery after spending the last operation', async (t) => {
  let launches = 0;
  const agent: OperationDefinition = {
    id: 'test.sealed-agent',
    contract: agentContract,
    configSchema: {},
    async create() {
      return {
        async execute(_input, context) {
          launches++;
          context.event.emit('rsi/agent-observation', {
            runId: 'main',
            event: { type: 'task.submitted', text: 'Recorded instruction' },
          });
          context.event.emit('rsi/agent-observation', {
            runId: 'main',
            event: {
              type: 'message.completed',
              messageId: 'reply',
              role: 'assistant',
              text: 'answer'.repeat(2000),
            },
          });
          return { text: 'Original delivery' };
        },
        async dispose() {},
      };
    },
  };
  const fixture = await managerFixture(
    async (ctx) => ({
      cwd: await prepareAgentProject(
        ctx.extend({ directory: join(dirname(ctx.directory), 'root') }),
        'Run the task.',
        {},
        [],
        [],
      ),
    }),
    {
      budget: { operations: 3 },
      plugins: [agent],
      bindings: { agent: { plugin: agent.id, config: {} } },
      policy: {
        body: `
          if(!ctx.state.cwd){
            ctx.state.cwd=(await ctx.invoke("driver",{})).cwd;
            await ctx.checkpoint("prepared");
          }
          return ctx.step("deliver",()=>ctx.invoke("agent",{cwd:ctx.state.cwd,message:"Run."}));`,
      },
    },
  );
  t.after(fixture.dispose);
  const { manager } = fixture;
  const write = manager
    .records('test')
    .commitAttempt!.bind(manager.records('test'));
  let interrupted = false;
  manager.records('test').commitAttempt = async (value, change) => {
    if (
      !interrupted &&
      value.bindingId === 'agent' &&
      change.type === 'attempt.finished' &&
      change.patch.status === 'succeeded'
    ) {
      interrupted = true;
      throw new Error('lost success receipt');
    }
    return write(value, change);
  };
  await assert.rejects(fixture.run(), /lost success receipt/);
  const prior = (await manager.facts.list('calls')).find(
    (call) => call.bindingId === 'agent',
  )!;
  const key = string(prior.agentDeliveryKey);
  const journal = await manager.facts.read('agent-delivery', key);
  await manager.facts.write('agent-delivery', key, {
    ...journal,
    traceAttemptId: 'different-operation',
  });
  await assert.rejects(
    manager.run(join(manager.rootDirectory, 'recipe.yaml'), {
      id: 'test',
      resume: true,
    }),
    /does not match its original operation/,
  );
  assert.equal(launches, 1);
  await manager.facts.write('agent-delivery', key, journal);
  const resumed = await manager.run(
    join(manager.rootDirectory, 'recipe.yaml'),
    { id: 'test', resume: true },
  );
  assert.deepEqual(resumed.output, { text: 'Original delivery' });
  assert.equal(object(resumed.usage).operations, 3);
  assert.equal(launches, 1);
  const callId = string(prior.callId);
  const receipt = await manager.facts.read('calls', callId);
  assert.equal(receipt.status, 'succeeded');
  const queries = manager.observations;
  const retry = string(receipt.recoveredFrom);
  const trace = await queries.callTrace('test', callId);
  assert.equal(trace.total, 2);
  assert.deepEqual(
    await queries.callTrace('test', callId, 0, 50, retry),
    trace,
  );
  assert.equal(
    (await queries.callInstructions('test', callId, 'main', retry))
      .submittedTask?.text,
    'Recorded instruction',
  );
  const payload = await queries.agentPayload(
    'test',
    callId,
    string(trace.items[1]!.payloadRef),
    retry,
  );
  let content = '';
  for await (const chunk of payload.setEncoding('utf8')) content += chunk;
  assert.equal(object(JSON.parse(content)).text, 'answer'.repeat(2000));
  assert.deepEqual(
    await manager.facts.read('call-attempts', string(receipt.recoveredFrom)),
    prior,
  );
});

test('a saved edit survives interruption before the Agent success receipt', async () => {
  let runs = 0;
  const agent: OperationDefinition = {
    id: 'test.snapshot-agent',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(input, context) {
          runs++;
          const cwd = string(object(input).cwd);
          await writeFile(join(cwd, 'candidate', 'source.txt'), 'after');
          await mkdir(join(cwd, 'candidate', 'node_modules'));
          await writeFile(
            join(cwd, 'candidate', 'node_modules', 'cache.txt'),
            'excluded',
          );
          assert.equal(context.agentProject, cwd);
          return { text: 'Modified source.' };
        },
        async dispose() {},
      };
    },
  };
  const fixture = await managerFixture(
    async (ctx) => {
      const cwd = await prepareAgentProject(
        ctx,
        'edit',
        { 'candidate/source.txt': 'before' },
        [],
        [],
      );
      const scoped = ctx.extend({
        scope: { id: 'edit', signal: ctx.signal, limits: {} },
      });
      return scoped.invokeAgent('agent', {
        message: 'Edit the candidate.',
        cwd,
        capture: ['candidate'],
      });
    },
    { plugins: [agent], bindings: { agent: { plugin: agent.id, config: {} } } },
  );
  const write = fixture.manager
    .records('test')
    .commitAttempt!.bind(fixture.manager.records('test'));
  let interrupted = false;
  fixture.manager.records('test').commitAttempt = async (value, change) => {
    if (
      !interrupted &&
      value.bindingId === 'agent' &&
      change.type === 'attempt.finished' &&
      change.patch.status === 'succeeded'
    ) {
      interrupted = true;
      throw new Error('lost success receipt');
    }
    return write(value, change);
  };
  try {
    await assert.rejects(fixture.run(), /lost success receipt/);
    assert.equal(runs, 1);
    const resume = () =>
      fixture.manager.run(join(fixture.manager.rootDirectory, 'recipe.yaml'), {
        id: 'test',
        resume: true,
      });
    const [journal] = await fixture.manager.facts.list('agent-delivery');
    const items = object(journal?.snapshot).items;
    assert.ok(Array.isArray(items));
    const capturedRef = string(object(items[0]).artifactRef);
    const artifacts = fixture.manager.artifactsFor('test');
    const read = artifacts.readJson.bind(artifacts);
    artifacts.readJson = async (ref, maxBytes) => {
      if (ref === capturedRef)
        throw new Error('Captured file tree unavailable');
      return read(ref, maxBytes);
    };
    await assert.rejects(resume(), /Captured file tree unavailable/);
    const failed = (await fixture.manager.facts.list('calls')).find(
      (call) => call.bindingId === 'agent',
    )!;
    assert.equal(failed.status, 'failed');
    assert.match(string(failed.error), /Captured file tree unavailable/);
    artifacts.readJson = read;
    const resumed = await resume();
    assert.equal(resumed.status, 'succeeded');
    assert.equal(runs, 1);
    const budget = await fixture.manager.facts.read('budgets', 'test');
    assert.equal(budget.operations, 5);
    assert.deepEqual(budget.scopes, { edit: { operations: 1 } });
    const call = (await fixture.manager.facts.list('calls')).find(
      (call) => call.bindingId === 'agent' && call.status === 'succeeded',
    )!;
    const manifest = object(
      await fixture.manager
        .artifactsFor('test')
        .readJson(string(object(call.output).snapshotRef)),
    );
    assert.equal(manifest.text, 'Modified source.');
    assert.ok(Array.isArray(manifest.items));
    const fileTree = object(
      await fixture.manager
        .artifactsFor('test')
        .readJson(string(object(manifest.items[0]).artifactRef)),
    );
    assert.ok(Array.isArray(fileTree.files));
    assert.deepEqual(
      fileTree.files.map((file) => [
        object(file).path,
        Buffer.from(string(object(file).base64), 'base64').toString(),
      ]),
      [['source.txt', 'after']],
    );
  } finally {
    await fixture.dispose();
  }
});

test('a missing capture directory is rejected without losing another candidate', async () => {
  const agent: OperationDefinition = {
    id: 'test.partial-editor',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(input) {
          const cwd = string(object(input).cwd);
          await rm(join(cwd, 'candidates', '01'), { recursive: true });
          await writeFile(join(cwd, 'candidates', '02', 'source.txt'), 'after');
          await writeFile(
            join(cwd, 'notes'),
            'A file where the optional notes directory belongs',
          );
          return { text: 'Second candidate completed.' };
        },
        async dispose() {},
      };
    },
  };
  const fixture = await managerFixture(
    async (ctx) => {
      const cwd = await prepareAgentProject(ctx, 'edit', {}, [], []);
      return ctx.invokeAgent('agent', {
        message: 'Edit the candidates.',
        cwd,
        capture: ['candidates/01', 'candidates/02'],
      });
    },
    { plugins: [agent], bindings: { agent: { plugin: agent.id, config: {} } } },
  );
  try {
    await fixture.run();
    const call = (await fixture.manager.facts.list('calls')).find(
      (call) => call.bindingId === 'agent',
    )!;
    const manifest = object(
      await fixture.manager
        .artifactsFor('test')
        .readJson(string(object(call.output).snapshotRef)),
    );
    assert.ok(Array.isArray(manifest.items));
    assert.match(
      string(object(manifest.items[0]).error),
      /candidate.*candidates\/01/i,
    );
    assert.equal(object(manifest.items[1]).reason, '');
    assert.equal(typeof object(manifest.items[1]).artifactRef, 'string');
  } finally {
    await fixture.dispose();
  }
});

test('Manager resumes a returned candidate at preflight after a local failure', async (t) => {
  let launches = 0,
    checks = 0;
  const agent: OperationDefinition = {
    id: 'test.returned-edit',
    contract: agentContract,
    configSchema: {},
    async create() {
      return {
        async execute(input) {
          launches++;
          await writeFile(
            join(string(object(input).cwd), 'candidate/file'),
            'ready',
          );
          return { text: 'Ready.' };
        },
        async dispose() {},
      };
    },
  };
  const f = await managerFixture(
    async (ctx) => {
      const cwd = await prepareAgentProject(ctx, 'Edit candidate', {}, [], [], {
        candidate: null,
      });
      return ctx.invokeAgent(
        'agent',
        { cwd, message: 'Edit', capture: ['candidate'] },
        {
          async validateFile() {
            if (++checks === 1)
              throw new Error('Application temporarily offline');
          },
        },
      );
    },
    { plugins: [agent], bindings: { agent: { plugin: agent.id, config: {} } } },
  );
  t.after(f.dispose);
  await assert.rejects(f.run(), /Application temporarily offline/);
  const resumed = await f.manager.run(
    join(f.manager.rootDirectory, 'recipe.yaml'),
    { id: 'test', resume: true },
  );
  assert.equal(resumed.status, 'succeeded');
  assert.equal(launches, 1);
  assert.equal(checks, 2);
});
