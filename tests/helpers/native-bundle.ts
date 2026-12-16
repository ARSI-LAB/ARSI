import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const nativeBundles = {
  pi: ['extension.ts', 'extension', 'export default function init() {}'],
  deepagents: [
    'middleware.py',
    'middleware',
    'def build_agent_for_run(): pass',
  ],
  hermes: ['plugins/test/__init__.py', 'plugin', 'def register(): pass'],
  jiuwenswarm: ['tool.py', 'tool', 'def run(): pass'],
  dify: ['workflow.yml', 'workflow', 'workflow: {graph: {nodes: []}}'],
} as const;

// Minimal SDK fixtures for offline verification. No native runtime is launched.
export async function writeNativeBundle(
  root: string,
  name: keyof typeof nativeBundles,
  path: string,
  good: string,
) {
  await mkdir(root, { recursive: true });
  const kind = name + '-agent-bundle';
  await writeFile(join(root, 'agent.yaml'), '{}');
  await writeFile(join(root, 'dependencies.lock'), '{}');
  await mkdir(join(root, 'plugins', 'test'), { recursive: true });
  await writeFile(join(root, 'plugins/test/plugin.yaml'), 'name: native-test');
  const entry =
    name === 'deepagents'
      ? 'langgraph.json'
      : name === 'dify'
        ? path
        : 'agent.yaml';
  if (name === 'pi') {
    await mkdir(join(root, 'skills'));
    // The Application snapshots files, so preserve the required empty skills directory.
    await writeFile(join(root, 'skills', '.gitkeep'), '');
    await writeFile(join(root, 'AGENTS.md'), 'Test instructions');
    await writeFile(join(root, 'settings.json'), '{}');
  }
  if (name === 'deepagents')
    await writeFile(
      join(root, entry),
      JSON.stringify({ graphs: { agent: path + ':build_agent_for_run' } }),
    );
  const pointers =
    name === 'pi'
      ? {
          instructions: 'AGENTS.md',
          skills: 'skills',
          settings: 'settings.json',
          extensions: [path],
          extensionPolicy: 'run-v1',
        }
      : name === 'jiuwenswarm'
        ? {}
        : name === 'dify'
          ? { entry }
          : {
              entry,
              lockfile: 'dependencies.lock',
              plugins: [{ path: 'plugins/test' }],
            };
  await writeFile(
    join(root, 'bundle.yaml'),
    JSON.stringify({
      name: 'native-check',
      kind,
      schemaVersion: 1,
      harness: { name, version: '>=0.1 <1.0' },
      ...pointers,
    }),
  );
  await writeFile(join(root, path), good);
  await writeFile(join(root, 'HARNESS_CONTRACT.md'), 'Native component rules');
}
