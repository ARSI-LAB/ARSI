import type { JsonSchema } from '../../contracts/index.js';
import { nativeOptionsSchema } from '../shared/native-agent/options.js';

export type AgentTraeConfig = {
  executable?: string;
  options?: string[];
  timeoutMs?: number;
};

// The CLI accepts both TOML overrides and attached short-option values.
const reservedKeys = [
  'approval_policy',
  'sandbox_mode',
  'sandbox_workspace_write',
  'project_root_markers',
  'agents',
].join('|');

export const configSchema = {
  'x-rsi-agent-timeout': 'timeoutMs',
  type: 'object',
  additionalProperties: false,
  properties: {
    executable: { type: 'string', minLength: 1, default: 'traecli' },
    options: nativeOptionsSchema(
      [
        '-',
        '--',
        '-h',
        '--help',
        '-V',
        '-v',
        '--version',
        '-w',
        '--worktree',
        '--stdio',
        '--listen',
        '--session-source',
        '--code-mode-host',
      ],
      [
        '--ws-',
        '(?:daemon|proxy|generate-ts|generate-json-schema|help)$',
        `(?:(?:-c=?|--config=)\\s*)?\\s*["']?(?:${reservedKeys})["']?\\s*(?:=|\\.)`,
      ],
    ),
    timeoutMs: { type: 'integer', minimum: 1, maximum: 2147483647 },
  },
} satisfies JsonSchema;
