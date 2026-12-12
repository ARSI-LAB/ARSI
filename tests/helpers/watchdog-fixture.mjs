import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRuntime } from '../../src/runtime/context.js';

const plugin = resolve('tests/fixtures/watchdog');

export async function watchdogFixture(
  t,
  {
    step = { plugin: 'test.watchdog-step' },
    agent = {
      plugin: 'agent.codex',
      config: { executable: join(plugin, 'codex.cjs') },
    },
    extensions = [],
    live = false,
    ...overrides
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'arsi-watchdog-'));
  let runtime;
  t.after(async () => {
    try {
      await runtime?.dispose();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  runtime = await createRuntime({
    rootDirectory: root,
    homeDirectory: false,
    pluginDirectories: [
      plugin,
      ...extensions.map((name) => resolve('tests/fixtures', name)),
    ],
  });
  const path = join(root, 'recipe.yaml');
  const recipe = {
    schemaVersion: 'rsi.recipe/v1',
    id: 'wd',
    application: { plugin: 'test.watchdog-app' },
    policy: { id: live ? 'policy.watchdog-live' : 'policy.watchdog-test' },
    bindings: { step, agent },
    memory: false,
    reflection: false,
    ...overrides,
  };
  await writeFile(path, JSON.stringify(recipe));
  const { manager } = runtime;
  return {
    root,
    runtime,
    manager,
    path,
    recipe,
    run: (options) =>
      manager.run(path, { id: recipe.id, signal: t.signal, ...options }),
  };
}
