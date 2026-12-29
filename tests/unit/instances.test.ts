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

import { ExperimentRecords } from '../../src/runtime/storage/experiment-records.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  type Binding,
  type EventPipeline,
  type JsonObject,
  RuntimeContext,
  agentContract,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { defineContract } from '../../src/contracts/index.js';
import { createStrategyView } from '../../src/runtime/manager/strategy-facts.js';
import { createCallExecutor } from '../../src/runtime/manager/calls.js';
import { readRetryCalls } from '../../src/runtime/manager/retry.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { Instances } from '../../src/runtime/manager/instances.js';
import type { PluginContext } from '../../src/contracts/operation.js';
import { registerStrategyPlugin } from '../../src/runtime/registry/strategy-plugin.js';
import { digest, object } from '../../src/shared/json.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { ManagedEvents } from '../../src/runtime/services/events.js';
import {
  FileArtifacts,
  FileFacts,
  FileWorkspaces,
} from '../../src/runtime/storage/index.js';

declare module '@deepseek-ai/cordis' {
  interface Events {
    'test/instance-notification'(): void;
  }
}

const contract = defineContract({
  id: 'contract.instance-test',
  input_schema: { type: 'object' },
  output_schema: { type: 'object' },
});

test('prepared Agent retries preserve distinct Policy paths', async (t) => {
  let executions = 0;
  const definition: OperationDefinition = {
    id: 'test.prepared-agent',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute() {
          if (++executions === 2) throw new Error('second step failed');
          return { text: String(executions) };
        },
        async dispose() {},
      };
    },
  };
  const f = await fixture(t, definition);
  const root = f.context('_root', 'root');
  const artifacts = root.artifacts;
  const project = await prepareAgentProject(
    root.extend({ artifacts }),
    'Read input',
    {},
    [],
    [],
  );
  const input = {
    message: 'test',
    cwd: project,
  };
  const setup = (retryCalls?: ReadonlyMap<string, JsonObject>) =>
    createCallExecutor({
      records: new ExperimentRecords(root.experimentId, f.facts),
      registry: f.registry,
      retryCalls,
      retryRef: retryCalls ? 'retry-test' : undefined,
      context: f.context,
      binding: () => ({ plugin: definition.id, config: {} }),
      operation: (id, binding) => f.instances.acquire(id, binding),
      admit: (_ctx, publish) => publish(),
      diagnose: () => {},
      onFailure: () => {},
    });
  const first = setup();
  assert.deepEqual(await first.invoke('agent', input, root, 'steps/one'), {
    text: '1',
  });
  await assert.rejects(
    first.invoke('agent', input, root, 'steps/two'),
    /second step failed/,
  );
  const next = setup(await readRetryCalls(f.facts, root.experimentId));
  assert.deepEqual(
    await next.invoke(
      'agent',
      { ...input, message: 'fixed' },
      root,
      'steps/two',
    ),
    {
      text: '3',
    },
  );
  const restored = await readRetryCalls(f.facts, root.experimentId);
  assert.equal(restored.get('steps/two')?.status, 'succeeded');
});

test('prepared Agent active deduplication validates project ownership', async (t) => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const definition: OperationDefinition = {
    id: 'test.prepared-agent',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute() {
          started();
          await gate;
          return { text: 'done' };
        },
        async dispose() {},
      };
    },
  };
  const f = await fixture(t, definition);
  const root = f.context('_root', 'root');
  const artifacts = root.artifacts;
  const project = await prepareAgentProject(
    root.extend({ artifacts }),
    'Read input',
    {},
    [],
    [],
  );
  const input = {
    message: 'test',
    cwd: project,
  };
  const calls = createCallExecutor({
    records: new ExperimentRecords(root.experimentId, f.facts),
    registry: f.registry,
    context: f.context,
    binding: () => ({ plugin: definition.id, config: {} }),
    operation: (id, binding) => f.instances.acquire(id, binding),
    admit: (_ctx, publish) => publish(),
    diagnose: () => {},
    onFailure: () => {},
  });
  const authorized = calls.invoke('agent', input, root, 'steps/work');
  try {
    await ready;
    const invalid = calls.invoke(
      'agent',
      {
        ...input,
        cwd: join(
          root.directory,
          'outside',
          basename(dirname(project)),
          'project',
        ),
      },
      root,
      'steps/work',
    );
    release();
    await assert.rejects(invalid, /owned by this call/);
    await authorized;
  } finally {
    release();
    await authorized;
  }
});

