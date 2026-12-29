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

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  defineContract,
  RuntimeContext,
  type Binding,
  type JsonObject,
} from '../../src/contracts/index.js';
import { CleanupLifecycle } from '../../src/runtime/manager/cleanup.js';
import { Instances } from '../../src/runtime/manager/instances.js';
import { RuntimeEvolutionActivation } from '../../src/runtime/evolution/activation.js';
import { Registry } from '../../src/runtime/registry/index.js';
import { ManagedEvents } from '../../src/runtime/services/events.js';
import { FileFacts } from '../../src/runtime/storage/index.js';

declare module '@deepseek-ai/cordis' {
  interface Events {
    'test/activation-version'(): Promise<void>;
  }
}

function gate(): { promise: Promise<void>; release(): void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function fixture(
  t: TestContext,
  options: {
    create?(version: number): Promise<void>;
    listener?(version: number): Promise<void>;
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'rsi-activation-races-'));
  const registry = new Registry();
  const facts = new FileFacts(join(directory, 'facts'));
  const oldBinding: Binding = {
    plugin: 'activation.worker',
    config: { version: 1 },
  };
  const newBinding: Binding = { ...oldBinding, config: { version: 2 } };
  const bindings: Record<string, Binding> = { worker: oldBinding };
  const created: number[] = [];
  const disposed: number[] = [];
  const delivered: number[] = [];
  const notifications: JsonObject[] = [];
  const disposal = new Map([
    [1, gate()],
    [2, gate()],
  ]);
  const context = new RuntimeContext().extend({
    experimentId: 'activation-race',
    signal: new AbortController().signal,
    cleanup: new AbortController().signal,
    facts,
  });
  const events = new ManagedEvents({
    context: (bindingId, callId, signal) =>
      context.extend({ bindingId, callId, signal }),
    diagnostic: () => {},
  });
  registry.registerOperation({
    id: oldBinding.plugin,
    contract: defineContract({
      id: 'contract.activation-worker',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
    }),
    configSchema: {
      type: 'object',
      required: ['version'],
      properties: { version: { type: 'number' } },
      additionalProperties: false,
    },
    async create(config, services) {
      const version = Number(config.version);
      created.push(version);
      await options.create?.(version);
      services.event.on('test/activation-version', async () => {
        delivered.push(version);
        await options.listener?.(version);
      });
      services.event.on('rsi/revision-activated', (event) => {
        assert.equal(event.policyRevisionRef, activation.reflectionRevisionRef);
        assert.equal('revisionRefs' in event, false);
        notifications.push({
          version,
          revisionRef: activation.reflectionRevisionRef,
          bindingVersion: activation.bindings.worker!.config.version!,
        });
      });
      return {
        execute: async () => ({ version }),
        dispose: async () => {
          disposed.push(version);
          disposal.get(version)!.release();
        },
      };
    },
  });
  const instances = new Instances(registry, events, (bindingId) =>
    context.extend({ bindingId }),
  );
  const cleanup = new CleanupLifecycle(
    context.experimentId,
    1000,
    facts,
    events,
    instances,
    async () => {},
  );

  const activation = new RuntimeEvolutionActivation({
    id: context.experimentId,
    bindings,
    registry,
    instances,
    event: events.event,
    diagnose: () => {},
  });
  t.after(async () => {
    await cleanup.start(
      async () => {},
      Promise.resolve(),
      async () => {},
    );
    await registry.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  return {
    instances,
    events,
    activation,
    oldBinding,
    created,
    disposed,
    delivered,
    notifications,
    stage: () =>
      activation.prepareStrategy(
        { worker: newBinding },
        'revision-new',
        registry,
      ),
  };
}

test(
  'publication drains an old lease and listener before the new policy enters',
  { timeout: 5000 },
  async (t) => {
    const listener = gate();
    const f = await fixture(t, {
      listener: async (version) => {
        if (version === 1) await listener.promise;
      },
    });
    const prior = await f.instances.acquire('worker', f.oldBinding);
    const active = f.events.event.parallel('test/activation-version');
    try {
      const staged = await f.stage();
      assert.equal(f.activation.bindings.worker!.config.version, 1);
      const switching = staged.publish();
      assert.deepEqual(f.notifications, []);
      prior.release();
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(f.disposed, []);
      listener.release();
      await active;
      await switching;
      assert.deepEqual(f.disposed, [1]);
      assert.deepEqual(f.notifications, [
        { version: 2, revisionRef: 'revision-new', bindingVersion: 2 },
      ]);
      await f.events.event.parallel('test/activation-version');
      assert.deepEqual(f.delivered, [1, 2]);
      await staged.publish();
      assert.equal(f.notifications.length, 1);
      await f.instances.disposeAll();
      assert.deepEqual(f.disposed, [1, 2]);
    } finally {
      listener.release();
      prior.release();
    }
  },
);

test('discarding a prepared graph disposes its staged scopes without affecting active listeners', async (t) => {
  const f = await fixture(t);
  const prior = await f.instances.acquire('worker', f.oldBinding);
  prior.release();
  const staged = await f.stage();
  await staged.dispose();
  assert.deepEqual(f.disposed, [2]);
  assert.equal(f.activation.bindings.worker!.config.version, 1);
  await f.events.event.parallel('test/activation-version');
  assert.deepEqual(f.delivered, [1]);
  assert.deepEqual(f.notifications, []);
});

test('factory failure during preparation leaves a cold binding available', async (t) => {
  const f = await fixture(t, {
    async create(version) {
      if (version === 2) throw new Error('unavailable');
    },
  });
  await assert.rejects(f.stage(), /unavailable/);
  const lease = await f.instances.acquire('worker', f.oldBinding);
  lease.release();
  assert.deepEqual(f.created, [2, 1]);
  assert.equal(f.activation.reflectionRevisionRef, null);
  assert.deepEqual(f.notifications, []);
});
