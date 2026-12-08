import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { WatchdogConfig } from '../../contracts/recipe.js';

export async function readWatchdogPrompt(
  recipePath: string,
  config: WatchdogConfig | false,
): Promise<string> {
  if (!config || !config.promptFile) return '';
  const path = resolve(dirname(recipePath), config.promptFile);
  try {
    if (!(await stat(path)).isFile()) throw new Error('Expected a file');
    return await readFile(path, 'utf8');
  } catch (cause) {
    throw new Error(`watchdog.promptFile: cannot read file ${path}`, { cause });
  }
}