async function fixture(t: TestContext, definition: OperationDefinition) {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-instances-'));
  const registry = new Registry();
  registry.registerOperation(definition);
  const context = (bindingId: string, callId: string): RuntimeContext =>
    new RuntimeContext().extend({
      artifacts,
      facts,
      experimentId: 'exp-instance',
      bindingId,
      callId,
      idempotencyKey: callId,
      dataDirectory: directory,
      directory: join(directory, callId),
      signal: new AbortController().signal,
      cleanup: new AbortController().signal,
    });
  const events = new ManagedEvents({
    context: (bindingId, listenerId, signal) =>
      context(bindingId, listenerId).extend({
        signal,
      }),
    diagnostic: () => {},
  });
  const artifacts = new FileArtifacts(join(directory, 'artifacts'));
  const facts = new FileFacts(join(directory, 'facts'));
  const unavailable = async (): Promise<never> => {
    throw new Error('Unexpected plugin service use');
  };
  const services: RuntimeContext = new RuntimeContext().extend({
    event: events.event,
    rootDirectory: directory,
    dataDirectory: directory,
    artifacts,
    facts,
    workspaces: new FileWorkspaces(join(directory, 'workspaces'), artifacts),
    readCandidate: unavailable,
    recordCandidate: unavailable,
    recordMeasurement: unavailable,
    readMeasurement: unavailable,
    application: unavailable,
    applicationMetadata: unavailable,
    invokeAgent: unavailable,
    readEvidence: unavailable,
    invoke: unavailable,
    charge: unavailable,
    withInstance: unavailable,
  });
  const instances = new Instances(registry, events, () => services);
  t.after(async () => {
    await instances.disposeAll();
    await events.dispose();
    await registry.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  return { instances, events, registry, facts, context };
}

test('a new resume attempt retries incomplete calls and preserves receipts and charges', async (t) => {
  for (const scenario of ['failed', 'unknown', 'cancelled', 'running']) {
    await t.test(scenario, async (t) => {
      let executions = 0;
      let charges = 0;
      let retryRef: string | undefined;
      const definition: OperationDefinition = {
        id: 'instance.reconciled',
        contract,
        configSchema: { type: 'object' },
        async create() {
          return {
            async execute() {
              if (++executions === 1) throw new Error('failed before effect');
              return { recovered: true };
            },
            async dispose() {},
          };
        },
      };
      const { instances, registry, facts, context } = await fixture(
        t,
        definition,
      );
      const binding = { plugin: definition.id, config: {} };
      const executor = () =>
        createCallExecutor({
          records: new ExperimentRecords('exp-instance', facts),
          registry,
          retryRef,
          context,
          binding: () => binding,
          operation: (id, active) => instances.acquire(id, active),
          admit: async (_ctx, publish) => {
            await publish();
            charges++;
          },
          diagnose: () => {},
          onFailure: () => {},
        });
      const invoke = () =>
        executor().invoke('worker', {}, context('_root', 'root'), 'recover');
      await assert.rejects(invoke(), /failed before effect/);
      const prior = (await facts.list('calls'))[0]!;
      const status = scenario;
      await facts.write('calls', String(prior.callId), { ...prior, status });
      await assert.rejects(invoke(), /requires a new resume attempt/);
      retryRef = 'retry-attempt';
      assert.deepEqual(await invoke(), { recovered: true });
      assert.deepEqual(await invoke(), { recovered: true });
      assert.equal(executions, 2);
      assert.equal(charges, 2);
      assert.deepEqual(await facts.list('call-attempts'), [
        { ...prior, status },
      ]);
      const current = await facts.read('calls', String(prior.callId));
      assert.equal(current.status, 'succeeded');
      assert.equal(typeof current.recoveredFrom, 'string');
    });
  }
});

test('failed creation revokes staged subscriptions and closes the factory context', async (t) => {
  let event!: EventPipeline;
  let deliveries = 0;
  let remove!: () => boolean;
  const definition: OperationDefinition = {
    id: 'instance.failed',
    contract,
    configSchema: { type: 'object' },
    async create(_config, ctx) {
      event = ctx.event;
      remove = event.on('test/instance-notification', () => {
        deliveries++;
      });
      event.emit('test/instance-notification');
      throw new Error('factory failed');
    },
  };
  const { instances, events } = await fixture(t, definition);
  await assert.rejects(
    instances.acquire('worker', { plugin: definition.id, config: {} }),
    /factory failed/,
  );
  events.event.emit('test/instance-notification');
  assert.equal(deliveries, 0);
  assert.equal(remove(), false);
  assert.throws(
    () => event.on('test/instance-notification', () => {}),
    /scope is closed/,
  );
});

test('shutdown during shared lazy creation disposes the late instance without activating subscriptions', async (t) => {
  let enter!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let creations = 0;
  let disposals = 0;
  let notifications = 0;
  const definition: OperationDefinition = {
    id: 'instance.pending',
    contract,
    configSchema: { type: 'object' },
    async create(_config, ctx) {
      creations++;
      ctx.event.on('test/instance-notification', () => {
        notifications++;
      });
      enter();
      await gate;
      return {
        async execute() {
          return {};
        },
        async dispose() {
          disposals++;
        },
      };
    },
  };
  const { instances, events } = await fixture(t, definition);
  t.after(() => release());
  const binding = { plugin: definition.id, config: {} };
  const first = instances.acquire('worker', binding);
  const second = instances.acquire('worker', binding);
  const results = Promise.all([
    assert.rejects(first, /admission is closed/),
    assert.rejects(second, /admission is closed/),
  ]);
  await entered;
  events.event.emit('test/instance-notification');
  events.stop();
  const cleanup = instances.disposeAll();
  assert.equal(disposals, 0);
  release();
  await results;
  await cleanup;
  assert.equal(creations, 1);
  assert.equal(disposals, 1);
  assert.equal(notifications, 0);
});

test('an acquire reserves the old instance before its first await during replacement', async (t) => {
  const disposed: number[] = [];
  const definition: OperationDefinition = {
    id: 'instance.versioned',
    contract,
    configSchema: { type: 'object' },
    async create(config) {
      const version = Number(config.version);
      return {
        execute: async () => ({ version }),
        dispose: async () => {
          disposed.push(version);
        },
      };
    },
  };
  const { instances, context } = await fixture(t, definition);
  const binding = { plugin: definition.id, config: { version: 1 } };
  const old = await instances.prepare('worker', binding);
  const replacement = await instances.prepare('worker', {
    ...binding,
    config: { version: 2 },
  });
  instances.activate('worker', old);
  const acquiring = instances.acquire('worker', binding);
  instances.activate('worker', replacement);
  const retirement = instances.dispose(old);
  await Promise.resolve();
  const disposedBeforeAcquisition = [...disposed];
  const lease = await acquiring;
  let originalResult;
  try {
    originalResult = await lease.operation.execute(
      {},
      context('worker', 'old'),
    );
  } finally {
    lease.release();
  }
  await retirement;
  assert.deepEqual(disposedBeforeAcquisition, []);
  assert.deepEqual(originalResult, { version: 1 });
  assert.deepEqual(disposed, [1]);
  const next = await instances.acquire('worker', binding);
  try {
    assert.deepEqual(
      await next.operation.execute({}, context('worker', 'new')),
      {
        version: 2,
      },
    );
  } finally {
    next.release();
  }
});

test('retirement retains an aborted listener until settlement and disposes its instance once', async (t) => {
  let releaseListener!: () => void;
  let releaseDisposal!: () => void;
  const listenerGate = new Promise<void>((resolve) => {
    releaseListener = resolve;
  });
  const disposalGate = new Promise<void>((resolve) => {
    releaseDisposal = resolve;
  });
  let listenerSignal: AbortSignal | undefined;
  let disposals = 0;
  const definition: OperationDefinition = {
    id: 'instance.listener',
    contract,
    configSchema: { type: 'object' },
    async create(_config, ctx) {
      ctx.event.on('test/instance-notification', (context) => {
        listenerSignal = context.signal;
        return listenerGate;
      });
      return {
        execute: async () => ({}),
        async dispose() {
          disposals++;
          await disposalGate;
        },
      };
    },
  };
  t.after(() => {
    releaseListener();
    releaseDisposal();
  });
  const { instances, events } = await fixture(t, definition);
  const instance = await instances.prepare('worker', {
    plugin: definition.id,
    config: {},
  });
  instances.activate('worker', instance);
  events.event.emit('test/instance-notification');
  const retirement = instances.dispose(instance);
  assert.equal(instances.dispose(instance), retirement);
  events.abort(instance.scope, new Error('cleanup deadline exceeded'));
  await Promise.resolve();
  assert.equal(listenerSignal?.aborted, true);
  assert.equal(disposals, 0);
  releaseListener();
  await events.idle(instance.scope);
  await Promise.resolve();
  assert.equal(disposals, 1);
  const all = instances.disposeAll();
  await Promise.resolve();
  assert.equal(disposals, 1);
  releaseDisposal();
  await Promise.all([retirement, all]);
  assert.equal(disposals, 1);
});

test('a call uses the revision and instance pinned before admission even if the binding switches', async (t) => {
  let entered!: () => void;
  let continueAdmission!: () => void;
  const admissionEntered = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const admissionGate = new Promise<void>((resolve) => {
    continueAdmission = resolve;
  });
  const disposed: number[] = [];
  const definition: OperationDefinition = {
    id: 'instance.call-versioned',
    contract,
    configSchema: { type: 'object' },
    async create(config, ctx) {
      const version = Number(config.version);
      ctx.event.on('rsi/before-call', async (event, next) => {
        if (event.path === 'first') {
          assert.equal(event.policyRevisionRef, 'revision-old');
          entered();
          await admissionGate;
        }
        return next();
      });
      return {
        execute: async () => ({ version }),
        dispose: async () => {
          disposed.push(version);
        },
      };
    },
  };
  t.after(() => continueAdmission());
  const { instances, registry, facts, context } = await fixture(t, definition);
  let binding: Binding = { plugin: definition.id, config: { version: 1 } };
  const original = await instances.prepare('worker', binding);
  const replacement = await instances.prepare('worker', {
    ...binding,
    config: { version: 2 },
  });
  instances.activate('worker', original);
  let revision = 'revision-old';
  const calls = createCallExecutor({
    records: new ExperimentRecords('exp-instance', facts),
    registry,
    policyRevision: () => revision,
    context,
    binding: () => binding,
    operation: (bindingId, activeBinding) =>
      instances.acquire(bindingId, activeBinding),
    admit: (_ctx, publish) => publish(),
    diagnose: () => {},
    onFailure: () => {},
  });
  const first = calls.invoke('worker', {}, context('_root', 'root'), 'first');
  await admissionEntered;
  binding = { plugin: definition.id, config: { version: 2 } };
  revision = 'revision-new';
  instances.activate('worker', replacement);
  const retirement = instances.dispose(original);
  assert.deepEqual(disposed, []);
  continueAdmission();
  assert.deepEqual(await first, { version: 1 });
  await retirement;
  assert.deepEqual(disposed, [1]);
  assert.deepEqual(
    await calls.invoke('worker', {}, context('_root', 'root'), 'second'),
    {
      version: 2,
    },
  );
  const receipts = await facts.list('calls');
  const firstReceipt = receipts.find((receipt) => receipt.path === 'first')!;
  const nextReceipt = receipts.find((receipt) => receipt.path === 'second')!;
  assert.equal(firstReceipt.policyRevisionRef, 'revision-old');
  assert.deepEqual(firstReceipt.output, { version: 1 });
  assert.equal(nextReceipt.policyRevisionRef, 'revision-new');
  assert.deepEqual(nextReceipt.output, { version: 2 });
});

test('a call selects its binding and revision after receipt recovery and before leasing the instance', async (t) => {
  let entered!: () => void;
  const reading = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  t.after(() => resume());
  const definition: OperationDefinition = {
    id: 'instance.receipt-versioned',
    contract,
    configSchema: { type: 'object' },
    async create(config) {
      return {
        execute: async () => ({ version: config.version! }),
        dispose: async () => {},
      };
    },
  };
  const { instances, registry, facts, context } = await fixture(t, definition);
  let binding: Binding = { plugin: definition.id, config: { version: 1 } };
  let revision = 'revision-old';
  const read = facts.read.bind(facts);
  let firstRead = true;
  facts.read = async (kind, id) => {
    if (kind === 'calls' && firstRead) {
      firstRead = false;
      entered();
      await paused;
    }
    return read(kind, id);
  };
  let leasedVersion;
  const calls = createCallExecutor({
    records: new ExperimentRecords('exp-instance', facts),
    registry,
    policyRevision: () => revision,
    context,
    binding: () => binding,
    operation: (bindingId, selected) => {
      leasedVersion = selected.config.version;
      return instances.acquire(bindingId, selected);
    },
    admit: (_ctx, publish) => publish(),
    diagnose: () => {},
    onFailure: () => {},
  });
  const result = calls.invoke('worker', {}, context('_root', 'root'), 'first');
  await reading;
  binding = { plugin: definition.id, config: { version: 2 } };
  const replacement = await instances.prepare('worker', binding);
  instances.activate('worker', replacement);
  revision = 'revision-new';
  resume();
  assert.deepEqual(await result, { version: 2 });
  assert.equal(leasedVersion, 2);
  assert.equal(
    (await facts.list('calls'))[0]?.policyRevisionRef,
    'revision-new',
  );
});

test('failed disposal does not block other instances and reconciliation never repeats dispose', async (t) => {
  const disposed: number[] = [];
  const definition: OperationDefinition = {
    id: 'instance.cleanup-failed',
    contract,
    configSchema: { type: 'object' },
    async create(config) {
      const version = Number(config.version);
      return {
        execute: async () => ({}),
        async dispose() {
          disposed.push(version);
          if (version === 1)
            throw new Error('external cleanup needs reconciliation');
        },
      };
    },
  };
  const { instances } = await fixture(t, definition);
  const failed = await instances.prepare('one', {
    plugin: definition.id,
    config: { version: 1 },
  });
  instances.activate('one', failed);
  instances.activate(
    'two',
    await instances.prepare('two', {
      plugin: definition.id,
      config: { version: 2 },
    }),
  );
  await assert.rejects(instances.disposeAll(), /Instance cleanup failed/);
  assert.deepEqual(disposed.sort(), [1, 2]);
  await assert.rejects(instances.disposeAll(), /Instance cleanup failed/);
  assert.deepEqual(disposed.sort(), [1, 2]);
  instances.reconcileFailures();
  await instances.disposeAll();
  assert.deepEqual(disposed.sort(), [1, 2]);
});

test('CallExecutor normalizes defaults on a clone before identity and reuses the normalized receipt', async (t) => {
  let executions = 0;
  const definition: OperationDefinition = {
    id: 'instance.defaults',
    contract: defineContract({
      id: 'contract.instance-defaults',
      input_schema: {
        type: 'object',
        properties: { enabled: { type: 'boolean', default: true } },
        required: ['enabled'],
      },
      output_schema: { type: 'object' },
    }),
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute(input) {
          executions++;
          return input;
        },
        async dispose() {},
      };
    },
  };
  const { instances, registry, facts, context } = await fixture(t, definition);
  const calls = createCallExecutor({
    records: new ExperimentRecords('exp-instance', facts),
    registry,
    context,
    binding: () => ({ plugin: definition.id, config: {} }),
    operation: (bindingId, binding) => instances.acquire(bindingId, binding),
    admit: (_ctx, publish) => publish(),
    diagnose: () => {},
    onFailure: () => {},
  });
  const input = Object.freeze({});
  assert.deepEqual(
    await calls.invoke('worker', input, context('_root', 'root'), 'new'),
    { enabled: true },
  );
  assert.deepEqual(input, {});
  assert.deepEqual(
    await calls.invoke(
      'worker',
      { enabled: true },
      context('_root', 'root'),
      'new',
    ),
    { enabled: true },
  );
  assert.equal(executions, 1);
});

