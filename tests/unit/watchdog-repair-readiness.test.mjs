import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createRuntime } from '../../src/runtime/context.js';
import { doctorRecipe } from '../../src/runtime/doctor/index.js';

const fixture = resolve('tests/fixtures/watchdog');
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'watchdog-repair-'));
  const runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
    pluginDirectories: [fixture, resolve('tests/fixtures/watchdog-repair')],
  });
  t.after(async () => {
    await runtime.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const recipe = {
    schemaVersion: 'rsi.recipe/v1',
    id: 'schema',
    application: { plugin: 'test.watchdog-app' },
    policy: { id: 'policy.watchdog-test' },
    watchdog: { mode: 'repair', agentRef: 'agent' },
    bindings: {
      step: { plugin: 'test.repair-step', config: { stage: 'initial' } },
      agent: { plugin: 'test.repair-agent' },
    },
    reflection: false,
    memory: false,
  };
  return { root, runtime, path: join(root, 'recipe.yaml'), recipe };
}

test('Watchdog preflight reads the Recipe-relative prompt and checks the effective Agent binding', async (t) => {
  const { root, runtime, path, recipe } = await setup(t);
  const policyPath = join(root, 'policy.json');
  const executable = join(root, 'cli.cjs');
  await writeFile(
    executable,
    `console.log(process.argv.includes('--dump-config') ? '- id: fixture' : '--json --permission-mode --approval-policy');`,
  );
  const policy = {
    schemaVersion: 'rsi.policy/v1',
    id: 'policy.watchdog-default-agent',
    require: {
      agent: { contract: 'contract.agent' },
      step: { contract: 'contract.watchdog-step' },
    },
    defaults: {
      bindings: { agent: { plugin: 'agent.codex', config: { executable } } },
    },
    input_schema: { type: 'object' },
    output_schema: { type: 'object' },
    steps: [],
    output: {},
  };
  await writeFile(policyPath, JSON.stringify(policy));
  runtime.registry.registerPolicy(policy.id, policyPath);
  recipe.policy.id = policy.id;
  delete recipe.bindings.agent;
  recipe.watchdog.promptFile = 'instructions/prompt.md';
  await writeFile(path, JSON.stringify(recipe));
  const validate = async () => (await doctorRecipe(runtime, path)).checks;
  const [missing] = await validate();
  assert.equal(missing.status, 'failed');
  assert.match(missing.reason, /watchdog\.promptFile.*prompt\.md/);
  await mkdir(join(root, 'instructions'));
  await writeFile(
    join(root, recipe.watchdog.promptFile),
    'Recovery instructions',
  );
  for (const plugin of ['agent.codex', 'agent.dsh']) {
    policy.defaults.bindings.agent.plugin = plugin;
    await writeFile(policyPath, JSON.stringify(policy));
    const checks = await validate();
    assert.deepEqual(
      checks.filter((check) => check.status === 'failed'),
      [],
    );
    assert.ok(
      checks.some(
        (check) =>
          check.id === 'agent.executable' &&
          check.pluginId === plugin &&
          check.status === 'passed',
      ),
    );
  }
  for (const ref of ['unknown', 'step']) {
    recipe.watchdog.agentRef = ref;
    await writeFile(path, JSON.stringify(recipe));
    const [invalid] = await validate();
    assert.equal(invalid.status, 'failed');
    assert.match(invalid.reason, /watchdog\.agentRef.*contract\.agent/);
  }
});

for (const [id, reason, stages] of [
  ['schema', /required property 'application'/, ['initial']],
  ['shape', /same Policy shape/, ['initial', 'repaired']],
]) {
  test(`A rejected ${id} repair preserves the last validated settings for same-source resume`, async (t) => {
    const { root, runtime, path, recipe } = await setup(t);
    const { manager } = runtime;
    recipe.id = id;
    const source = JSON.stringify(recipe);
    await writeFile(path, source);
    await assert.rejects(manager.run(path, { id }), reason);
    const history = await manager.facts.read('watchdog', id);
    assert.equal(history.incidents.length, stages.length);
    const rejected = history.incidents.at(-1);
    if (id === 'shape')
      assert.equal(typeof history.incidents[0].settings, 'string');
    assert.equal(rejected.outcome, 'blocked');
    assert.match(rejected.error, reason);
    assert.equal(rejected.settings, undefined);
    assert.equal(await readFile(path, 'utf8'), source);
    const attempts = join(root, 'attempts');
    const executedStages = async () =>
      (await readFile(attempts, 'utf8')).trim().split('\n');
    assert.deepEqual(await executedStages(), stages);
    if (id === 'shape') {
      // An old worker published its candidate before checking retry compatibility.
      assert.equal(typeof rejected.candidateSettings, 'string');
      rejected.settings = rejected.candidateSettings;
      delete rejected.candidateSettings;
      await manager.facts.write('watchdog', id, history);
    }
    await writeFile(join(root, 'ready'), '');
    assert.equal(
      (await manager.run(path, { id, resume: true })).status,
      'succeeded',
    );
    assert.deepEqual(await executedStages(), [...stages, stages.at(-1)]);
  });
}
