import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  parseFileTree,
  type JsonObject,
  type RuntimeContext,
} from '../../../contracts/index.js';
import { object, string } from '../../../shared/json.js';
import { ArtifactEntryError } from '../../storage/index.js';
import { persistFact } from '../../storage/persistence-error.js';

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

export async function savedEditSnapshot(
  context: RuntimeContext,
): Promise<JsonObject | undefined> {
  let saved: JsonObject;
  try {
    saved = await context.facts.read('agent-edits', context.callId);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  return readEditSnapshot(context, string(saved.snapshotRef));
}

export async function prepareEditAttempt(
  project: string,
  paths: string[],
  context: RuntimeContext,
): Promise<string> {
  if (paths.some((path) => paths.some((other) => other.startsWith(path + '/'))))
    throw new Error('Agent capture paths overlap');
  const directory = await mkdtemp(join(context.directory, 'edit-'));
  try {
    await context.artifacts.materialize(
      'artifact:' + basename(dirname(project)),
      directory,
    );
    for (const path of paths)
      await mkdir(join(directory, path), { recursive: true });
    return directory;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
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

export async function saveEditSnapshot(
  context: RuntimeContext,
  directory: string,
  paths: string[],
  text: string,
  inputProject: string,
): Promise<JsonObject> {
  const root = join(await realpath(dirname(directory)), basename(directory));
  if (!(await lstat(root)).isDirectory() || (await realpath(root)) !== root)
    throw new ArtifactEntryError('Agent replaced the task project directory');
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
  const snapshotRef = await context.artifacts.putJson({
    kind: 'agent-edit-snapshot',
    inputProjectRef: 'artifact:' + basename(dirname(inputProject)),
    paths,
    experimentId: context.experimentId,
    callId: context.callId,
    text,
    items,
  });
  context.signal.throwIfAborted();
  await persistFact(context.facts, 'agent-edits', context.callId, {
    snapshotRef,
  });
  return { text, snapshotRef };
}