test('CallExecutor validates cached outputs on an owned copy without repeating plugin effects', async (t) => {
  let executions = 0;
  const definition: OperationDefinition = {
    id: 'instance.cached-output',
    contract: defineContract({
      id: 'contract.cached-output',
      input_schema: { type: 'object' },
      output_schema: {
        type: 'object',
        properties: { value: { type: 'number', default: 7 } },
        required: ['value'],
      },
    }),
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute() {
          executions++;
          return { value: 1 };
        },
        async dispose() {},
      };
    },
  };
  const { instances, registry, facts, context } = await fixture(t, definition);
  const calls = createCallExecutor({
    records: new ExperimentRecords('exp-instance', facts),
    registry,
    context,
    binding: () => ({ plugin: definition.id, config: {} }),
    operation: (bindingId, binding) => instances.acquire(bindingId, binding),
    admit: (_ctx, publish) => publish(),
    diagnose: () => {},
    onFailure: () => {},
  });
  const receiptId = (path: string): string =>
    'call-' +
    digest({
      experiment: 'exp-instance',
      bindingId: 'worker',
      path,
      input: {},
    }).slice(0, 32);
  await facts.write('calls', receiptId('defaults'), {
    status: 'succeeded',
    output: {},
  });
  assert.deepEqual(
    await calls.invoke('worker', {}, context('_root', 'root'), 'defaults'),
    { value: 7 },
  );
  assert.deepEqual(
    (await facts.read('calls', receiptId('defaults'))).output,
    {},
  );
  await facts.write('calls', receiptId('invalid'), {
    status: 'succeeded',
    output: { value: 'corrupt' },
  });
  await assert.rejects(
    calls.invoke('worker', {}, context('_root', 'root'), 'invalid'),
    /worker output/,
  );
  await facts.write('calls', receiptId('missing'), { status: 'succeeded' });
  await assert.rejects(
    calls.invoke('worker', {}, context('_root', 'root'), 'missing'),
    /JSON/,
  );
  assert.equal(executions, 0);
});

