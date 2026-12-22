import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.claude',
  env: 'CLAUDE_CONFIG_DIR',
  cli: 'claude',
  register: (url) => ({ type: 'http', url }),
  directories: { skills: 'skills', plugins: 'plugins' },
  files: {
    agents: 'agents',
    settings: {
      path: 'settings.json',
      keys: [
        'language',
        'outputStyle',
        'alwaysThinkingEnabled',
        'effortLevel',
        'spinnerTipsEnabled',
        'includeCoAuthoredBy',
      ],
    },
    servers: { path: '.mcp.json', table: 'mcpServers' },
  },
};
