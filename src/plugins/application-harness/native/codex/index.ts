import { registrationScope } from './permissions.js';
import type { Installation } from '../adapter.js';
export const profile: Installation = {
  registrationScope,
  home: '.codex',
  env: 'CODEX_HOME',
  cli: 'codex',
  directories: {},
  files: {},
};