test('CallExecutor deduplicates active calls, drains their settlement and closes admission', async (t) => {
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  t.after(() => release());
  let executions = 0;
  const definition: OperationDefinition = {
    id: 'instance.drain',
    contract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute() {
          executions++;
          entered();
          await gate;
          return { completed: true };
        },
        async dispose() {},
      };
    },
  };
  const { instances, registry, facts, context } = await fixture(t, definition);
  const calls = createCallExecutor({
    records: new ExperimentRecords('exp-instance', facts),
    registry,
    context,
    binding: () => ({ plugin: definition.id, config: {} }),
    operation: (bindingId, binding) => instances.acquire(bindingId, binding),
    admit: (_ctx, publish) => publish(),
    diagnose: () => {},
    onFailure: () => {},
  });
  const first = calls.invoke('worker', {}, context('_root', 'root'), 'same');
  const duplicate = calls.invoke(
    'worker',
    {},
    context('_root', 'root'),
    'same',
  );
  await started;
  assert.equal(calls.pending, 1);
  let drained = false;
  const draining = calls.idle().then(() => {
    drained = true;
  });
  await Promise.resolve();
  assert.equal(drained, false);
  calls.close();
  await assert.rejects(
    calls.invoke('worker', {}, context('_root', 'root'), 'later'),
    /no longer accepts/,
  );
  release();
  assert.deepEqual(await first, { completed: true });
  assert.deepEqual(await duplicate, { completed: true });
  await draining;
  assert.equal(calls.pending, 0);
  assert.equal(executions, 1);
  assert.equal((await facts.list('calls')).length, 1);
});

