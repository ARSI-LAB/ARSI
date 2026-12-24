import type { Installation } from '../adapter.js';
export const profile: Installation = {
  includeDefaults: true,
  home: '.deepagents',
  cli: 'deepagents',
  directories: {
    skills: 'skills',
    tools: 'tools',
    middleware: 'middleware',
    subagents: 'subagents',
  },
  files: {},
};
