import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import {
  agentContract,
  proposerContract,
  type AgentInput,
  type JsonObject,
  type OperationDefinition,
  type RuntimeContext,
} from '../../src/contracts/index.js';
import {
  AgentOutputError,
  AgentOutputRetriesExhaustedError,
} from '../../src/contracts/runtime/errors.js';
import { proposerDefinition } from '../../src/plugins/proposer-agent/index.js';
import { requestEdit } from '../../src/plugins/shared/agent-editing/index.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { parseAgentResult } from '../../src/plugins/shared/native-agent/result.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';
import { PolicyCheckpoints } from '../../src/runtime/policy/checkpoint.js';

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
  const result = await run.run();
  assert.equal(result.status, 'degraded');
  assert.equal(result.output, undefined);
  assert.match(
    string(result.outputUnavailableReason),
    /final response must be a JSON object/,
  );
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
  const result = await run.run();
  assert.equal(result.status, 'degraded');
  assert.equal(result.output, undefined);
  assert.match(
    string(result.outputUnavailableReason),
    /knowledge must be array/,
  );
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
    if (legacy) delete receipt.agentOutputRecovery;
    else receipt.agentOutputRecovery = false;
    await run.manager.facts.write('calls', string(receipt.callId), receipt);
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

test('a caller can handle exhausted required Agent output and continue', async (t) => {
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
        assert.ok(error instanceof AgentOutputRetriesExhaustedError);
        caught = true;
      }
      return {};
    },
    async () => invalid,
  );
  t.after(run.dispose);
  assert.equal((await run.run()).status, 'succeeded');
  assert.equal(caught, true);
  const calls = (await run.manager.facts.list('calls')).filter(
    (call) => call.bindingId === 'agent',
  );
  assert.deepEqual(
    calls.map((call) => call.status),
    ['failed', 'failed', 'failed', 'failed'],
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

test('a custom registered proposer with a required nonempty batch retains its real parent', async (t) => {
  let attempts = 0;
  const required = {
    ...schema,
    properties: { proposals: { ...schema.properties.proposals, minItems: 1 } },
  };
  const proposer: OperationDefinition = {
    id: 'test.strict-proposer',
    contract: proposerContract,
    configSchema: {},
    create: async () => ({
      execute: (value, ctx) =>
        requestEdit(
          config,
          object(value),
          null,
          ctx,
          'Propose',
          undefined,
          required,
        ),
      async dispose() {},
    }),
  };
  const agent: OperationDefinition = {
    id: 'test.invalid-agent',
    contract: agentContract,
    configSchema: {},
    create: async () => ({
      async execute() {
        attempts++;
        if (attempts === 1) return parseAgentResult('malformed JSON');
        return invalid;
      },
      async dispose() {},
    }),
  };
  const run = await managerFixture(
    async (ctx) => {
      const parent = string(
        (await ctx.applicationMetadata()).initialCandidateRef,
      );
      const result = object(await ctx.invoke('proposer', { ...input, parent }));
      assert.equal(result.status, 'no-change');
      assert.equal(result.candidateRef, parent);
      assert.equal(result.diffRef, null);
      assert.match(string(result.rationale), /knowledge must be array/);
      return {};
    },
    {
      plugins: [proposer, agent],
      bindings: {
        proposer: { plugin: proposer.id, config: {} },
        agent: { plugin: agent.id, config: {} },
      },
    },
  );
  t.after(run.dispose);
  assert.equal((await run.run()).status, 'succeeded');
  assert.equal(attempts, 4);
  assert.equal((await run.manager.facts.list('candidates')).length, 1);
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

test('an invalid caller schema is fatal while a resource editor recovers after four invalid replies', async (t) => {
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
    if (proposal) await assert.rejects(run.run(), /resolve reference/);
    else assert.equal((await run.run()).status, 'degraded');
    assert.equal(attempts, proposal ? 0 : 4);
  }
});

for (const legacy of [false, true])
  test(`resuming after the fourth rejection reuses all four charged attempts (legacy receipt: ${legacy})`, async (t) => {
    let interrupted = true;
    let attempts = 0;
    const run = await fixture(
      async (ctx) => {
        const composed = {
          ...schema,
          required: [],
          allOf: [{ required: ['proposals'] }],
        };
        assert.deepEqual(
          await requestEdit(
            config,
            input,
            null,
            ctx,
            'Propose',
            undefined,
            composed,
          ),
          { proposals: [] },
        );
        if (interrupted) throw new Error('interrupted after fallback');
        return {};
      },
      async (_request, ctx) => {
        await ctx.charge('modelCalls', 1);
        attempts++;
        return invalid;
      },
      { modelCalls: 4 },
    );
    t.after(run.dispose);
    await assert.rejects(run.run(), /interrupted after fallback/);
    const receipts = (await run.manager.facts.list('calls')).filter(
      (c) => c.bindingId === 'agent',
    );
    assert.equal(receipts.length, 4);
    for (const c of receipts)
      assert.match(string(c.agentOutputError), /knowledge must be array/);
    if (legacy) {
      const last = receipts.find((c) => string(c.path).endsWith('/attempt-3'))!;
      delete last.agentOutputError;
      await run.manager.facts.write('calls', string(last.callId), last);
    }
    interrupted = false;
    const record = await run.manager.get('test');
    const resumed = await run.manager.run(string(record.recipePath), {
      id: 'test',
      resume: true,
    });
    assert.equal(resumed.status, 'succeeded');
    assert.equal(object(resumed.usage).modelCalls, 4);
    assert.equal(attempts, 4);
  });

test('direct Agent bindings honor supplied and schema fallback values after confirmed worker rejections', async (t) => {
  let attempts = 0;
  const run = await fixture(
    async (ctx) => {
      const cwd = await prepareAgentProject(ctx, 'Answer', {}, [], []);
      const required = {
        type: 'object',
        required: ['answer'],
        properties: { answer: { type: 'string' } },
      };
      const first = await ctx.invokeAgent(
        'agent',
        { cwd, message: 'First question', outputSchema: required },
        { fallbackOutput: { answer: 'unavailable' } },
      );
      assert.deepEqual(first, { answer: 'unavailable' });
      const second = await ctx.invoke('agent', {
        cwd,
        message: 'Second question',
        outputSchema: { ...required, default: { answer: 'unknown' } },
      });
      assert.deepEqual(second, { answer: 'unknown' });
      return {};
    },
    async () => {
      attempts++;
      throw Object.assign(new Error('worker rejected the final reply'), {
        name: 'AgentOutputError',
      });
    },
  );
  t.after(run.dispose);
  assert.equal((await run.run()).status, 'succeeded');
  assert.equal(attempts, 8);
});

test('a strict raw Agent step skips only dependent work and checkpoints a completed or degraded run', async (t) => {
  for (const mode of ['independent', 'declared default', 'unavailable']) {
    let visits = 0;
    let attempts = 0;
    const completed: string[] = [];
    const agent: OperationDefinition = {
      id: 'test.strict-agent',
      contract: agentContract,
      configSchema: {},
      create: async () => ({
        async execute() {
          attempts++;
          return {};
        },
        async dispose() {},
      }),
    };
    const run = await managerFixture(
      async (ctx): Promise<JsonObject> => {
        visits++;
        if (visits === 1) {
          const root = ctx.extend({
            directory: join(dirname(ctx.directory), 'root'),
          });
          return {
            cwd: await prepareAgentProject(root, 'Strict question', {}, [], []),
          };
        }
        return { finished: true };
      },
      {
        plugins: [agent],
        bindings: { agent: { plugin: agent.id, config: {} } },
        driverEvents(events) {
          events.on('rsi/policy-completed', () => {
            completed.push('policy');
          });
          events.on('rsi/experiment-finished', (event) => {
            completed.push(event.status);
          });
        },
        policy: {
          steps: [
            { id: 'prepare', type: 'invoke', use: 'driver' },
            {
              id: 'ask',
              type: 'invoke',
              use: 'agent',
              with: {
                cwd: '${{ steps.prepare.output.cwd }}',
                message: 'Answer',
                outputSchema: { type: 'object', required: ['answer'] },
              },
            },
            {
              id: 'dependent',
              type: 'invoke',
              use: 'driver',
              with: { answer: '${{ steps.ask.output.answer }}' },
            },
            { id: 'after', type: 'invoke', use: 'driver' },
          ],
          output:
            mode === 'independent'
              ? '${{ steps.after.output }}'
              : '${{ steps.dependent.output }}',
          output_schema: {
            type: 'object',
            ...(mode === 'declared default'
              ? { default: { available: false } }
              : {}),
          },
          partial_output: {
            when: true,
            schema: { type: 'object' },
            value: '${{ steps.after.output }}',
          },
        },
      },
    );
    t.after(run.dispose);
    const result = await run.run();
    assert.deepEqual(
      completed,
      mode === 'unavailable' ? ['degraded'] : ['policy', 'succeeded'],
    );
    assert.equal(visits, 2);
    assert.equal(attempts, 4);
    assert.equal(
      result.status,
      mode === 'unavailable' ? 'degraded' : 'succeeded',
    );
    if (mode === 'unavailable') {
      assert.equal(result.output, undefined);
      assert.deepEqual(result.partialOutput, { finished: true });
      assert.match(string(result.outputUnavailableReason), /3 format retries/);
    } else
      assert.deepEqual(
        result.output,
        mode === 'independent' ? { finished: true } : { available: false },
      );
    const snapshot = await new PolicyCheckpoints(
      run.manager.facts,
      'test',
    ).restore();
    assert.ok(snapshot);
    const journal = object(snapshot.journal);
    for (const id of ['ask', 'dependent'])
      assert.equal(
        object(object(journal['steps/' + id]).result).kind,
        'unavailable',
      );
    assert.equal(
      object(object(journal['steps/after']).result).kind,
      'completed',
    );
    const resumed = await run.manager.run(string(result.recipePath), {
      id: 'test',
      resume: true,
    });
    assert.equal(resumed.status, result.status);
    assert.equal(visits, 2);
    assert.equal(attempts, 4);
  }
});

for (const outcome of ['success', 'four rejections'] as const) {
  test(`an interrupted Policy Agent reuses ${outcome} only for the same admitted request and binding`, async (t) => {
    for (const change of [
      'none',
      'message',
      'schema',
      'admission',
      'plugin',
      'config',
    ]) {
      const interrupt = new AbortController();
      let attempts = 0;
      const backend = (id: string): OperationDefinition => ({
        id,
        contract: agentContract,
        configSchema: {},
        create: async () => ({
          async execute(input, ctx): Promise<JsonObject> {
            await ctx.charge('modelCalls', 1);
            attempts++;
            return outcome === 'success' || interrupt.signal.aborted
              ? { answer: id, message: object(input).message! }
              : {};
          },
          async dispose() {},
        }),
      });
      const first = backend('test.first-agent');
      const second = backend('test.second-agent');
      const run = await managerFixture(
        async (ctx) => {
          const root = ctx.extend({
            directory: join(dirname(ctx.directory), 'root'),
          });
          return { cwd: await prepareAgentProject(root, 'Answer', {}, [], []) };
        },
        {
          plugins: [first, second],
          bindings: { agent: { plugin: first.id, config: {} } },
          driverEvents(events) {
            // The checkpointed driver is not instantiated on resume, so its admission edit disappears.
            if (change === 'admission')
              events.on('rsi/before-agent-invoke', async (_event, next) => {
                const result = await next();
                return result.kind === 'proceed'
                  ? {
                      ...result,
                      input: { ...result.input, message: 'First admission' },
                    }
                  : result;
              });
            events.on('rsi/call-succeeded', (event) => {
              if (outcome === 'success' && event.path === 'steps/ask')
                interrupt.abort(new Error('interrupted before checkpoint'));
            });
            events.on('rsi/call-failed', (event) => {
              if (event.path === 'steps/ask/attempt-3')
                interrupt.abort(new Error('interrupted before checkpoint'));
            });
          },
          policy: {
            steps: [
              { id: 'prepare', type: 'invoke', use: 'driver' },
              {
                id: 'ask',
                type: 'invoke',
                use: 'agent',
                with: {
                  cwd: '${{ steps.prepare.output.cwd }}',
                  message: '${{ input.message }}',
                  outputSchema: '${{ input.schema }}',
                },
              },
            ],
            output: '${{ steps.ask.output }}',
          },
        },
      );
      t.after(run.dispose);
      const file = join(run.manager.rootDirectory, 'recipe.yaml');
      const recipe = object(parse(await readFile(file, 'utf8')));
      const policyInput = object(object(recipe.policy).input);
      policyInput.message = 'Original request';
      policyInput.schema = { type: 'object', required: ['answer'] };
      await writeFile(file, stringify(recipe));
      await assert.rejects(
        run.manager.run(file, { id: 'test', signal: interrupt.signal }),
        /interrupted before checkpoint/,
      );
      const initialAttempts = outcome === 'success' ? 1 : 4;
      assert.equal(attempts, initialAttempts);
      const checkpoint = await new PolicyCheckpoints(
        run.manager.facts,
        'test',
      ).restore();
      assert.ok(checkpoint);
      assert.equal(object(checkpoint.journal)['steps/ask'], undefined);
      const binding = object(object(recipe.bindings).agent);
      if (change === 'message') policyInput.message = 'Updated request';
      if (change === 'schema')
        object(policyInput.schema).required = ['answer', 'message'];
      if (change === 'plugin') binding.plugin = second.id;
      if (change === 'config') binding.config = { model: 'updated' };
      await writeFile(file, stringify(recipe));
      const resumed = await run.manager.run(file, { id: 'test', resume: true });
      const unavailable = change === 'none' && outcome === 'four rejections';
      assert.equal(
        resumed.status,
        unavailable ? 'degraded' : 'succeeded',
        change,
      );
      if (!unavailable)
        assert.deepEqual(
          resumed.output,
          { answer: binding.plugin, message: policyInput.message },
          change,
        );
      assert.equal(
        attempts,
        initialAttempts + Number(change !== 'none'),
        change,
      );
      assert.equal(object(resumed.usage).modelCalls, attempts);
      const receipts = (await run.manager.facts.list('calls')).filter(
        (call) => call.bindingId === 'agent',
      );
      assert.equal(
        new Set(receipts.map((call) => call.path)).size,
        receipts.length,
      );
    }
  });
}

test('fallbacks return defaults activated by the admitted schema and reject incompatible shapes', async (t) => {
  const requested = {
    type: 'object',
    required: ['mode'],
    properties: { source: { type: 'string', default: 'caller' } },
    if: { required: ['mode'], properties: { mode: { const: 'detailed' } } },
    then: {
      required: ['detail'],
      properties: { detail: { type: 'string', default: 'summary' } },
    },
  };
  let competingDefaults = false;
  let strict = false;
  let attempts = 0;
  const run = await fixture(
    async (ctx) => {
      ctx.event.on('rsi/before-agent-invoke', async (_event, next) => {
        const decision = await next();
        if (decision.kind === 'reject') return decision;
        const source: JsonObject = competingDefaults
          ? { const: 'admission', default: 'admission' }
          : { type: 'string' };
        return {
          ...decision,
          input: {
            ...decision.input,
            outputSchema: {
              type: 'object',
              required: ['source', 'mode'],
              properties: {
                source,
                mode: { type: 'string', default: 'detailed' },
              },
              additionalProperties: !strict,
            },
          },
        };
      });
      const cwd = await prepareAgentProject(ctx, 'Details', {}, [], []);
      const ask = (message: string) =>
        ctx.invokeAgent(
          'agent',
          { cwd, message, outputSchema: requested },
          { fallbackOutput: {} },
        );
      assert.deepEqual(await ask('Compatible'), {
        source: 'caller',
        mode: 'detailed',
        detail: 'summary',
      });
      assert.equal(attempts, 4);
      competingDefaults = true;
      assert.deepEqual(await ask('Competing defaults'), {
        source: 'admission',
        mode: 'detailed',
        detail: 'summary',
      });
      strict = true;
      await assert.rejects(
        ask('Incompatible'),
        AgentOutputRetriesExhaustedError,
      );
      return {};
    },
    async () => {
      attempts++;
      throw new AgentOutputError('malformed reply');
    },
  );
  t.after(run.dispose);
  assert.equal((await run.run()).status, 'succeeded');
  assert.equal(attempts, 12);
});

test('managed Agent cancellation preserves an explicitly unknown cleanup receipt and event', async (t) => {
  const local = new AbortController();
  const events: string[] = [];
  const run = await fixture(
    async (ctx) => {
      ctx.event.on('rsi/call-unknown', (event) => {
        if (event.bindingId === 'agent') events.push(event.status);
      });
      ctx.event.on('rsi/call-cancelled', (event) => {
        if (event.bindingId === 'agent') events.push(event.status);
      });
      return requestEdit(
        config,
        input,
        null,
        ctx.extend({ signal: AbortSignal.any([ctx.signal, local.signal]) }),
        'Propose',
        undefined,
        schema,
      );
    },
    async () => {
      local.abort(new Error('cancelled by caller'));
      throw Object.assign(new Error('worker cleanup unconfirmed'), {
        status: 'unknown',
      });
    },
  );
  t.after(run.dispose);
  await assert.rejects(run.run(), /worker cleanup unconfirmed/);
  const calls = (await run.manager.facts.list('calls')).filter(
    (call) => call.bindingId === 'agent',
  );
  assert.deepEqual(
    calls.map((call) => call.status),
    ['unknown'],
  );
  assert.match(String(calls[0]!.error), /worker cleanup unconfirmed/);
  assert.deepEqual(events, ['unknown']);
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