test('Strategy calls sample independently, including equal nested inputs, while initialization is stable', async (t) => {
  let executions = 0;
  const definition: OperationDefinition = {
    id: 'instance.samples',
    contract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute() {
          return { sample: ++executions };
        },
        async dispose() {},
      };
    },
  };
  const { instances, registry, facts, context } = await fixture(t, definition);
  const executor = createCallExecutor({
    strategy: {
      state: () => ({}),
      sessionAttempt: () => 'try-3',
      stepPath: () => ['search', 'sample'],
    },
    sessionId: () => 'session-1',
    policyRevision: () => 'revision-current',
    records: new ExperimentRecords('exp-instance', facts),
    registry,
    context,
    binding: () => ({ plugin: definition.id, config: {} }),
    operation: (name, binding) => instances.acquire(name, binding),
    admit: (_ctx, publish) => publish(),
    diagnose: () => {},
    onFailure: () => {},
  });
  const root = context('_root', 'root');
  const run = () => executor.invoke('worker', {}, root, 'steps/repeated');
  const first = await run();
  assert.notDeepEqual(await run(), first);
  const nested = context('parent', 'parent-call');
  const [a, b] = await Promise.all([
    executor.invoke('worker', {}, nested),
    executor.invoke('worker', {}, nested),
  ]);
  assert.notDeepEqual(a, b);
  const samples = await facts.list('calls');
  assert.equal(samples.length, 4);
  for (const sample of samples) {
    assert.equal(sample.policyRevisionRef, 'revision-current');
    assert.equal(sample.revisionDelivered, true);
    assert.equal('revisionRef' in sample, false);
    assert.equal(sample.sessionId, 'session-1');
    assert.equal(sample.sessionAttemptId, 'try-3');
    assert.deepEqual(sample.stepPath, ['search', 'sample']);
  }
  const init = () => executor.invoke('worker', {}, root, 'initialize');
  assert.deepEqual(await init(), await init());
  const retry = await readRetryCalls(facts, root.experimentId);
  assert.deepEqual([...retry.keys()], ['initialize']);
  const child = samples.find((item) => item.parentCallId === 'parent-call')!;
  for (const status of ['running', 'unknown']) {
    await facts.write('calls', String(child.callId), { ...child, status });
    await assert.rejects(
      readRetryCalls(facts, root.experimentId),
      /unconfirmed outcome/,
    );
  }
  await facts.write('calls', String(child.callId), child);
  assert.deepEqual(
    [...(await readRetryCalls(facts, root.experimentId)).keys()],
    ['initialize'],
  );
});

