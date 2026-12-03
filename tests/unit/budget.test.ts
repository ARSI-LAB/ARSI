import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RuntimeContext,
  type FactStore,
  type JsonObject,
} from '../../src/contracts/index.js';
import { BudgetLedger } from '../../src/runtime/manager/budget.js';

test('a failed budget fact write does not consume a charge before a successful retry', async () => {
  let fail = true;
  let saved: JsonObject = {};
  const facts: FactStore = {
    async read() {
      return saved;
    },
    async list() {
      return [saved];
    },
    async write(_kind, _id, value) {
      if (fail) {
        fail = false;
        throw new Error('budget storage unavailable');
      }
      saved = structuredClone(value);
    },
  };
  const ledger = new BudgetLedger('test', facts, { operations: 1 }, () => {});
  const context = new RuntimeContext();
  await assert.rejects(
    ledger.charge('operations', 1, context),
    /storage unavailable/,
  );
  assert.deepEqual(ledger.usage, {});
  await ledger.charge('operations', 1, context);
  assert.equal(ledger.usage.operations, 1);
  assert.equal(saved.operations, 1);
});

test('actual token settlement preserves overage and restores component and round totals', async () => {
  let saved: JsonObject = {};
  const facts: FactStore = {
    async read() {
      return saved;
    },
    async list() {
      return [saved];
    },
    async write(_kind, _id, value) {
      saved = structuredClone(value);
    },
  };
  const iteration = { loopPath: 'steps/search', index: 0 };
  const context = new RuntimeContext().extend({
    bindingId: 'agent',
    modelUsageComponent: 'proposer',
    policyLocation: {
      stepPath: 'steps/search/iteration-0/propose',
      iterations: [iteration],
    },
  });
  const memory = context.extend({ modelUsageComponent: '_memory' });
  const stopping = new AbortController();
  const stop = (error: unknown) => stopping.abort(error);
  const ledger = new BudgetLedger('test', facts, { totalTokens: 10 }, stop);
  await ledger.charge('modelCalls', 1, context);
  await ledger.charge('modelCalls', 1, memory);
  await ledger.charge('modelCalls', 1, context);
  await Promise.all([
    ledger.recordModelTokens(7, context),
    ledger.recordModelTokens(6, memory),
    ledger.recordModelTokens(undefined, context),
  ]);
  assert.equal(stopping.signal.aborted, false);
  const restored = new BudgetLedger('test', facts, { totalTokens: 10 }, stop);
  restored.restore(saved);
  assert.deepEqual(restored.usage, { modelCalls: 3, totalTokens: 13 });
  assert.deepEqual(restored.tokenProgress(iteration), {
    totalTokens: 13,
    limit: 10,
    unreportedRequests: 1,
    components: {
      proposer: { totalTokens: 7, unreportedRequests: 1 },
      _memory: { totalTokens: 6, unreportedRequests: 0 },
    },
    round: {
      iteration,
      components: {
        proposer: { totalTokens: 7, unreportedRequests: 1 },
        _memory: { totalTokens: 6, unreportedRequests: 0 },
      },
    },
  });
  await assert.rejects(
    restored.charge('modelCalls', 1, context),
    /Budget exceeded: totalTokens/,
  );
  assert.equal(stopping.signal.aborted, true);
  const zero = new BudgetLedger('zero', facts, { totalTokens: 0 }, () => {});
  await assert.rejects(
    zero.charge('modelCalls', 1, context),
    /Budget exceeded: totalTokens/,
  );
  assert.equal(saved.modelCalls, 3);
});

test('token counters reject unsafe totals and invalid restores without changing the ledger', async () => {
  let saved: JsonObject = {};
  const facts: FactStore = {
    read: async () => saved,
    list: async () => [saved],
    async write(_kind, _id, value) {
      saved = structuredClone(value);
    },
  };
  const ledger = new BudgetLedger('test', facts, {}, () => {});
  const context = new RuntimeContext().extend({ bindingId: 'agent' });
  const max = Number.MAX_SAFE_INTEGER;

  ledger.restore({ totalTokens: max - 1, custom: 0.5 });
  await ledger.charge('modelCalls', 1, context);
  await ledger.recordModelTokens(1, context);
  await ledger.charge('modelCalls', 1, context);
  const committed = saved;
  await assert.rejects(
    ledger.recordModelTokens(1, context),
    /Budget\.totalTokens: expected a nonnegative safe integer/,
  );
  assert.equal(saved, committed);
  assert.deepEqual(ledger.usage, {
    totalTokens: max,
    modelCalls: 2,
    custom: 0.5,
  });
  for (const totalTokens of [0.5, max + 1, '1', null]) {
    assert.throws(
      () => ledger.restore({ totalTokens }),
      /Budget\.totalTokens: expected a nonnegative safe integer/,
    );
  }
  assert.throws(
    () =>
      ledger.restore({
        totalTokens: 1,
        tokenUsage: { components: { agent: { unreportedRequests: 0.5 } } },
      }),
    /Budget\.tokenUsage\.components\.agent\.unreportedRequests/,
  );
  assert.equal(ledger.usage.totalTokens, max);
  assert.equal(ledger.tokenProgress()?.components.agent?.totalTokens, 1);
});
