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
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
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

test('four invalid responses produce an empty permitted batch and an identical new request succeeds immediately', async (t) => {
  let attempts = 0;
  const run = await fixture(
    async (ctx) => {
      assert.deepEqual(
        await requestEdit(
          config,
          input,
          null,
          ctx,
          'Propose',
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
          'Propose',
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

test('a fixed admission message gives each correction a distinct receipt and replays the accepted output on resume', async (t) => {
  let attempts = 0;
  let accepted = 0;
  const run = await fixture(
    async (ctx) => {
      ctx.event.on('rsi/before-agent-invoke', async (_event, next) => {
        const decision = await next();
        if (decision.kind === 'reject') return decision;
        return {
          ...decision,
          input: { ...decision.input, message: 'Fixed task' },
        };
      });
      assert.deepEqual(
        await requestEdit(
          config,
          input,
          null,
          ctx,
          'Propose',
          undefined,
          schema,
        ),
        valid,
      );
      if (++accepted === 1)
        throw new Error('interrupted after the corrected proposal');
      return {};
    },
    async () => (++attempts === 1 ? invalid : valid),
  );
  t.after(run.dispose);
  await assert.rejects(run.run(), /interrupted after the corrected proposal/);
  const calls = (await run.manager.facts.list('calls')).filter(
    (call) => call.bindingId === 'agent',
  );
  assert.deepEqual(calls.map((call) => call.status).sort(), [
    'failed',
    'succeeded',
  ]);
  assert.deepEqual(calls[0]!.input, calls[1]!.input);
  assert.equal(object(calls[0]!.input).message, 'Fixed task');
  assert.notEqual(calls[0]!.callId, calls[1]!.callId);
  const experiment = await run.manager.get('test');
  const resumed = await run.manager.run(string(experiment.recipePath), {
    id: 'test',
    resume: true,
  });
  assert.equal(resumed.status, 'succeeded');
  assert.equal(accepted, 2);
  assert.equal(attempts, 2);
});

test('an empty proposal batch must satisfy the schema admitted for the last attempt', async (t) => {
  let attempts = 0;
  const run = await fixture(
    async (ctx) => {
      ctx.event.on('rsi/before-agent-invoke', async (_event, next) => {
        const decision = await next();
        if (decision.kind === 'reject' || attempts < 3) return decision;
        const outputSchema = {
          ...schema,
          properties: {
            proposals: { ...schema.properties.proposals, minItems: 1 },
          },
        };
        return { ...decision, input: { ...decision.input, outputSchema } };
      });
      return requestEdit(
        config,
        input,
        null,
        ctx,
        'Propose',
        undefined,
        schema,
      );
    },
    async () => {
      attempts++;
      if (attempts === 4) return parseAgentResult('malformed final JSON');
      return invalid;
    },
  );
  t.after(run.dispose);
  await assert.rejects(run.run(), /final response must be a JSON object/);
  assert.equal(attempts, 4);
});

test('admitted schema defaults cannot add properties forbidden by the proposer schema', async (t) => {
  let attempts = 0;
  const run = await fixture(
    async (ctx) => {
      ctx.event.on('rsi/before-agent-invoke', async (_event, next) => {
        const decision = await next();
        if (decision.kind === 'reject') return decision;
        const outputSchema = {
          ...schema,
          properties: {
            ...schema.properties,
            source: { type: 'string', default: 'hook' },
          },
        };
        return { ...decision, input: { ...decision.input, outputSchema } };
      });
      return requestEdit(
        config,
        input,
        null,
        ctx,
        'Propose',
        undefined,
        schema,
      );
    },
    async () => {
      attempts++;
      return invalid;
    },
  );
  t.after(run.dispose);
  await assert.rejects(run.run(), /knowledge must be array/);
  assert.equal(attempts, 4);
});

test('resume reuses an older successful Agent receipt once and distinguishes new required calls from proposals', async (t) => {
  for (const legacy of [true, false]) {
    let attempts = 0;
    let resume = false;
    const run = await fixture(
      async (ctx) => {
        if (!resume) {
          await requestEdit(
            config,
            { goal: input.goal },
            null,
            ctx,
            'Propose',
            undefined,
            schema,
          );
          throw new Error('interrupted after the first response');
        }
        for (let i = 0; i < 2; i++)
          assert.deepEqual(
            await requestEdit(
              config,
              input,
              null,
              ctx,
              'Propose',
              undefined,
              schema,
            ),
            valid,
          );
        return {};
      },
      async () => {
        attempts++;
        return valid;
      },
    );
    t.after(run.dispose);
    await assert.rejects(run.run(), /interrupted after the first response/);
    const calls = (await run.manager.facts.list('calls')).filter(
      (call) => call.bindingId === 'agent',
    );
    assert.equal(calls.length, 1);
    const receipt = calls[0]!;
    assert.equal(receipt.agentOutputRecovery, false);
    if (legacy) {
      delete receipt.agentOutputRecovery;
      await run.manager.facts.write('calls', string(receipt.callId), receipt);
    }
    resume = true;
    const experiment = await run.manager.get('test');
    assert.equal(
      (
        await run.manager.run(string(experiment.recipePath), {
          id: 'test',
          resume: true,
        })
      ).status,
      'succeeded',
    );
    assert.equal(attempts, legacy ? 2 : 3);
  }
});

test('a required Agent format failure stops the experiment even when its caller catches the rejection', async (t) => {
  let caught = false;
  const run = await fixture(
    async (ctx) => {
      const cwd = await prepareAgentProject(ctx, 'Answer the task', {}, [], []);
      try {
        await ctx.invokeAgent('agent', {
          cwd,
          message: 'Answer',
          outputSchema: schema,
        });
      } catch (error) {
        assert.ok(error instanceof AgentOutputError);
        caught = true;
      }
      return {};
    },
    async () => invalid,
  );
  t.after(run.dispose);
  await assert.rejects(run.run(), /knowledge must be array/);
  assert.equal(caught, true);
  assert.equal((await run.manager.get('test')).status, 'failed');
  const calls = (await run.manager.facts.list('calls')).filter(
    (call) => call.bindingId === 'agent',
  );
  assert.deepEqual(
    calls.map((call) => call.status),
    ['failed'],
  );
});

test('unconfirmed or cancelled Agent outcomes propagate without format retries', async (t) => {
  for (const status of ['unknown', 'cancelled']) {
    let attempts = 0;
    const run = await fixture(
      (ctx) =>
        requestEdit(config, input, null, ctx, 'Propose', undefined, schema),
      async () => {
        attempts++;
        throw Object.assign(new AgentOutputError('no confirmed result'), {
          status,
        });
      },
    );
    t.after(run.dispose);
    await assert.rejects(run.run(), /no confirmed result/);
    assert.equal(attempts, 1);
    const calls = (await run.manager.facts.list('calls')).filter(
      (call) => call.bindingId === 'agent',
    );
    assert.deepEqual(
      calls.map((call) => call.status),
      [status],
    );
  }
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

test('the built-in proposer keeps an unchanged workspace after one call in each mode', async (t) => {
  const captures: (string[] | undefined)[] = [];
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
        assert.equal(proposal.rationale, 'The candidate is already suitable.');
      }
      return {};
    },
    async (request) => {
      assert.equal(request.outputSchema, undefined);
      captures.push(request.capture);
      return { text: 'The candidate is already suitable.' };
    },
  );
  t.after(run.dispose);
  assert.equal((await run.run()).status, 'succeeded');
  assert.deepEqual(captures, [
    ['candidate'],
    ['candidates/01', 'candidates/02'],
  ]);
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