test('directory plugins retain native values and isolate mutable state per binding', async (t) => {
  const { executor, context, facts, states, failures } = await strategyFixture(
    t,
    {
      execute(input: Map<string, string>, ctx: PluginContext) {
        ctx.state.visits = Number(ctx.state.visits ?? 0) + 1;
        return {
          input,
          workspace: ctx.workspace,
          shared: ctx.sharedWorkspace,
          visits: ctx.state.visits,
        };
      },
      observe({ output }: { output: { visits: number } }) {
        return { visits: output.visits, apiKey: 'hidden' };
      },
    },
  );
  const payload = new Map([['test', 'ok']]);
  const run = (binding: string) =>
    executor.invokeNative(binding, payload, context);
  const first = await run('first');
  const second = await run('second');
  assert(
    first &&
      typeof first === 'object' &&
      'input' in first &&
      'workspace' in first &&
      'shared' in first,
  );
  assert(
    second &&
      typeof second === 'object' &&
      'workspace' in second &&
      'shared' in second,
  );
  assert.equal(first.input, payload);
  assert.notEqual(first.workspace, second.workspace);
  assert.equal(first.shared, second.shared);
  await run('first');
  assert.deepEqual(states, { first: { visits: 2 }, second: { visits: 1 } });
  const rows = await facts.list('calls');
  assert.equal(rows.length, 3);
  assert(
    rows.every(
      (call) =>
        call.status === 'succeeded' && object(call.input).omitted === true,
    ),
  );
  assert(rows.some((call) => object(call.output).visits === 2));
  assert(!JSON.stringify(rows).includes('hidden'));
  assert.equal(failures.length, 0);
});

