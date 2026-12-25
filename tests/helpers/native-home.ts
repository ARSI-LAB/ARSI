import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

// Independent of the registry so removing an adapter cannot silently skip its tests.
export const directorySolvers = [
  'claudecode',
  'codebuddy',
  'custom',
  'deepagents',
  'dsh',
  'hermes',
  'jiuwenswarm',
  'kimicode',
  'minimaxcode',
  'opencode',
  'pi',
  'qwencode',
  'simpleagent',
  'trae',
  'zcode',
];

export async function temporaryRoot(t?: TestContext): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'arsi-home-')));
  t?.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

export async function nativeHome(t?: TestContext): Promise<{
  root: string;
  home: string;
  baseline: string;
  candidate: string;
}> {
  const root = await temporaryRoot(t);
  return {
    root,
    home: join(root, 'home'),
    baseline: join(root, 'baseline'),
    candidate: join(root, 'candidate'),
  };
}

export async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}
