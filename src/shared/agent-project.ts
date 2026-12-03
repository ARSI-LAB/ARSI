import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { ArtifactStore } from '../contracts/index.js';

export const projectMarker = '.rsi-project';
const compactProjectRoot = 'ap';
const compactProjectKeyLength = 32;
const legacyProjectRoot = 'agent-projects';

type ProjectIdentity = {
  artifactRef: string;
};

export type AgentProjectLocation = ProjectIdentity & {
  directory: string;
};

function artifactHash(ref: string): string {
  const match = /^artifact:([a-f0-9]{64})$/u.exec(ref);
  if (!match) throw new Error('Invalid Agent project artifact');
  return match[1]!;
}

function compactProjectPath(directory: string, hash: string): string {
  return join(
    resolve(directory),
    compactProjectRoot,
    hash.slice(0, compactProjectKeyLength),
  );
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

async function projectIdentity(
  directory: string,
  project: string,
): Promise<ProjectIdentity> {
  const owner = await realpath(directory);
  const root = resolve(directory);
  let relative: string;
  let hash: string;
  let compact: boolean;

  if (
    basename(dirname(project)) === compactProjectRoot &&
    new RegExp(`^[a-f0-9]{${compactProjectKeyLength}}$`, 'u').test(
      basename(project),
    )
  ) {
    const key = basename(project);
    relative = join(compactProjectRoot, key);
    compact = true;
    hash = '';
  } else if (
    basename(dirname(dirname(project))) === legacyProjectRoot &&
    /^[a-f0-9]{64}$/u.test(basename(dirname(project))) &&
    basename(project) === 'project'
  ) {
    hash = basename(dirname(project));
    relative = join(legacyProjectRoot, hash, 'project');
    compact = false;
  } else {
    throw new Error('Agent cwd does not resolve to its authorized project');
  }

  if (
    project !== join(root, relative) ||
    !samePath(await realpath(project), join(owner, relative))
  )
    throw new Error('Agent cwd does not resolve to its authorized project');
  const marker = join(project, projectMarker);
  const info = await lstat(marker);
  if (!info.isFile())
    throw new Error('Agent project marker must be a regular file');
  if (compact) {
    const key = basename(project);
    if (info.size !== 65)
      throw new Error('Agent project marker does not match its directory');
    const content = (await readFile(marker, 'utf8')).trim();
    if (!/^[a-f0-9]{64}$/u.test(content) || !content.startsWith(key))
      throw new Error('Agent project marker does not match its directory');
    hash = content;
  } else if (info.size !== 0) {
    throw new Error('Agent project marker must be a regular empty file');
  }
  return { artifactRef: `artifact:${hash}` };
}

export async function agentProjectArtifactRef(
  directory: string,
  project: string,
): Promise<string> {
  return (await projectIdentity(directory, project)).artifactRef;
}

export async function resolveAgentProject(
  project: string,
): Promise<AgentProjectLocation> {
  let directory: string;
  if (
    basename(dirname(project)) === compactProjectRoot &&
    new RegExp(`^[a-f0-9]{${compactProjectKeyLength}}$`, 'u').test(
      basename(project),
    )
  ) {
    directory = dirname(dirname(project));
  } else if (
    basename(dirname(dirname(project))) === legacyProjectRoot &&
    /^[a-f0-9]{64}$/u.test(basename(dirname(project))) &&
    basename(project) === 'project'
  ) {
    directory = dirname(dirname(dirname(project)));
  } else {
    throw new Error('Agent cwd does not resolve to its authorized project');
  }
  return { directory, ...(await projectIdentity(directory, project)) };
}

export async function assertOwnedAgentProject(
  directory: string,
  project: string,
): Promise<void> {
  await projectIdentity(directory, project);
}

export async function publishAgentProject(
  staging: string,
  directory: string,
  artifacts: ArtifactStore,
  verifyExisting?: (project: string) => Promise<void>,
): Promise<string> {
  const artifact = await artifacts.capture(staging);
  const hash = artifactHash(artifact);
  const project = compactProjectPath(directory, hash);
  // The snapshot is immutable input; the live project carries the full artifact
  // identity in its marker so the compact directory name cannot alias another one.
  await writeFile(join(staging, projectMarker), `${hash}\n`);
  const parent = join(directory, compactProjectRoot);
  try {
    await mkdir(parent);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'EEXIST'
    )
      throw error;
  }
  if (!(await lstat(parent)).isDirectory())
    throw new Error('Agent project parent must be a regular directory');
  const owner = await realpath(directory);
  const actualParent = await realpath(dirname(project));
  const expectedParent = await realpath(join(owner, compactProjectRoot));
  if (!samePath(actualParent, expectedParent))
    throw new Error('Agent project parent is outside its owning call');
  const published = async (): Promise<boolean> => {
    let existing;
    try {
      existing = await lstat(project);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return false;
      throw error;
    }
    if (!existing.isDirectory())
      throw new Error('Agent project must be a regular directory');
    const marker = await lstat(join(project, projectMarker));
    if (!marker.isFile() || marker.size !== 65)
      throw new Error('Agent project marker does not match its snapshot');
    if ((await readFile(join(project, projectMarker), 'utf8')).trim() !== hash)
      throw new Error('Agent project marker does not match its snapshot');
    await verifyExisting?.(project);
    return true;
  };
  if (await published()) return project;
  // Keep the input snapshot immutable and use a stable, separate path for execution.
  try {
    await rename(staging, project);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      !['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(String(error.code))
    )
      throw error;
    // Windows reports a concurrent directory publication as EPERM. Only a
    // verified, already-published project fulfills this call; other errors stay errors.
    if (!(await published())) throw error;
  }
  return project;
}
