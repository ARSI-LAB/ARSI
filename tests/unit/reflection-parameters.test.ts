import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  agentContract,
  defineContract,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { configSchema as operatorSchema } from '../../src/plugins/proposer-operator/schema.js';
import { reflectionDefinition } from '../../src/plugins/reflection-agent/index.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';

test('Reflection returns invalid numeric edits for correction and the next call uses the accepted prompt and parameters together', async (t) => {
  const messages: string[] = [];
  const parameter = 'parameters/proposer.json';
  const prompt = 'resources/proposer/prompt';
  const agent: OperationDefinition = {
    id: 'agent.parameter-editor',
    contract: agentContract,
    configSchema: {},
    create: async () => ({
      async execute(raw) {
        const task = object(raw);
        messages.push(string(task.message));
        const directory = join(string(task.cwd), 'candidate');
        const manifest = JSON.parse(
          await readFile(join(directory, 'manifest.json'), 'utf8'),
        );
        assert.deepEqual(manifest[parameter].fields['/historyWindow'], {
          type: 'integer',
          minimum: 0,
          maximum: 8,
        });
        const values = {
          '/historyWindow': 2,
          '/embedding/similarityThreshold': 0.8,
        };
        if (messages.length === 1) Object.assign(values, { '/notSelected': 1 });
        if (messages.length === 2) values['/historyWindow'] = 1.5;
        if (messages.length === 3)
          values['/embedding/similarityThreshold'] = 0.99;
        await writeFile(join(directory, prompt), 'Revised guidance');
        await writeFile(join(directory, parameter), JSON.stringify(values));
        return {
          text: 'Use a shorter history and a stricter retrieval threshold.',
        };
      },
      async dispose() {},
    }),
  };
  const operatorFields = object(operatorSchema.properties);
  const target: OperationDefinition = {
    id: 'test.strategy-reader',
    contract: defineContract({
      id: 'contract.strategy-reader',
      input_schema: {},
      output_schema: {},
    }),
    configSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', 'x-rsi-path': 'file' },
        historyWindow: operatorFields.historyWindow!,
        embedding: {
          type: 'object',
          properties: {
            similarityThreshold: object(
              object(operatorFields.embedding).properties,
            ).similarityThreshold!,
          },
        },
      },
    },
    create: async (config) => ({
      execute: async () => ({
        text: await readFile(string(config.prompt), 'utf8'),
        window: config.historyWindow!,
        threshold: object(config.embedding).similarityThreshold!,
      }),
      async dispose() {},
    }),
  };
  const fixture = await managerFixture(async () => ({}), {
    plugins: [agent, target, reflectionDefinition],
    bindings: {
      editor: { plugin: agent.id, config: {} },
      proposer: {
        plugin: target.id,
        config: { prompt: './guide.md', embedding: {} },
      },
    },
    policy: {
      defaults: { reflection: { configFile: 'reflection.yaml' } },
      steps: [
        { id: 'first', type: 'invoke', use: 'proposer' },
        { id: 'next', type: 'invoke', use: 'proposer' },
      ],
      output: {
        before: '${{ steps.first.output }}',
        after: '${{ steps.next.output }}',
      },
    },
  });
  t.after(fixture.dispose);
  const root = fixture.manager.rootDirectory;
  await writeFile(join(root, 'guide.md'), 'Base guidance');
  await writeFile(
    join(root, 'reflection.yaml'),
    JSON.stringify({
      trigger: { on: 'after-step', step: 'first' },
      targets: {
        include: { proposer: ['prompt'] },
        parameters: {
          proposer: {
            '/historyWindow': { minimum: 0, maximum: 8 },
            '/embedding/similarityThreshold': { minimum: 0.4, maximum: 0.9 },
          },
        },
      },
      implementation: {
        ref: reflectionDefinition.id,
        config: { agentRef: 'editor' },
      },
    }),
  );
  const run = await fixture.run();
  assert.equal(run.status, 'succeeded', JSON.stringify(run));
  assert.deepEqual(run.output, {
    before: { text: 'Base guidance', window: 5, threshold: 0.6 },
    after: { text: 'Revised guidance', window: 2, threshold: 0.8 },
  });
  assert.equal(messages.length, 4);
  assert.match(messages[1]!, /notSelected/);
  assert.match(messages[2]!, /integer/);
  assert.match(messages[3]!, /0\.9/);
  const [revision] = (await fixture.manager.facts.list('revisions')).filter(
    (r) => r.kind === 'generated',
  );
  assert.ok(revision);
  await assert.rejects(
    fixture.manager.reflection().apply(string(revision.ref)),
    /numeric binding parameters/,
  );
  assert.equal(await readFile(join(root, 'guide.md'), 'utf8'), 'Base guidance');
});
