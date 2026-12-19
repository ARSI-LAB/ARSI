import { chmod, lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/** Remove a private work tree after its writer has finished, including read-only directories. */
export async function removePrivateTree(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 2 });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EACCES'))
      throw error;
    const release = async (directory: string): Promise<void> => {
      try {
        const info = await lstat(directory);
        // A link is itself removable. Its destination never belongs to this cleanup.
        if (!info.isDirectory()) return;
        if ((info.mode & 0o700) !== 0o700)
          await chmod(directory, (info.mode & 0o777) | 0o700);
        for (const name of await readdir(directory))
          await release(join(directory, name));
      } catch (error) {
        // After the first permission failure, rm can still finish removing
        // siblings between lstat and chmod or readdir.
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            error.code === 'ENOENT'
          )
        )
          throw error;
      }
    };
    await release(path);
    await rm(path, { recursive: true, force: true });
  }
}
