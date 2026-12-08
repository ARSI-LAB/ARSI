import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Watchdog } from '../../web/features/experiments/watchdog.tsx';
import { createRuntime } from '../../src/runtime/context.js';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { parseOverview } from '../../web/api/observation-client.js';

const plugin = resolve('tests/fixtures/watchdog');
async function cancelDuringEvaluation(root, signal) {
  const deadline = Date.now() + 60_000;
  while (true) {
    try {
      const log = await readFile(join(root, 'business.log'), 'utf8');
      if (log.split('\n').includes('evaluate')) break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    assert.ok(Date.now() < deadline, 'Timed out waiting for evaluate to start');
    await delay(50, undefined, { signal });
  }
  const client = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
  });
  try {
    await client.manager.cancel('wd');
  } finally {
    await client.dispose();
  }
}

async function runFromInlineModule(root, path) {
  const source = `
    import { createRuntime } from './src/runtime/context.ts';
    const [rootDirectory, plugin, path] = process.argv.slice(1);
    const runtime = await createRuntime({rootDirectory, homeDirectory:false, pluginDirectories:[plugin]});
    try { console.log(JSON.stringify(await runtime.manager.run(path, {id:'wd'}))); }
    finally { await runtime.dispose(); }
  `;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      source,
      root,
      plugin,
      path,
    ],
    { timeout: 180_000 },
  );
  return JSON.parse(stdout);
}
for (const scenario of [
  'healthy',
  'handled',
  'handled-stop',
  'handled-repair',
  'handled-edit-continue',
  'retry',
  'disabled',
  'embedded',
  'repair',
  'budget',
  'crash',
  'crash-retry',
  'startup-crash',
  'cancel',
  'invalid',
  'unknown-fatal',
]) {
  test('Watchdog supervision: ' + scenario, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'arsi-watchdog-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const runtime = await createRuntime({
      rootDirectory: root,
      homeDirectory: false,
      pluginDirectories: [plugin],
    });
    t.after(() => runtime.dispose());
    if (scenario === 'embedded')
      runtime.registry.registerPolicy(
        'policy.in-process',
        join(plugin, 'policy.yaml'),
      );
    const config = ['healthy', 'retry', 'embedded'].includes(scenario)
      ? undefined
      : scenario === 'disabled'
        ? false
        : {
            mode: [
              'repair',
              'budget',
              'handled-repair',
              'handled-edit-continue',
            ].includes(scenario)
              ? 'repair'
              : 'basic',
            promptFile: 'watchdog.md',
          };
    const source = JSON.stringify({
      schemaVersion: 'rsi.recipe/v1',
      id: 'wd',
      watchdog: config,
      ...(scenario === 'budget' && { budget: { operations: 2 } }),
      memory: false,
      reflection: false,
      application: { plugin: 'test.watchdog-app' },
      policy: {
        id: scenario.startsWith('handled')
          ? 'policy.watchdog-live'
          : 'policy.watchdog-test',
      },
      bindings: {
        step: {
          plugin: 'test.watchdog-step',
          config: {
            scenario: ['disabled', 'embedded'].includes(scenario)
              ? 'retry'
              : scenario,
            timeout: 1,
          },
        },
        agent: {
          plugin: 'agent.codex',
          config: { executable: join(plugin, 'codex.cjs') },
        },
      },
    });
    const path = join(root, 'recipe.yaml');
    await writeFile(path, source);
    await writeFile(join(root, 'watchdog.md'), 'Operations limit: 12');
    if (scenario === 'startup-crash') {
      const marker = join(root, 'startup');
      await writeFile(marker, '');
      await writeFile(join(root, 'remote-job'), 'unknown');
      const key = 'ARSI_WATCHDOG_TEST_STARTUP_MARKER';
      const before = process.env[key];
      process.env[key] = marker;
      t.after(() => {
        if (before === undefined) delete process.env[key];
        else process.env[key] = before;
      });
    }
    const run =
      scenario === 'healthy'
        ? runFromInlineModule(root, path)
        : runtime.manager.run(path, { id: 'wd' });
    if (scenario === 'disabled' || scenario === 'embedded') {
      await assert.rejects(run, /Transient worker failure/);
      const record = await runtime.manager.get('wd');
      assert.equal(record.status, 'failed');
      assert.equal(record.recipe.watchdog, false);
      const queries = new ObservationQueries(
        runtime.manager.facts,
        runtime.manager.artifacts,
        runtime.manager.directory,
      );
      const overview = parseOverview(await queries.overview('wd'));
      assert.equal(overview.watchdogConfig, false);
      assert.match(
        renderToStaticMarkup(createElement(Watchdog, { data: overview })),
        /disabled for this experiment/,
      );
      assert.equal(
        await readFile(join(root, 'business.log'), 'utf8'),
        'prepare\nevaluate\n',
      );
      assert.deepEqual(await runtime.manager.facts.list('watchdog'), []);
      if (scenario === 'embedded') {
        await writeFile(
          path,
          JSON.stringify({
            ...JSON.parse(source),
            watchdog: { mode: 'basic' },
          }),
        );
        await assert.rejects(
          runtime.manager.run(path, { id: 'explicit' }),
          /Watchdog requires file-backed/,
        );
      }
      return;
    } else if (scenario === 'cancel') {
      await Promise.all([
        assert.rejects(run, /cancelled/i),
        cancelDuringEvaluation(root, t.signal),
      ]);
    } else if (scenario === 'crash' || scenario === 'startup-crash')
      await assert.rejects(run, /Remote job outcome unknown/);
    else if (scenario === 'handled-edit-continue')
      await assert.rejects(run, /restart to apply changed settings/);
    else if (scenario === 'handled-stop')
      await assert.rejects(run, /Watchdog blocked/);
    else if (scenario === 'unknown-fatal')
      await assert.rejects(run, /cannot continue a failed experiment/);
    else if (scenario === 'invalid') await assert.rejects(run, /JSON/);
    else assert.equal((await run).status, 'succeeded');
    assert.equal(await readFile(path, 'utf8'), source);
    const { manager } = runtime;
    if (config === undefined)
      assert.deepEqual((await manager.get('wd')).recipe.watchdog, {
        mode: 'basic',
      });
    const queries = new ObservationQueries(
      manager.facts,
      manager.artifacts,
      manager.directory,
    );
    const overview = parseOverview(await queries.overview('wd'));
    const html = renderToStaticMarkup(
      createElement(Watchdog, { data: overview }),
    );
    assert.equal(overview.watchdogConfig.mode, config?.mode ?? 'basic');
    if (scenario === 'startup-crash') {
      assert.equal(overview.watchdog[0].outcome, 'blocked');
      assert.equal(overview.watchdog[0].trigger, 'process-exit');
      assert.equal((await queries.experiments()).items[0].id, 'wd');
      await assert.rejects(readFile(join(root, 'business.log')), {
        code: 'ENOENT',
      });
      return;
    }
    const business = await readFile(join(root, 'business.log'), 'utf8');
    if (scenario === 'unknown-fatal') {
      assert.equal(overview.watchdog.length, 1);
      assert.equal(overview.watchdog[0].trigger, 'call-unknown');
      assert.equal(overview.watchdog[0].decision, null);
      assert.equal(overview.watchdog[0].outcome, 'blocked');
      assert.equal(business, 'prepare\nevaluate\n');
      return;
    }
    if (scenario.startsWith('handled')) {
      assert.equal(overview.watchdog.length, 1);
      const [item] = overview.watchdog;
      assert.equal(item.trigger, 'call-failed');
      const decisions = {
        handled: 'continue',
        'handled-stop': 'blocked',
        'handled-edit-continue': null,
        'handled-repair': 'retry',
      };
      assert.equal(item.decision, decisions[scenario]);
      assert.equal(
        item.outcome,
        {
          handled: 'continued',
          'handled-stop': 'blocked',
          'handled-edit-continue': 'blocked',
          'handled-repair': 'succeeded',
        }[scenario],
      );
      assert.equal(
        business,
        'prepare\nevaluate\noptional\n' +
          (['handled-stop', 'handled-edit-continue'].includes(scenario)
            ? ''
            : 'next\n'),
      );
      assert.match(html, /Call failed/);
      return;
    }
    if (['healthy', 'cancel'].includes(scenario)) {
      assert.equal(business, 'prepare\nevaluate\n');
      assert.deepEqual(overview.watchdog, []);
      assert.match(html, /No Watchdog incidents recorded/);
      await assert.rejects(readFile(join(root, 'diagnosis.log')), {
        code: 'ENOENT',
      });
    } else {
      assert.equal(
        await readFile(join(root, 'diagnosis.log'), 'utf8'),
        scenario.startsWith('crash')
          ? 'process-exit\n'
          : scenario === 'budget'
            ? 'experiment-failed\n'
            : 'call-failed\n',
      );
      assert.equal(
        business,
        ['crash', 'invalid', 'budget'].includes(scenario)
          ? 'prepare\nevaluate\n'
          : 'prepare\nevaluate\nevaluate\n',
      );
      assert.equal(overview.watchdog?.length, 1);
      const item = overview.watchdog[0];
      if (scenario === 'invalid') {
        assert.equal(item.outcome, 'blocked');
        assert.equal(item.decision, null);
        assert.match(item.error, /JSON/);
        assert.match(html, /Diagnosis failed/);
        assert.doesNotMatch(html, /Agent decision/);
        return;
      }
      assert.equal(item.decision, scenario === 'crash' ? 'blocked' : 'retry');
      assert.equal(
        item.outcome,
        scenario === 'crash' ? 'blocked' : 'succeeded',
      );
      assert.deepEqual(
        item.actions,
        ['repair', 'budget'].includes(scenario)
          ? ['Updated worker timeout and environment']
          : [],
      );
      assert.deepEqual(item.evidence, ['business.log']);
      assert.deepEqual(
        [...item.changedFields].sort(),
        [
          ...(scenario === 'budget' ? ['recipe.budget.operations'] : []),
          ...(['repair', 'budget'].includes(scenario)
            ? [
                'recipe.bindings.step.config.timeout',
                'environment.ARSI_TEST_REPAIRED',
              ]
            : []),
        ].sort(),
      );
      if (scenario === 'repair') {
        assert.equal(overview.watchdogConfig.promptFile, 'watchdog.md');
        assert.match(html, /environment.ARSI_TEST_REPAIRED/);
        assert.match(html, /previous calls succeeded/);
      }
    }
  });
}