test('a failed observation never reexecutes the plugin or leaks native output', async (t) => {
  let attempts = 0;
  const { executor, context, facts, failures } = await strategyFixture(t, {
    execute() {
      attempts++;
      return new Map([['key', 'private']]);
    },
    observe() {
      throw new Error('bad view');
    },
  });
  assert.deepEqual(
    await executor.invokeNative('first', {}, context),
    new Map([['key', 'private']]),
  );
  const [receipt] = await facts.list('calls');
  assert.equal(receipt.status, 'succeeded');
  assert.equal(object(receipt.output).omitted, true);
  assert.equal(attempts, 1);
  assert.equal(failures.length, 0);
});

test('managed plugin calls detect circular waits and allow cancellation of a queued invocation', async (t) => {
  let release!: () => void, notify!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    notify = resolve;
  });
  const { executor, context, failures } = await strategyFixture(t, {
    concurrency: 1,
    inject: ['first'],
    async execute(input: JsonObject, ctx: PluginContext) {
      if (input.wait) {
        notify();
        await gate;
      }
      if (input.loop) return ctx.services.first.invoke({});
      return { done: true };
    },
  });
  t.after(() => release());
  await assert.rejects(
    executor.invokeNative('first', { loop: true }, context),
    /Circular wait/,
  );
  const running = executor.invokeNative('first', { wait: true }, context);
  await entered;
  const controller = new AbortController();
  const queued = executor.invokeNative('first', {}, context, undefined, {
    signal: controller.signal,
  });
  controller.abort(new Error('sample cancelled'));
  await assert.rejects(queued, /sample cancelled/);
  release();
  assert.deepEqual(await running, { done: true });
  assert.equal(failures.length, 0);
});

