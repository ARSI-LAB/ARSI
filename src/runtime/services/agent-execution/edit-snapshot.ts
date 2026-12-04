import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  parseFileTree,
  type JsonObject,
  type RuntimeContext,
} from '../../../contracts/index.js';
import { digest, object, string } from '../../../shared/json.js';
import { ArtifactEntryError } from '../../storage/index.js';

function isMissing(error: unknown, includeInvalidParent = false): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' ||
      (includeInvalidParent && error.code === 'ENOTDIR'))
  );
}

export async function readEditSnapshot(
  context: RuntimeContext,
  ref: string,
): Promise<JsonObject> {
  const manifest = object(await context.artifacts.readJson(ref));
  if (
    manifest.kind !== 'agent-edit-snapshot' ||
    manifest.experimentId !== context.experimentId ||
    manifest.callId !== context.callId ||
    typeof manifest.text !== 'string' ||
    !Array.isArray(manifest.items)
  )
    throw new Error(`Invalid Agent edit snapshot ${ref}`);
  for (const item of manifest.items) {
    const data = object(item);
    if (typeof data.error !== 'string')
      parseFileTree(await context.artifacts.readJson(string(data.artifactRef)));
  }
  return { text: manifest.text, snapshotRef: ref };
}

export async function prepareAgentDeliveryDirectory(
  context: RuntimeContext,
  journalKey: string,
): Promise<string> {
  await mkdir(context.dataDirectory, { recursive: true });
  let directory = await realpath(context.dataDirectory);
  for (const segment of [
    'agent-delivery',
    digest({ experimentId: context.experimentId, journalKey }),
  ]) {
    directory = join(directory, segment);
    try {
      await mkdir(directory);
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'EEXIST')
      )
        throw error;
    }
    if (!(await lstat(directory)).isDirectory())
      throw new ArtifactEntryError(
        'Agent delivery directory must be a regular directory',
      );
  }
  return directory;
}

export function prepareEditAttempt(
  projectRef: string,
  paths: string[],
  context: RuntimeContext,
  owner: string,
): Promise<string>;
export function prepareEditAttempt(
  projectRef: string,
  paths: string[],
  context: RuntimeContext,
  owner: string,
  workspace: string,
): Promise<string | undefined>;
export async function prepareEditAttempt(
  projectRef: string,
  paths: string[],
  context: RuntimeContext,
  owner: string,
  workspace?: string,
): Promise<string | undefined> {
  let directory: string;
  if (workspace === undefined) {
    directory = await mkdtemp(join(owner, 'agent-task-'));
  } else {
    if (!/^agent-task-[a-zA-Z0-9]{6}$/.test(workspace))
      throw new Error('Invalid Agent checkpoint workspace name');
    directory = join(owner, workspace);
    try {
      if (
        !(await lstat(directory)).isDirectory() ||
        (await realpath(directory)) !== directory
      )
        return;
      await rm(directory, { recursive: true });
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    await mkdir(directory);
  }
  try {
    await context.artifacts.materialize(projectRef, directory);
    for (const path of paths)
      await mkdir(join(directory, path), { recursive: true });
    return directory;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function verifiedRoot(directory: string): Promise<string> {
  const root = join(await realpath(dirname(directory)), basename(directory));
  if (!(await lstat(root)).isDirectory() || (await realpath(root)) !== root)
    throw new ArtifactEntryError('Agent replaced the task project directory');
  return root;
}

export async function captureAgentDirectory(
  context: RuntimeContext,
  directory: string,
  paths: string[],
): Promise<{ workspaceRef: string; directories: string[] }> {
  const root = await verifiedRoot(directory);
  const workspaceRef = await context.artifacts.capture(root);
  const directories: string[] = [];
  for (const path of paths) {
    try {
      if ((await lstat(join(root, path))).isDirectory()) directories.push(path);
    } catch (error) {
      if (!isMissing(error, true)) throw error;
    }
  }
  return { workspaceRef, directories };
}

async function readNote(directory: string, index: number): Promise<string> {
  const path = join(
    directory,
    'notes',
    String(index + 1).padStart(2, '0') + '.md',
  );
  try {
    if (!(await lstat(path)).isFile() || (await realpath(path)) !== path)
      throw new ArtifactEntryError(
        'Expected a regular candidate note inside the task project',
      );
  } catch (error) {
    if (isMissing(error, true)) return '';
    throw error;
  }
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await file.stat()).isFile())
      throw new ArtifactEntryError('Expected a regular candidate note');
    return (await file.readFile('utf8')).trim();
  } finally {
    await file.close();
  }
}

export async function captureEditSnapshot(
  context: RuntimeContext,
  directory: string,
  paths: string[],
  text: string,
  inputProjectRef: string,
): Promise<JsonObject> {
  const root = await verifiedRoot(directory);
  const items: JsonObject[] = [];
  for (const [index, relativePath] of paths.entries()) {
    context.signal.throwIfAborted();
    const path = join(root, relativePath);
    try {
      try {
        if (
          !(await lstat(path)).isDirectory() ||
          (await realpath(path)) !== path
        )
          throw new ArtifactEntryError(
            `Expected a regular candidate directory: ${relativePath}`,
          );
      } catch (error) {
        if (!isMissing(error, true)) throw error;
        throw new ArtifactEntryError(
          `Missing candidate directory: ${relativePath}`,
        );
      }
      const artifactRef = await context.artifacts.capture(path);
      const reason =
        paths.length === 1 && relativePath === 'candidate'
          ? text.trim() || (await readNote(root, index))
          : await readNote(root, index);
      items.push({ artifactRef, reason });
    } catch (error) {
      if (!(error instanceof ArtifactEntryError)) throw error;
      items.push({ error: error.message });
    }
  }
  return {
    kind: 'agent-edit-snapshot',
    inputProjectRef,
    paths,
    experimentId: context.experimentId,
    callId: context.callId,
    text,
    items,
  };
}