for (const [kind, scenario, decision] of [
  ['memory', 'memory-restart', 'retry'],
  ['reflection', 'reflection-continue', 'continue'],
]) {
  test('Watchdog waits for the recorded ' + kind + ' rejection', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'arsi-watchdog-evolution-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const runtime = await createRuntime({
      rootDirectory: root,
      homeDirectory: false,
      pluginDirectories: [plugin],
    });
    t.after(() => runtime.dispose());
    await writeFile(join(root, 'guide.md'), 'Original guide');
    await writeFile(
      join(root, 'learning.yaml'),
      JSON.stringify({
        trigger: { on: 'after-step', step: 'first' },
        evidence: { view: 'execution' },
        implementation: { ref: 'test.watchdog-' + kind },
        ...(kind === 'reflection' && {
          targets: { include: { step: ['guide'] } },
        }),
      }),
    );
    const recipe = join(root, 'recipe.yaml');
    await writeFile(
      recipe,
      JSON.stringify({
        schemaVersion: 'rsi.recipe/v1',
        id: 'test',
        application: { plugin: 'test.watchdog-app' },
        policy: { id: 'policy.watchdog-test' },
        memory: false,
        reflection: false,
        [kind]: { configFile: './learning.yaml' },
        watchdog: { mode: 'basic' },
        bindings: {
          step: {
            plugin: 'test.watchdog-step',
            config: { scenario, guide: './guide.md' },
          },
          agent: {
            plugin: 'agent.codex',
            config: { executable: join(plugin, 'codex.cjs') },
          },
        },
      }),
    );
    const result = await runtime.manager.run(recipe, { id: 'wd' });
    assert.equal(result.status, 'succeeded');
    assert.equal(
      await readFile(join(root, 'business.log'), 'utf8'),
      'prepare\n' + kind + '\nevaluate\n',
    );
    const [evolution] = await runtime.manager.facts.list('evolution-runs');
    assert.equal(evolution.status, 'rejected');
    const { incidents } = await runtime.manager.facts.read('watchdog', 'wd');
    assert.equal(incidents.length, 1);
    assert.equal(incidents[0].decision, decision);
    assert.equal(incidents[0].evolutions[0].evolutionId, evolution.evolutionId);
    assert.equal(incidents[0].trigger, 'evolution-rejected');
  });
}

