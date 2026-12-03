import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  agentContract,
  type AgentInput,
  type JsonObject,
  type OperationDefinition,
  type RuntimeContext,
} from '../../src/contracts/index.js';
import { AgentOutputError } from '../../src/contracts/runtime/errors.js';
import { proposerDefinition } from '../../src/plugins/proposer-agent/index.js';
import { requestEdit } from '../../src/plugins/shared/agent-editing/index.js';
import { parseAgentResult } from '../../src/plugins/shared/native-agent/result.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';

const config = {
  prompt: 'src/policies/harness2/prompts/compose.md',
  agentRef: 'agent',
};
const input = {
  parent: 'parent',
  goal: 'Improve the candidate',
  evidenceRefs: [],
};
const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['proposals'],
  properties: {
    proposals: {
      type: 'array',
      items: {
        type: 'object',
        required: ['knowledge'],
        properties: { knowledge: { type: 'array', items: { type: 'string' } } },
      },
    },
  },
};
const invalid = { proposals: [{ knowledge: 'one observation' }] };
const valid = { proposals: [{ knowledge: ['one observation'] }] };

async function fixture(
  drive: (ctx: RuntimeContext) => Promise<JsonObject>,
  respond: (request: AgentInput, ctx: RuntimeContext) => Promise<JsonObject>,
  budget?: Record<string, number>,
) {
  const agent: OperationDefinition<AgentInput, JsonObject> = {
    id: 'test.proposal-agent',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return { execute: respond, async dispose() {} };
    },
  };
  return managerFixture(drive, {
    plugins: [agent, proposerDefinition],
    bindings: {
      agent: { plugin: agent.id, config: {} },
      proposer: {
        plugin: proposerDefinition.id,
        config: {
          ...config,
          prompt: resolve(config.prompt),
          evidenceView: 'training-summary',
        },
      },
    },
    budget,
  });
}

test('a proposer corrects the same project on the third retry and all four calls are charged and recorded', async (t) => {
  const messages: string[] = [];
  const projects = new Set<string>();
  const run = await fixture(
    async (ctx) => {
      // Existing extensions pass the read-only context immediately after ctx.
      const result = await requestEdit(
        config,
        input,
        null,
        ctx,
        {
          files: { 'guidance/note.md': 'original guidance' },
          input: {},
        },
        schema,
        [],
      );
      assert.deepEqual(result, valid);
      return result;
    },
    async (request, ctx) => {
      await ctx.charge('modelCalls', 1);
      messages.push(request.message);
      projects.add(request.cwd);
      assert.deepEqual(request.outputSchema, schema);
      assert.equal(
        await readFile(join(request.cwd, 'guidance/note.md'), 'utf8'),
        'original guidance',
      );
      return messages.length < 4 ? invalid : valid;
    },
  );
  t.after(run.dispose);
  assert.equal((await run.run()).status, 'succeeded');
  assert.equal(projects.size, 1);
  assert.equal(messages[0], input.goal);
  for (const message of messages.slice(1)) {
    assert.ok(message.startsWith(input.goal));
    assert.match(message, /data\/proposals\/0\/knowledge must be array/);
  }
  assert.equal(new Set(messages).size, 4);
  const calls = (await run.manager.facts.list('calls')).filter(
    (c) => c.bindingId === 'agent',
  );
  assert.deepEqual(calls.map((c) => c.status).sort(), [
    'failed',
    'failed',
    'failed',
    'succeeded',
  ]);
  assert.equal((await run.manager.facts.read('budgets', 'test')).modelCalls, 4);
});

test('four invalid responses produce an empty permitted batch and the next request succeeds immediately', async (t) => {
  let attempts = 0;
  const run = await fixture(
    async (ctx) => {
      assert.deepEqual(
        await requestEdit(
          config,
          input,
          null,
          ctx,
          'First proposal',
          undefined,
          schema,
        ),
        { proposals: [] },
      );
      assert.deepEqual(
        await requestEdit(
          config,
          input,
          null,
          ctx,
          'Next proposal',
          undefined,
          schema,
        ),
        valid,
      );
      return {};
    },
    async () => (++attempts === 5 ? valid : invalid),
  );
  t.after(run.dispose);
  assert.equal((await run.run()).status, 'succeeded');
  assert.equal(attempts, 5);
});

