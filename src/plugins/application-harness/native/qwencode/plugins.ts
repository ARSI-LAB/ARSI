import { basename, join } from 'node:path';
import type { DirectoryHome } from '../inventory.js';
export function parseListing(
  target: DirectoryHome,
  text: string,
  valid: (name: string) => boolean,
  add: (name: string, enabled: boolean) => void,
) {
  let current: string | undefined;
  for (const row of text.split(/\r?\n/u)) {
    const location = /^\s*Path: (.+)$/u.exec(row);
    if (location) {
      const name = basename(location[1]!);
      current =
        valid(name) && location[1] === join(target.home, 'extensions', name)
          ? name
          : undefined;
    }
    const match = /^\s*Enabled \(User\): (true|false)\s*$/u.exec(row);
    if (match && current) {
      add(current, match[1] === 'true');
      current = undefined;
    }
  }
}
