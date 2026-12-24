import { lstat, mkdtemp, open, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { removePrivateTree } from '../../../shared/remove-private-tree.js';

/** Publish a read-only copy of immutable text for the current tool round. */
export type PublishToolFile = (key: string, text: string) => Promise<string>;

/** Paths can reappear in recorded tool output, including JSON-escaped Windows paths. */
export function redactToolFilePaths(text: string): string {
  return text.replace(
    /\.arsi-materials-[a-zA-Z0-9]{6}(?:[\\/]+\d+\.txt)?\b/g,
    '[temporary material]',
  );
}

async function checkDirectory(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory() || (await realpath(path)) !== path)
    throw new Error('Agent replaced the tool file directory.');
}

/** Tool requests are serialized. Dispose before capturing a delivery checkpoint. */
export class ToolFiles implements AsyncDisposable {
  private directory?: string;
  private readonly paths = new Map<string, string>();

  async publish(
    cwd: string,
    key: string,
    text: string,
    signal: AbortSignal,
  ): Promise<string> {
    signal.throwIfAborted();
    if (!this.directory) {
      await checkDirectory(cwd);
      this.directory = await mkdtemp(join(cwd, '.arsi-materials-'));
    }
    const directory = this.directory;
    if (dirname(directory) !== cwd)
      throw new Error('Agent switched projects during a tool round.');
    await checkDirectory(directory);
    const existing = this.paths.get(key);
    if (existing) return existing;
    // No part of the file name comes from an Agent, a material name or a ref.
    const file = `${this.paths.size + 1}.txt`;
    const handle = await open(join(directory, file), 'wx', 0o400);
    try {
      await handle.writeFile(text, { signal });
    } finally {
      await handle.close();
    }
    const path = basename(directory) + '/' + file;
    this.paths.set(key, path);
    return path;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    if (!this.directory) return;
    try {
      await checkDirectory(dirname(this.directory));
    } catch (error) {
      // A backend can own a shorter-lived copy of the project.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return;
      throw error;
    }
    await removePrivateTree(this.directory);
  }
}
