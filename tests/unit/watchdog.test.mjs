import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WatchdogHistory } from '../../web/features/experiments/watchdog-history.tsx';
import { createRuntime } from '../../src/runtime/context.js';
import { ObservationQueries } from '../../src/runtime/services/observation.js';
import { parseOverview } from '../../web/api/observation-client.js';

const plugin = resolve('tests/fixtures/watchdog');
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
    { timeout: 30_000 },
  );
  return JSON.parse(stdout);
}
for (const scenario of [
  'healthy',
  'handled',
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
            mode: ['repair', 'budget'].includes(scenario) ? 'repair' : 'basic',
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
      policy: { id: 'policy.watchdog-test' },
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
      const pending = assert.rejects(run, /cancelled/i);
      for (let i = 0; i < 200; i++) {
        if (
          (
            await readFile(join(root, 'business.log'), 'utf8').catch(() => '')
          ).includes('evaluate')
        )
          break;
        await delay(50);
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
      await pending;
    } else if (scenario === 'crash' || scenario === 'startup-crash')
      await assert.rejects(run, /Remote job outcome unknown/);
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
    if (['healthy', 'cancel', 'handled'].includes(scenario)) {
      assert.equal(
        business,
        scenario === 'handled'
          ? 'prepare\nevaluate\noptional\n'
          : 'prepare\nevaluate\n',
      );
      assert.deepEqual(overview.watchdog, []);
      await assert.rejects(readFile(join(root, 'diagnosis.log')), {
        code: 'ENOENT',
      });
    } else {
      assert.equal(
        await readFile(join(root, 'diagnosis.log'), 'utf8'),
        scenario.startsWith('crash') ? 'process-exit\n' : 'experiment-failed\n',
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
        const html = renderToStaticMarkup(
          createElement(WatchdogHistory, { incidents: [item] }),
        );
        assert.match(html, /environment.ARSI_TEST_REPAIRED/);
        assert.match(html, /previous calls succeeded/);
      }
    }
  });
}