test('Watchdog invokes the selected Policy Agent or the default Pi Agent', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'arsi-watchdog-binding-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const models = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { model } = JSON.parse(body);
    models.push(model);
    const content = JSON.stringify({
      decision: 'retry',
      reason: 'Transient failure',
      evidence: ['business.log'],
      actions: [],
    });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      'data: ' +
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model,
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content },
              finish_reason: 'stop',
            },
          ],
        }) +
        '\n\ndata: [DONE]\n\n',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const env = {
    MODEL_ENDPOINT: 'http://127.0.0.1:' + server.address().port + '/v1',
    MODEL_NAME: 'fallback',
    MODEL_API_KEY: 'test-only',
  };
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
  }
  await writeFile(
    join(root, 'index.mjs'),
    `import { fileURLToPath } from 'node:url';
export function register(registry) {
  registry.registerPolicy('policy.binding', fileURLToPath(new URL('./policy.yaml', import.meta.url)));
}
`,
  );
  const policy = await readFile(join(plugin, 'policy.yaml'), 'utf8');
  for (const [id, names, explicit, expected] of [
    ['sole', ['reviewer'], undefined, 'reviewer'],
    ['explicit', ['first', 'second'], 'second', 'second'],
    ['multiple', ['first', 'second'], undefined, 'fallback'],
    ['none', [], undefined, 'fallback'],
    ['wrong', [], 'step', undefined],
  ]) {
    const bindings = Object.fromEntries(
      names.map((name) => [
        name,
        { plugin: 'agent.pi', config: { model: name } },
      ]),
    );
    const requirements = names
      .map((name) => '  ' + name + ': { contract: contract.agent }')
      .join('\n');
    await writeFile(
      join(root, 'policy.yaml'),
      policy
        .replace('policy.watchdog-test', 'policy.binding')
        .replace('  agent: { contract: contract.agent }', requirements),
    );
    const path = join(root, 'recipe.yaml');
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 'rsi.recipe/v1',
        id,
        application: { plugin: 'test.watchdog-app' },
        policy: { id: 'policy.binding' },
        memory: false,
        reflection: false,
        watchdog: { mode: 'basic', agentRef: explicit },
        bindings: {
          ...bindings,
          step: { plugin: 'test.watchdog-step', config: { scenario: 'retry' } },
        },
      }),
    );
    const runtime = await createRuntime({
      rootDirectory: root,
      homeDirectory: false,
      pluginDirectories: [plugin, root],
    });
    try {
      await writeFile(join(root, 'business.log'), '');
      const count = models.length;
      const run = runtime.manager.run(path, { id });
      if (expected === undefined) {
        await assert.rejects(
          run,
          /watchdog.agentRef must select a declared contract.agent binding/,
        );
        assert.equal(models.length, count);
      } else {
        assert.equal((await run).status, 'succeeded');
        assert.deepEqual(models.slice(count), [expected]);
        assert.equal(
          await readFile(join(root, 'business.log'), 'utf8'),
          'prepare\nevaluate\nevaluate\n',
        );
      }
    } finally {
      await runtime.dispose();
    }
  }
});
