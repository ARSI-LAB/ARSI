import { namePattern } from '../registry-data.js';
import { decoder } from '../registry-data.js';
import { readData } from '../files.js';
import type { DirectoryHome } from '../inventory.js';
export async function cache(target: DirectoryHome, name: string, key?: string) {
  const market = key?.split('@')[1];
  if (!market) return;
  const root = 'plugins/cache/' + market + '/' + name;
  const active = await readData(target, root + '/.active-version');
  if (!active) return;
  const version = decoder.decode(active.bytes).trim();
  if (!namePattern.test(version))
    throw new TypeError('Invalid active plugin version');
  const relative = root + '/' + version;
  return relative;
}