test('exhaustion preserves the validation error when a proposal batch must contain an item', async (t) => {
  let attempts = 0;
  const required = {
    ...schema,
    properties: { proposals: { ...schema.properties.proposals, minItems: 1 } },
  };
  const run = await fixture(
    (ctx) =>
      requestEdit(config, input, null, ctx, 'Propose', undefined, required),
    async () => {
      attempts++;
      if (attempts === 1) return parseAgentResult('malformed JSON');
      return invalid;
    },
  );
  t.after(run.dispose);
  await assert.rejects(
    run.run(),
    /data\/proposals\/0\/knowledge must be array/,
  );
  assert.equal(attempts, 4);
});

test('the built-in proposer retains its parent without committing after four invalid single or batch responses', async (t) => {
  let attempts = 0;
  const run = await fixture(
    async (ctx) => {
      const parent = string(
        (await ctx.applicationMetadata()).initialCandidateRef,
      );
      const modes: JsonObject[] = [{}, { maxCandidates: 2 }];
      for (const options of modes) {
        const proposal = object(
          await ctx.invoke('proposer', { ...input, parent, ...options }),
        );
        assert.equal(proposal.status, 'no-change');
        assert.equal(proposal.candidateRef, parent);
        assert.equal(proposal.diffRef, null);
        if (!options.maxCandidates)
          assert.match(
            string(proposal.rationale),
            /3 format retries.*must have required property/,
          );
      }
      return {};
    },
    async () => {
      attempts++;
      return {};
    },
  );
  t.after(run.dispose);
  assert.equal((await run.run()).status, 'succeeded');
  assert.equal(attempts, 8);
  assert.equal((await run.manager.facts.list('candidates')).length, 1);
  const calls = await run.manager.facts.list('calls');
  assert.equal(calls.filter((c) => c.bindingId === '_application').length, 1);
});

test('an invalid output schema is a caller error and an edit without a parent keeps its single attempt', async (t) => {
  for (const proposal of [true, false]) {
    let attempts = 0;
    const run = await fixture(
      (ctx) =>
        requestEdit(
          config,
          proposal ? input : { goal: 'Edit a resource' },
          null,
          ctx,
          'Edit',
          undefined,
          proposal ? { $ref: 'missing-schema' } : schema,
        ),
      async () => {
        attempts++;
        return invalid;
      },
    );
    t.after(run.dispose);
    await assert.rejects(
      run.run(),
      proposal ? /resolve reference/ : /knowledge must be array/,
    );
    assert.equal(attempts, proposal ? 0 : 1);
  }
});

test('proposal corrections respect the remaining model-call budget', async (t) => {
  let responses = 0;
  const run = await fixture(
    (ctx) =>
      requestEdit(config, input, null, ctx, 'Propose', undefined, schema),
    async (_request, ctx) => {
      await ctx.charge('modelCalls', 1);
      responses++;
      return invalid;
    },
    { modelCalls: 1 },
  );
  t.after(run.dispose);
  await assert.rejects(run.run(), /budget.*modelCalls|modelCalls.*budget/i);
  assert.equal(responses, 1);
});

test('a cancelled proposal and a backend failure each stop after the first attempt', async (t) => {
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    let calls = 0;
    const run = await fixture(
      (ctx) =>
        requestEdit(
          config,
          input,
          null,
          ctx.extend({
            signal: AbortSignal.any([ctx.signal, controller.signal]),
          }),
          'Propose',
          undefined,
          schema,
        ),
      async () => {
        calls++;
        if (!cancel) throw new Error('backend unavailable');
        controller.abort(new Error('proposal cancelled'));
        throw new AgentOutputError('malformed final response');
      },
    );
    t.after(run.dispose);
    await assert.rejects(
      run.run(),
      cancel ? /proposal cancelled/ : /backend unavailable/,
    );
    assert.equal(calls, 1);
  }
});