test(
  'reentrant calls sharing a full binding reject only the call closing the cycle',
  { timeout: 5000 },
  async (t) => {
    let entered = 0;
    let unblock!: () => void;
    const ready = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const { executor, context, failures } = await strategyFixture(t, {
      concurrency: 2,
      async execute(input: JsonObject, ctx: PluginContext) {
        if (!input.outer) return { done: true };
        if (++entered === 2) unblock();
        await ready;
        return ctx.invoke('first', {});
      },
    });
    const run = () =>
      executor.invokeNative('first', { outer: true }, context, undefined, {
        signal: t.signal,
      });
    const results = await Promise.allSettled([run(), run()]);
    assert.deepEqual(
      results.filter((r) => r.status === 'fulfilled'),
      [{ status: 'fulfilled', value: { done: true } }],
    );
    assert.match(
      String(results.find((r) => r.status === 'rejected')?.reason),
      /Circular wait for binding first \(concurrency 2\)/,
    );
    assert.deepEqual(await executor.invokeNative('first', {}, context), {
      done: true,
    });
    assert.equal(failures.length, 0);
  },
);

test('omitting a native input never exposes a held-out result through observe', async (t) => {
  const dataset = { trainTaskIds: ['train'], testTaskIds: ['hidden'] };
  const { executor, context, facts } = await strategyFixture(
    t,
    {
      execute() {
        return 12;
      },
      observe() {
        return { score: 12 };
      },
    },
    dataset,
  );
  const paths = ['first', 'second', 'opaque'];
  await executor.invokeNative(
    'first',
    { taskIds: ['train'], map: new Map() },
    context,
    paths[0],
  );
  await executor.invokeNative(
    'second',
    { taskIds: ['hidden'], map: new Map() },
    context,
    paths[1],
  );
  const opaque = {
    get taskIds() {
      throw new Error('no introspection');
    },
  };
  assert.equal(
    await executor.invokeNative('opaque', opaque, context, paths[2]),
    12,
  );
  const view = createStrategyView(
    context,
    () => paths,
    dataset,
    new ExperimentRecords('exp-instance', facts),
  );
  assert.deepEqual(
    (await view.facts.list('calls')).map((row) => row.bindingId),
    ['first'],
  );
});

async function strategyFixture(
  t: TestContext,
  definition: unknown,
  dataset?: JsonObject,
) {
  const helper: OperationDefinition = {
    id: 'fixture.dummy',
    contract,
    configSchema: true,
    async create() {
      throw new Error('not used');
    },
  };
  const f = await fixture(t, helper);
  const staging = f.registry.experimentView();
  const release = registerStrategyPlugin(
    staging,
    'sample',
    definition,
    digest('v1'),
  );
  const publish = f.registry.stageStrategy(staging);
  release();
  await staging.dispose();
  publish();
  const context = f.context('_root', 'root');
  const states: Record<string, JsonObject> = {};
  const failures: unknown[] = [];
  const executor = createCallExecutor({
    strategy: {
      dataset,
      state(name) {
        return (states[name] ??= {});
      },
    },
    records: new ExperimentRecords('exp-instance', f.facts),
    registry: f.registry,
    context: (binding, id, caller) =>
      f.context(binding, id).extend({ signal: caller.signal }),
    binding: () => ({ plugin: 'sample', config: {} }),
    operation: (name, binding) => f.instances.acquire(name, binding),
    admit: (_ctx, publish) => publish(),
    diagnose: () => {},
    onFailure: (error) => failures.push(error),
  });
  return { ...f, context, executor, states, failures };
}
