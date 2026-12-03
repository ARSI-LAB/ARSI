import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import {
  agentContract,
  type OperationDefinition,
} from '../../src/contracts/index.js';
import { prepareAgentProject } from '../../src/plugins/shared/agent-editing/project.js';
import { object, string } from '../../src/shared/json.js';
import { managerFixture } from '../helpers/manager-fixture.js';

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
      return ctx.invokeAgent('agent', {
        message: 'Edit the candidate.',
        cwd,
        capture: ['candidate'],
      });
    },
    { plugins: [agent], bindings: { agent: { plugin: agent.id, config: {} } } },
  );
  const write = fixture.manager.facts.write.bind(fixture.manager.facts);
  let interrupted = false;
  fixture.manager.facts.write = async (kind, id, value) => {
    if (
      !interrupted &&
      kind === 'calls' &&
      value.bindingId === 'agent' &&
      value.status === 'succeeded'
    ) {
      interrupted = true;
      throw new Error('lost success receipt');
    }
    return write(kind, id, value);
  };
  try {
    await assert.rejects(fixture.run(), /lost success receipt/);
    assert.equal(runs, 1);
    const resumed = await fixture.manager.run(
      join(fixture.manager.rootDirectory, 'recipe.yaml'),
      { id: 'test', resume: true },
    );
    assert.equal(resumed.status, 'succeeded');
    assert.equal(runs, 1);
    const call = (await fixture.manager.facts.list('calls')).find(
      (call) => call.bindingId === 'agent' && call.status === 'succeeded',
    )!;
    const manifest = object(
      await fixture.manager.artifacts.readJson(
        string(object(call.output).snapshotRef),
      ),
    );
    assert.equal(manifest.text, 'Modified source.');
    assert.ok(Array.isArray(manifest.items));
    const fileTree = object(
      await fixture.manager.artifacts.readJson(
        string(object(manifest.items[0]).artifactRef),
      ),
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

test('an unfinished legacy JSON edit is not regenerated during resume', async () => {
  let runs = 0;
  let direct = false;
  const agent: OperationDefinition = {
    id: 'test.legacy-editor',
    contract: agentContract,
    configSchema: { type: 'object' },
    async create() {
      return {
        async execute() {
          runs++;
          return {
            edits: [{ path: 'source.txt', content: 'after' }],
            reason: 'test',
          };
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
      await ctx.invokeAgent('agent', {
        message: 'Edit the candidate.',
        cwd,
        ...(direct
          ? { capture: ['candidate'] }
          : { outputSchema: { type: 'object' } }),
      });
      throw new Error('parent interrupted before acceptance');
    },
    { plugins: [agent], bindings: { agent: { plugin: agent.id, config: {} } } },
  );
  try {
    await assert.rejects(fixture.run(), /parent interrupted before acceptance/);
    direct = true;
    await assert.rejects(
      fixture.manager.run(join(fixture.manager.rootDirectory, 'recipe.yaml'), {
        id: 'test',
        resume: true,
      }),
      /Use the original experiment version/,
    );
    assert.equal(runs, 1);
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
      await fixture.manager.artifacts.readJson(
        string(object(call.output).snapshotRef),
      ),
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
