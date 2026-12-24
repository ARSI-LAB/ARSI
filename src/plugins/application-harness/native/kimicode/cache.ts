import { resolve } from 'node:path';
import { object } from '../native-block.js';
import { json } from '../registry-data.js';
import { decoder } from '../registry-data.js';
import { readData } from '../files.js';
import type { DirectoryHome } from '../inventory.js';
export async function cache(target: DirectoryHome, name: string, key?: string) {
  if (!key) return;
  const index = await readData(target, 'plugins/installed.json');
  if (!index) throw new TypeError('Missing Kimi plugin registration');
  const { plugins } = json(decoder.decode(index.bytes)).data;
  const entry =
    Array.isArray(plugins) && plugins.find((v) => object(v) && v.id === key);
  const relative = 'plugins/managed/' + name;
  if (!object(entry) || entry.root !== resolve(target.home, relative)) return;
  return relative;
}
