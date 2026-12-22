import type { DirectoryHome } from '../inventory.js';
export function parseListing(
  _target: DirectoryHome,
  text: string,
  valid: (name: string) => boolean,
  add: (name: string, enabled: boolean) => void,
) {
  const data = JSON.parse(text);
  if (!Array.isArray(data?.installed))
    throw new TypeError('Unsupported MiniMax plugin listing');
  for (const row of data.installed) {
    if (row?.marketplaceName !== 'local' || row.installed !== true) continue;
    if (
      typeof row.name !== 'string' ||
      !valid(row.name) ||
      row.pluginId !== row.name + '@local' ||
      typeof row.enabled !== 'boolean'
    )
      throw new TypeError('Ambiguous MiniMax plugin');
    add(row.name, row.enabled);
  }
}
