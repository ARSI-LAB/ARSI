import { codexInventory, captureSelected } from './inventory.js';
import { registrationScope } from './permissions.js';
import type { Installation } from '../adapter.js';
export const profile: Installation = {
  adapter: {
    inspect: codexInventory,
    capture: captureSelected,
    requiresVersion: true,
  },
  registrationScope,
  home: '.codex',
  env: 'CODEX_HOME',
  cli: 'codex',
  directories: {},
  files: {},
};
