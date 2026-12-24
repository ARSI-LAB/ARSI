import type { Installation } from '../adapter.js';
export const profile: Installation = {
  home: '.pi/agent',
  env: 'PI_CODING_AGENT_DIR',
  cli: 'pi',
  registries: { 'mcp.json': { servers: 'mcpServers' } },
  register: (url) => ({ url, exposure: 'direct' }),
  extra: (key, value) => key === 'exposure' && value === 'direct',
  disabledServer: true,
  directories: { skills: 'skills', extensions: 'extensions' },
  files: {
    servers: { path: 'mcp.json', table: 'mcpServers' },
    settings: {
      path: 'settings.json',
      keys: [
        'defaultThinkingLevel',
        'quietStartup',
        'hideThinkingBlock',
        'theme',
      ],
    },
  },
};
